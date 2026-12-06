import dotenv from 'dotenv';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { createAssetStore, usesOf } from './assets.js';
import { createAuth } from './auth.js';
import { parseTheme } from '../src/theme.js';
import { parseCommand, sanitizeName, Cooldown, SpawnQueue, LikeCounter, TeamMemory } from './commands.js';
import { log, addSecret, recentLogs, onLog } from './log.js';
import { createRenderer } from './renderer.js';
import { Store, PLATFORMS, UserError, validateDestination, validateSettingsPatch, validateCommands, destinationTarget } from './settings.js';
import { buildFfmpegArgs, startEncoder, probeFfmpeg, frameSize, FPS } from './streamer.js';
import { UNIT_TYPES, TYPE_KEYS, DEFAULT_COMMANDS } from '../src/units.js';

dotenv.config({ path: process.env.ENV_FILE || '.env', quiet: true });

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const MOCK_FORCED = has('--mock');
const RECORD_AND_EXIT = has('--record');
const si = argv.indexOf('--seconds');
const RECORD_SECONDS = si >= 0 ? Math.min(Math.max(Number(argv[si + 1]) || 60, 5), 3600) : 60;

const env = process.env;
const PORT = Number(env.PORT) || 8000;
const HOST = env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(env.DATA_DIR || 'data');
const ENCODER = env.ENCODER || 'libx264';
const BITRATE = env.BITRATE || '2500k';
const ALERT_WEBHOOK_URL = /^https:\/\//.test(env.ALERT_WEBHOOK_URL ?? '') ? env.ALERT_WEBHOOK_URL : '';
const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const fatal = (m) => { log(m, 'error'); process.exit(1); };
if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8) fatal('ADMIN_PASSWORD must be set in .env (at least 8 characters)');
buildFfmpegArgs({ encoder: ENCODER, bitrate: BITRATE, output: { kind: 'file', path: 'x.mp4', seconds: 1 } });  // validate early
addSecret(env.ADMIN_PASSWORD);

const firstBoot = !fs.existsSync(path.join(DATA_DIR, 'settings.json'));
const store = new Store(DATA_DIR);
if (firstBoot) {                                                   // .env chat defaults seed the panel once
  try { store.update(validateSettingsPatch({ tiktokUsername: env.TIKTOK_USERNAME ?? '', twitchChannel: env.TWITCH_CHANNEL ?? '' })); }
  catch (e) { log(`ignoring chat defaults from .env: ${e.message}`, 'warn'); }
}
for (const d of store.data.destinations) { addSecret(d.key); addSecret(destinationTarget(d)); }
try { validateCommands(store.data.commands); } catch (e) { log(`chat commands reset to the defaults (${e.message})`, 'warn'); store.update({ commands: DEFAULT_COMMANDS }); }
const auth = createAuth({ password: env.ADMIN_PASSWORD, secret: store.secret() });
const gameToken = crypto.randomBytes(16).toString('hex');
const startedAt = Date.now();
const recordingPath = path.join(DATA_DIR, 'out', 'test.mp4');
let ffmpegVersion = null;
const assets = createAssetStore({
  dir: path.join(DATA_DIR, 'assets'),
  builtinDir: fileURLToPath(new URL('../assets', import.meta.url)),
  log,
});
const themeNow = (which) => { const raw = assets.readTheme(which); return raw ? parseTheme(raw).cfg : null; };

let lastAlert = 0;
async function alert(msg) {                                         // optional Discord-style webhook, max once / 5 min
  if (!ALERT_WEBHOOK_URL || Date.now() - lastAlert < 300000) return;
  lastAlert = Date.now();
  try { await fetch(ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: `ProjectT: ${msg}` }) }); } catch {}
}

// ---------------- chat pipeline: parse -> cooldown -> bounded queue -> rate-limited drain ----------------
const cooldown = new Cooldown(store.data.cooldownSec * 1000);
const queue = new SpawnQueue(200);
const likes = new LikeCounter(store.data.likesPerSupport);
const events = [];
const accepted = [];                                               // timestamps, for "commands per minute"
let gameStats = null;

function recordEvent(e) {
  e.t = Date.now();
  events.push(e);
  if (events.length > 40) events.shift();
  app.sendAdmin({ type: 'event', e });
}

const lastTeam = new TeamMemory();                                // "!archer" alone joins the viewer's last team
const smallerTeam = () => { const a = gameStats?.alive; return a ? (a[0] <= a[1] ? 0 : 1) : (Math.random() < 0.5 ? 0 : 1); };
const describe = (team, unit, count) => `${team ? 'blue' : 'red'} ${UNIT_TYPES[unit].label.toLowerCase()}${count > 1 ? ` ×${count}` : ''}`;

