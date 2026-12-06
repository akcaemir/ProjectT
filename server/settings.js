import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { UNIT_TYPES, DEFAULT_COMMANDS, MAX_COMMANDS, MAX_SPAWN, WORD_RE } from '../src/units.js';

// Errors whose message is safe to show in the admin panel.
export class UserError extends Error {
  constructor(msg) { super(msg); this.userError = true; }
}

// Default server URLs. TikTok, Instagram and Kick hand out a per-account URL, so the user pastes it.
export const PLATFORMS = {
  youtube:   { label: 'YouTube',   url: 'rtmp://a.rtmp.youtube.com/live2' },
  twitch:    { label: 'Twitch',    url: 'rtmp://live.twitch.tv/app' },
  tiktok:    { label: 'TikTok',    url: '' },
  instagram: { label: 'Instagram', url: '' },
  kick:      { label: 'Kick',      url: '' },
  custom:    { label: 'Custom',    url: '' },
};

const DEFAULTS = {
  destinations: [],
  tiktokUsername: '',
  twitchChannel: '',
  mockChat: false,
  chatEnabled: true,
  likesEnabled: true,
  cooldownSec: 15,
  likesPerSupport: 100,
  autoResume: false,
  wantLive: false,
  commands: DEFAULT_COMMANDS,
  camera: 'cinematic',             // or 'fixed'
  orientation: 'vertical',         // or 'horizontal'
};

// '|', '[', ']' and '\' are separators/escapes in FFmpeg's tee muxer; quotes and spaces never belong in a URL or key.
const FORBIDDEN = /[|[\]\\'"`<>\s]/;
const cleanName = (s) => String(s ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 24);

export function validateDestination(input, existing) {
  const d = { ...(existing ?? { id: crypto.randomBytes(6).toString('hex'), key: '' }) };
  if (input.platform !== undefined) {
    if (!Object.hasOwn(PLATFORMS, input.platform)) throw new UserError('unknown platform');
    d.platform = input.platform;
  }
  if (input.name !== undefined) d.name = cleanName(input.name);
  if (input.url !== undefined) {
    const url = String(input.url).trim();
    if (url.length > 300 || FORBIDDEN.test(url) || !/^rtmps?:\/\/[^/\s]+(\/.*)?$/i.test(url)) {
      throw new UserError('server URL must start with rtmp:// or rtmps:// and contain no spaces or | [ ] \\');
    }
    d.url = url;
  }
  if (input.key !== undefined && input.key !== '') {          // empty key on edit = keep the stored one
    const key = String(input.key).trim();
    if (key.length > 300 || FORBIDDEN.test(key) || !/^[\x21-\x7e]+$/.test(key)) {
      throw new UserError('stream key contains characters that are not allowed');
    }
    d.key = key;
  }
  if (input.enabled !== undefined) d.enabled = Boolean(input.enabled);
  d.platform ??= 'custom';
  d.name ||= PLATFORMS[d.platform].label;
  d.enabled ??= true;
  d.url ||= PLATFORMS[d.platform].url;
  if (!d.url) throw new UserError('server URL is required');
  return d;
}

// FFmpeg reads the first part of the path as the RTMP "app" and the rest as the stream name. Kick shows its server
// URL without a path (rtmps://….global-contribute.live-video.net): with the key added straight after the host, FFmpeg
// would send the key as the app and an empty stream name, and the server hangs up. A URL without a path therefore
// gets the usual app name "app" (Kick, Twitch, Amazon IVS).
export function destinationTarget(d) {
  if (!d.key) return d.url;
  let url = d.url.replace(/\/+$/, '');
  if (/^rtmps?:\/\/[^/]+$/i.test(url)) url += '/app';
  return `${url}/${d.key}`;
}

// The chat command table. Row 1 is plain !red / !blue (no word); the others need a unique word.
export function validateCommands(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_COMMANDS) throw new UserError(`commands: 1 to ${MAX_COMMANDS} rows`);
  const seen = new Set();
  return list.map((r, i) => {
    const word = String(r?.word ?? '').trim().toLowerCase().replace(/^!/, '');
    if (i === 0 && word) throw new UserError('the first command is plain !red / !blue and has no word');
    if (i > 0) {
      if (!WORD_RE.test(word)) throw new UserError(`command "${word || '(empty)'}": use 2-12 letters or digits`);
      if (word === 'red' || word === 'blue') throw new UserError('red and blue are the team names, pick another word');
      if (seen.has(word)) throw new UserError(`the word "${word}" is used twice`);
      seen.add(word);
    }
    if (!Object.hasOwn(UNIT_TYPES, r?.unit)) throw new UserError(`command "${word || 'red/blue'}": unknown unit type`);
    const count = Math.round(Number(r?.count));
    if (!Number.isFinite(count) || count < 1 || count > MAX_SPAWN) throw new UserError(`command "${word || 'red/blue'}": count must be 1 to ${MAX_SPAWN}`);
    return { word, unit: r.unit, count };
  });
}

export function validateSettingsPatch(p) {
  const out = {};
  const bool = (k) => { if (p[k] !== undefined) out[k] = Boolean(p[k]); };
  const int = (k, min, max) => {
    if (p[k] === undefined) return;
    const n = Math.round(Number(p[k]));
    if (!Number.isFinite(n) || n < min || n > max) throw new UserError(`${k} must be between ${min} and ${max}`);
    out[k] = n;
  };
  if (p.tiktokUsername !== undefined) {
    const u = String(p.tiktokUsername).trim().replace(/^@/, '');
    if (!/^[\w.]{0,24}$/.test(u)) throw new UserError('TikTok username: letters, numbers, _ and . only');
    out.tiktokUsername = u;
  }
  if (p.twitchChannel !== undefined) {
    const c = String(p.twitchChannel).trim().replace(/^#/, '').toLowerCase();
    if (!/^[a-z0-9_]{0,25}$/.test(c)) throw new UserError('Twitch channel: letters, numbers and _ only');
    out.twitchChannel = c;
  }
  ['mockChat', 'chatEnabled', 'likesEnabled', 'autoResume'].forEach(bool);
  if (p.commands !== undefined) out.commands = validateCommands(p.commands);
  if (p.camera !== undefined) {
    if (!['cinematic', 'fixed'].includes(p.camera)) throw new UserError('camera must be cinematic or fixed');
    out.camera = p.camera;
  }
  if (p.orientation !== undefined) {
    if (!['vertical', 'horizontal'].includes(p.orientation)) throw new UserError('format must be vertical or horizontal');
    out.orientation = p.orientation;
  }
  int('cooldownSec', 3, 120);
  int('likesPerSupport', 10, 10000);
  return out;
}

// Settings live in DATA_DIR (a Docker volume), never in the repo. The file holds stream keys: mode 0600.
export class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    fs.mkdirSync(dir, { recursive: true });
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    this.data = { ...DEFAULTS, ...saved };
  }

  update(patch) {
    Object.assign(this.data, patch);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  // Random key for signing login cookies; created once and kept in the data volume.
  secret() {
    const f = path.join(this.dir, 'session.key');
    try { const s = fs.readFileSync(f, 'utf8').trim(); if (/^[0-9a-f]{64}$/.test(s)) return s; } catch {}
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(f, s, { mode: 0o600 });
    return s;
  }

  // What the browser may see: stream keys are never sent back, only their last 4 characters.
  publicView() {
    const { destinations, wantLive, ...rest } = this.data;
    return {
      ...rest,
      destinations: destinations.map(({ key, ...d }) => ({ ...d, hasKey: Boolean(key), keyHint: key ? `••••${key.slice(-4)}` : '' })),
    };
  }
}