function onChat(source, userId, name, text) {
  const table = store.data.commands;
  const cmd = parseCommand(text, table.slice(1).map((c) => c.word));
  if (!cmd || !userId) return;                                     // ordinary chat is ignored and never stored
  const row = table.find((c) => c.word === cmd.word);
  if (!row) return;
  const key = `${source}:${userId}`, who = sanitizeName(name);
  if (cmd.team !== null) lastTeam.set(key, cmd.team);
  const team = cmd.team ?? lastTeam.get(key) ?? smallerTeam();
  const e = { src: source, name: who, cmd: describe(team, row.unit, row.count) };
  if (!store.data.chatEnabled) e.result = 'chat off';
  else if (!cooldown.try(key)) e.result = 'cooldown';
  else if (!queue.push({ type: 'spawn', team, name: who, count: row.count, unit: row.unit })) e.result = 'queue full';
  else { e.result = 'queued'; accepted.push(Date.now()); }
  recordEvent(e);
}

function onLike(source, n) {
  if (!store.data.likesEnabled) return;
  for (let i = likes.add(n); i > 0; i--) {
    if (queue.push({ type: 'support' })) recordEvent({ src: source, name: '', cmd: 'likes bonus', result: 'queued' });
  }
}

setInterval(() => {                                                // max 10 events/second reach the game
  const item = queue.shift();
  if (item) app.sendGame(item);                                    // no game page connected -> dropped, never piles up
}, 100);

// ---------------- chat sources ----------------
const sources = { tiktok: null, twitch: null, mock: null };
const sourceStatus = { tiktok: { status: 'off', detail: '' }, twitch: { status: 'off', detail: '' }, mock: { status: 'off', detail: '' } };
const setSource = (name) => (status, detail = '') => { sourceStatus[name] = { status, detail }; pushState(); };

async function applySources() {
  const s = store.data;
  const want = { tiktok: s.tiktokUsername, twitch: s.twitchChannel, mock: MOCK_FORCED || s.mockChat ? 'on' : '' };
  for (const name of Object.keys(sources)) {
    if (sources[name] && sources[name].target !== want[name]) { await sources[name].stop(); sources[name] = null; }
    if (!want[name] || sources[name]) continue;
    const handlers = {
      onChat: (id, n, t) => onChat(name, id, n, t), onLike: (n) => onLike(name, n),
      log: (m) => log(`${name}: ${m}`), onStatus: setSource(name),
    };
    if (name === 'tiktok') sources.tiktok = (await import('./chat/tiktok.js')).startTikTok({ username: want.tiktok, ...handlers });
    if (name === 'twitch') sources.twitch = (await import('./chat/twitch.js')).startTwitch({ channel: want.twitch, ...handlers });
    if (name === 'mock') sources.mock = (await import('./chat/mock.js')).startMock(handlers);
    sources[name].target = want[name];
  }
}

// ---------------- live streaming (all enabled destinations, one encode) ----------------
const live = { status: 'offline', since: 0, dests: [], targets: [], encoder: null, progress: null, retry: null, delay: 5000, failures: 0, error: '' };
const rec = { encoder: null, until: 0 };

function startLiveEncoder() {
  live.retry = null;
  live.status = live.since ? 'reconnecting' : 'starting';
  live.dests.forEach((d) => { d.failed = false; });
  const startedTry = Date.now();
  const enc = live.encoder = startEncoder({
    args: buildFfmpegArgs({ encoder: ENCODER, bitrate: BITRATE, output: { kind: 'rtmp', targets: live.targets } }),
    log,
    onProgress: (p) => {
      live.progress = p;
      if (live.status !== 'live' && p.frame > 0) {
        live.status = 'live'; live.since ||= Date.now(); live.error = '';
        log(`LIVE on ${live.dests.map((d) => d.name).join(', ')}`);
        pushState();
      }
      if (Date.now() - startedTry > 60000) { live.failures = 0; live.delay = 5000; }
    },
    onSlaveFail: (i) => {
      const d = live.dests[i];
      if (d) { d.failed = true; log(`destination "${d.name}" failed; the others keep streaming`, 'error'); alert(`${d.name} dropped`); pushState(); }
    },
    onExit: (reason) => {
      if (live.encoder !== enc) return;
      live.encoder = null; live.progress = null;
      if (shuttingDown) return;
      if (!store.data.wantLive) { live.status = 'offline'; live.since = 0; pushState(); return; }
      live.failures++;
      if (live.failures >= 8) {
        live.error = `gave up after ${live.failures} failed attempts (${reason}). Check keys and URLs.`;
        log(`stream ${live.error}`, 'error'); alert(`stream stopped: ${live.error}`);
        store.update({ wantLive: false });
        live.status = 'offline'; live.since = 0; live.failures = 0; live.delay = 5000;
        pushState(); return;
      }
      live.error = `encoder ${reason}`;
      log(`stream encoder ${reason}; retrying in ${live.delay / 1000}s`, 'error');
      alert(`stream interrupted (${reason}), retrying`);
      live.status = 'reconnecting';
      live.retry = setTimeout(startLiveEncoder, live.delay);
      live.delay = Math.min(live.delay * 2, 120000);
      pushState();
    },
  });
  pushState();
}

async function goLive() {
  if (live.encoder || live.retry || live.status !== 'offline') throw new UserError('already live');
  if (!ffmpegVersion) throw new UserError('ffmpeg is not installed on the server');
  if (renderer.info.status !== 'running') throw new UserError('the renderer is not running yet');
  const dests = store.data.destinations.filter((d) => d.enabled);
  if (!dests.length) throw new UserError('enable at least one destination first');
  const noKey = dests.filter((d) => !d.key && d.platform !== 'custom');
  if (noKey.length) throw new UserError(`missing stream key: ${noKey.map((d) => d.name).join(', ')}`);
  live.dests = dests.map((d) => ({ id: d.id, name: d.name, platform: d.platform, failed: false }));
  live.targets = dests.map(destinationTarget);
  live.targets.forEach(addSecret);
  live.failures = 0; live.delay = 5000; live.since = 0; live.error = '';
  store.update({ wantLive: true });
  log(`going live on ${live.dests.map((d) => d.name).join(', ')}`);
  startLiveEncoder();
}

async function stopLive(reason = 'stopped from the panel') {
  store.update({ wantLive: false });
  clearTimeout(live.retry); live.retry = null;
  if (live.encoder) {
    live.status = 'stopping'; pushState();
    const enc = live.encoder;
    await enc.stop();
  }
  live.encoder = null; live.progress = null; live.status = 'offline'; live.since = 0;
  log(`stream stopped (${reason})`);
  pushState();
}

function startRecording(seconds) {
  if (rec.encoder) throw new UserError('a test recording is already running');
  if (!ffmpegVersion) throw new UserError('ffmpeg is not installed on the server');
  if (renderer.info.status !== 'running') throw new UserError('the renderer is not running yet');
  fs.mkdirSync(path.dirname(recordingPath), { recursive: true });
  rec.until = Date.now() + seconds * 1000;
  log(`recording ${seconds}s test to ${path.relative(process.cwd(), recordingPath) || recordingPath} (not streaming anywhere)`);
  const enc = rec.encoder = startEncoder({
    args: buildFfmpegArgs({ encoder: ENCODER, bitrate: BITRATE, output: { kind: 'file', path: recordingPath, seconds } }),
    log,
    onExit: (reason) => {
      if (rec.encoder !== enc) return;
      rec.encoder = null; rec.until = 0;
      log(`test recording ${reason}`, reason === 'finished' ? 'info' : 'error');
      pushState();
      if (RECORD_AND_EXIT) shutdown(reason === 'finished' ? 0 : 1);
    },
  });
  pushState();
}

// ---------------- renderer: frames -> preview + encoders ----------------
const renderer = createRenderer({
  url: () => `http://127.0.0.1:${PORT}/game?bridge=1&capture=1&k=${gameToken}${store.data.orientation === 'horizontal' ? '&o=h' : ''}`,
  size: () => frameSize(store.data.orientation),
  chromePath: env.CHROME_PATH, noSandbox: env.NO_SANDBOX === '1', log,
  onFrame: (buf) => { live.encoder?.write(buf); rec.encoder?.write(buf); app.sendFrame(buf); },
  onStatus: (s) => {
    pushState();
    if (s !== 'running') return;
    if (RECORD_AND_EXIT && !rec.encoder) {
      try { startRecording(RECORD_SECONDS); } catch (e) { fatal(`cannot record: ${e.message}`); }
    }
    if (store.data.wantLive && store.data.autoResume && live.status === 'offline') {
      log('auto-resume is on: going live again after restart');
      goLive().catch((e) => log(`auto-resume failed: ${e.message}`, 'error'));
    }
  },
});

// ---------------- state for the panel ----------------
function state() {
  const { W, H } = frameSize(store.data.orientation);
  let recFile = null;
  try { const st = fs.statSync(recordingPath); recFile = { size: st.size, time: st.mtimeMs }; } catch {}
  return {
    type: 'state',
    version: VERSION,
    live: { status: live.status, since: live.since, error: live.error, dests: live.dests },
    record: { active: Boolean(rec.encoder), until: rec.until, file: recFile },
    renderer: renderer.info,
    sources: sourceStatus,
    mockForced: MOCK_FORCED,
    settings: store.publicView(),
    platforms: PLATFORMS,
    output: { width: W, height: H, fps: FPS, encoder: ENCODER, bitrate: BITRATE, ffmpeg: ffmpegVersion },
  };
}

let stateTimer = null;
function pushState() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => { stateTimer = null; app.sendAdmin(state()); }, 50);
}

function metrics() {
  const now = Date.now();
  while (accepted.length && now - accepted[0] > 60000) accepted.shift();
  const mem = process.memoryUsage();
  return {
    type: 'metrics',
    t: now,
    uptime: Math.round((now - startedAt) / 1000),
    renderer: renderer.info,
    encoder: live.progress,
    queue: queue.length,
    perMin: accepted.length,
    likes: likes.total,
    rssMb: Math.round(mem.rss / 1048576),
    heapMb: Math.round(mem.heapUsed / 1048576),
    admins: app.adminCount,
    games: app.gameCount,
    game: gameStats && now - gameStats.t < 5000 ? gameStats : null,
  };
}

const n = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v)) || 0));
const pair = (a, max) => (Array.isArray(a) ? [n(a[0], max), n(a[1], max)] : [0, 0]);

const actions = {
  live: async ({ action }) => {
    if (action === 'start') await goLive();
    else if (action === 'stop') await stopLive();
    else throw new UserError('action must be start or stop');
  },
  record: ({ seconds }) => { startRecording(n(seconds, 600) || 30); },
  destination: (body) => {
    const list = store.data.destinations;
    const i = body.id ? list.findIndex((d) => d.id === body.id) : -1;
    if (body.id && i < 0) throw new UserError('destination not found');
    if (i < 0 && list.length >= 10) throw new UserError('at most 10 destinations');
    const d = validateDestination(body, i >= 0 ? list[i] : undefined);
    addSecret(d.key); addSecret(destinationTarget(d));
    const next = list.slice();
    if (i >= 0) next[i] = d; else next.push(d);
    store.update({ destinations: next });
    log(`destination "${d.name}" ${i >= 0 ? 'updated' : 'added'}${d.enabled ? '' : ' (disabled)'}`);
    pushState();
    return { id: d.id };
  },
  'destination/delete': ({ id }) => {
    const d = store.data.destinations.find((x) => x.id === id);
    if (!d) throw new UserError('destination not found');
    store.update({ destinations: store.data.destinations.filter((x) => x.id !== id) });
    log(`destination "${d.name}" removed`);
    pushState();
  },
  settings: async (body) => {
    const patch = validateSettingsPatch(body);
    const formatChange = 'orientation' in patch && patch.orientation !== store.data.orientation;
    if (formatChange && (live.status !== 'offline' || rec.encoder)) throw new UserError('stop the stream and any test recording before changing the format');
    store.update(patch);
    if ('camera' in patch) app.sendGame({ type: 'config', camera: store.data.camera });
    if (formatChange) {                                            // new frame size: the game page reloads
      log(`format changed to ${store.data.orientation}: reloading the game`);
      if (renderer.info.status !== 'stopped') renderer.restart();
    }
    cooldown.ms = store.data.cooldownSec * 1000;
    likes.threshold = store.data.likesPerSupport;
    if ('tiktokUsername' in patch || 'twitchChannel' in patch || 'mockChat' in patch) await applySources();
    log(`settings changed: ${Object.keys(patch).join(', ') || 'nothing'}`);
    pushState();
  },
  renderer: ({ action }) => {                // reload the game page, e.g. after changing files in assets/
    if (action !== 'reload') throw new UserError('unknown renderer action');
    if (renderer.info.status === 'stopped') throw new UserError('the renderer is stopped');
    log(`reloading the game page to apply assets/${live.status === 'live' ? ' (the stream pauses for a few seconds)' : ''}`);
    renderer.restart();
    recordEvent({ src: 'admin', name: '', cmd: 'reload game', result: 'sent' });
  },
  // Studio: save the edited look as the draft (sandbox only), or apply it to the stream.
  theme: ({ theme, target }) => {
    if (target !== 'draft' && target !== 'live') throw new UserError('target must be draft or live');
    if (!theme || typeof theme !== 'object' || Array.isArray(theme)) throw new UserError('theme must be an object');
    const { cfg, errors } = parseTheme(theme);
    const files = [cfg.background, cfg.ground.texture, ...['red', 'blue'].flatMap((t) => [
      ...TYPE_KEYS.flatMap((k) => [cfg[t].units[k].model, ...cfg[t].units[k].anims]), cfg[t].base.model])];
    for (const f of new Set(files)) if (f && !f.startsWith('#') && !assets.exists(f)) errors.push(`${f} is not in the library`);
    assets.writeTheme('draft', cfg);
    if (target === 'live') {
      assets.writeTheme('live', cfg);
      log(`studio: new look applied${live.status === 'live' ? ' (the stream pauses for a few seconds while the game reloads)' : ''}`);
      if (renderer.info.status !== 'stopped') renderer.restart();
      recordEvent({ src: 'admin', name: '', cmd: 'apply look', result: 'sent' });
    }
    return { errors };
  },
  'assets/delete': ({ name }) => {
    const users = [...usesOf(themeNow('live'), name).map((u) => `${u} (on stream)`), ...usesOf(themeNow('draft'), name).map((u) => `${u} (draft)`)];
    if (users.length) throw new UserError(`${name} is still used by: ${users.join(', ')}. Pick another file there first`);
    assets.remove(name);
  },
  game: ({ action, team, count, unit }) => {
    const u = Object.hasOwn(UNIT_TYPES, unit) ? unit : 'soldier', c = n(count, 10) || 1;
    if (action === 'reset') app.sendGame({ type: 'reset' });
    else if (action === 'spawn' && (team === 0 || team === 1)) app.sendGame({ type: 'spawn', team, name: '', count: c, unit: u });
    else throw new UserError('unknown game action');
    recordEvent({ src: 'admin', name: '', cmd: action === 'reset' ? 'reset round' : describe(team, u, c), result: 'sent' });
  },
};

const app = createApp({
  host: HOST, port: PORT, auth, gameToken, log, assets,
  api: {
    state, actions,
    recordingPath: () => recordingPath,
    listAssets: () => assets.list(),
    themes: () => ({ live: themeNow('live'), draft: themeNow('draft') }),
    adminHello: () => [state(), metrics(), { type: 'logs', lines: recentLogs() }, { type: 'events', list: events }],
    gameHello: () => [{ type: 'config', camera: store.data.camera }],
    onGameStats: (m) => {
      gameStats = {
        t: Date.now(), fps: n(m.fps, 240), alive: pair(m.alive, 100), baseHp: pair(m.baseHp, 100000),
        wins: pair(m.wins, 1e6), state: m.state === 'ended' ? 'ended' : 'play', pending: n(m.pending, 1000),
        models: String(m.models ?? '').replace(/[^\w .:+()·/-]/g, '').slice(0, 160), themeErrors: n(m.themeErrors, 1000),
        calls: n(m.calls, 100000), particles: n(m.particles, 10000), camera: String(m.camera ?? '').replace(/[^a-z]/g, '').slice(0, 12),
      };
    },
  },
});
onLog((line) => app.sendAdmin({ type: 'log', line }));
setInterval(() => { if (app.adminCount) app.sendAdmin(metrics()); }, 1000);

// ---------------- boot / shutdown ----------------
let shuttingDown = false;
async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('shutting down');
  clearTimeout(live.retry);
  await Promise.allSettled([
    live.encoder?.stop(), rec.encoder?.stop(), renderer.stop(), app.close(),
    ...Object.values(sources).map((s) => s?.stop()),
  ]);
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

ffmpegVersion = await probeFfmpeg();
if (!ffmpegVersion) log('ffmpeg not found: preview works, but going live and test recordings are disabled', 'warn');
if (!store.data.autoResume && store.data.wantLive) store.update({ wantLive: false });   // after a restart we come up offline

try { await app.listen(); } catch (e) { fatal(`cannot listen on ${HOST}:${PORT}: ${e.message}`); }
log(`ProjectT ${VERSION}: control panel on http://${HOST === '0.0.0.0' ? '<this-machine>' : HOST}:${PORT}/`);
if (MOCK_FORCED) log('MOCK mode: simulated chat, TikTok/Twitch are only contacted if configured in the panel');
await applySources();
renderer.start();
