// ProjectT control panel. All server text (chat names, logs) is rendered with textContent, never innerHTML.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) el.append(c);
  return el;
}

const local = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const pad = (n) => String(n).padStart(2, '0');
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const dur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const vibrate = () => { try { navigator.vibrate?.(8); } catch {} };

let S = null;                 // last state from the server
let M = null;                 // last metrics
let tab = local.get('pt.tab', 'live');
let previewFps = local.get('pt.pvfps', 8);
let ws = null, wsDelay = 1000, wsTimer = null;

// ---------------- toast / api ----------------
let toastTimer = null;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 5000 : 2500);
}

async function api(path, body) {
  const opts = body === undefined
    ? { credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(path, opts);
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Signed out'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function act(path, body, okMsg) {
  try { await api(path, body); if (okMsg) toast(okMsg); return true; }
  catch (e) { if (e.message !== 'Signed out') toast(e.message, true); return false; }
}

// ---------------- login / boot ----------------
function showLogin() {
  closeSocket();
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#login-form').password.focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  $('#login-error').textContent = '';
  try {
    await api('/api/login', { password: f.password.value });
    f.reset();
    boot();
  } catch (err) { $('#login-error').textContent = err.message; }
});

async function boot() {
  try {
    const s = await api('/api/state');
    $('#login').hidden = true;
    $('#app').hidden = false;
    onState(s);
    showTab(tab);
    connect();
  } catch (e) {
    if (e.message !== 'Signed out') { toast(`Can't reach the server: ${e.message}`, true); setTimeout(boot, 3000); }
  }
}

// ---------------- websocket ----------------
function closeSocket() {
  clearTimeout(wsTimer);
  const s = ws; ws = null;
  try { s?.close(); } catch {}
  setConn(false);
}

function connect() {
  clearTimeout(wsTimer);
  const s = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=admin`);
  s.binaryType = 'blob';
  s.onopen = () => { wsDelay = 1000; setConn(true); sendPreviewFps(); };
  s.onmessage = (e) => {
    if (typeof e.data !== 'string') { drawFrame(e.data); return; }
    let m; try { m = JSON.parse(e.data); } catch { return; }
    handlers[m.type]?.(m);
  };
  s.onclose = () => {
    if (ws !== s) return;
    ws = null; setConn(false); updateNoSignal();
    wsTimer = setTimeout(async () => {                    // check the session before reconnecting
      try { onState(await api('/api/state')); connect(); }
      catch (e) { if (e.message !== 'Signed out') { ws = null; wsTimer = setTimeout(connect, wsDelay); } }
    }, wsDelay);
    wsDelay = Math.min(wsDelay * 2, 15000);
  };
}

function setConn(ok) {
  const c = $('#conn');
  c.classList.toggle('ok', ok);
  c.title = ok ? 'Connected to server' : 'Not connected to server';
}

const handlers = {
  state: onState,
  metrics: (m) => { M = m; renderDebug(); renderLook(); },
  logs: (m) => { logLines.length = 0; $('#log').replaceChildren(); m.lines.forEach(addLog); },
  log: (m) => addLog(m.line),
  events: (m) => { $('#events').replaceChildren(); m.list.forEach(addEvent); },
  event: (m) => addEvent(m.e),
};

// ---------------- tabs ----------------
const TABS = ['live', 'studio', 'admin', 'debug'];
let studio = null;                // the Studio's 3D code loads the first time its tab opens
function showTab(name) {
  if (!TABS.includes(name)) name = 'live';
  tab = name; local.set('pt.tab', name);
  $$('.tabbar button').forEach((b) => {
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  for (const t of TABS) $(`#tab-${t}`).hidden = t !== name;
  if (name !== 'live') $('#preview-wrap').classList.remove('expanded');
  if (name === 'debug') scrollLog();
  if (name === 'studio') {
    studio ??= import('./studio.js').then((m) => m.createStudio({ api, act, toast, confirmBox, h, $, $$, local, getState: () => S }))
      .catch((e) => { studio = null; toast(`The Studio could not load: ${e.message}`, true); });
    studio.then((s) => { if (tab === 'studio') s?.open(); });
  } else studio?.then((s) => s?.close());
  sendPreviewFps();
}
$$('.tabbar button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.addEventListener('visibilitychange', sendPreviewFps);

// ---------------- preview ----------------
const cv = $('#preview');
const ctx = cv.getContext('2d');
let drawing = false, pvFrames = 0, lastFrameAt = 0;

function sendPreviewFps() {
  const fps = tab === 'live' && !document.hidden ? previewFps : 0;   // no frames for hidden tabs: saves mobile data
  if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'preview', fps }));
  updateNoSignal();
}

async function drawFrame(blob) {
  lastFrameAt = Date.now();
  if (drawing) return;
  drawing = true;
  try {
    const bmp = await createImageBitmap(blob);
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close?.();
    pvFrames++;
    updateNoSignal();
  } catch {} finally { drawing = false; }
}

function updateNoSignal() {
  const el = $('#no-signal');
  let msg = '';
  if (!ws || ws.readyState !== 1) msg = 'Reconnecting to server…';
  else if (previewFps === 0) msg = 'Preview is off';
  else if (S && S.renderer.status !== 'running') msg = `Renderer ${S.renderer.status}…`;
  else if (Date.now() - lastFrameAt > 4000) msg = 'Waiting for frames…';
  el.textContent = msg;
  el.hidden = !msg;
}

setInterval(() => {
  $('#pv-fps').textContent = `${pvFrames} fps`;
  pvFrames = 0;
  updateNoSignal();
  renderPill();
  renderRecording();
}, 1000);

$('#expand').addEventListener('click', () => $('#preview-wrap').classList.toggle('expanded'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#preview-wrap').classList.remove('expanded'); });

function renderQuality() {
  $$('#pv-quality button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.fps) === previewFps)));
}
$$('#pv-quality button').forEach((b) => b.addEventListener('click', () => {
  previewFps = Number(b.dataset.fps); local.set('pt.pvfps', previewFps);
  renderQuality(); sendPreviewFps();
}));

// ---------------- live controls ----------------
const LIVE_TEXT = { offline: 'Offline', starting: 'Starting…', reconnecting: 'Reconnecting…', stopping: 'Stopping…' };

function renderPill() {
  if (!S) return;
  const l = S.live, p = $('#live-pill');
  p.textContent = l.status === 'live' ? `LIVE ${dur(Date.now() - l.since)}` : LIVE_TEXT[l.status] ?? l.status;
  p.className = `pill ${l.status === 'live' ? 'live' : l.status === 'offline' ? '' : 'busy'}`;
}

function renderLive() {
  const l = S.live, offline = l.status === 'offline';
  const enabled = S.settings.destinations.filter((d) => d.enabled);
  const btn = $('#golive');
  btn.textContent = offline ? 'Go live' : l.status === 'stopping' ? 'Stopping…' : 'Stop stream';
  btn.classList.toggle('stop', !offline);
  btn.disabled = l.status === 'stopping';

  const detail = $('#live-detail');
  detail.classList.toggle('err', Boolean(l.error));
  if (l.error) detail.textContent = l.error;
  else if (!offline) detail.textContent = `${S.output.width}×${S.output.height} · ${S.output.fps} fps · ${S.output.bitrate}`;
  else if (!enabled.length) detail.textContent = 'Add and enable a destination in Admin to go live.';
  else if (!S.output.ffmpeg) detail.textContent = 'ffmpeg is missing on the server. Run the Docker image to stream.';
  else detail.textContent = 'Will stream to:';

  const chips = offline
    ? enabled.map((d) => h('li', { class: d.hasKey || d.platform === 'custom' ? '' : 'bad', text: d.hasKey || d.platform === 'custom' ? d.name : `${d.name} (no key)` }))
    : l.dests.map((d) => h('li', { class: d.failed ? 'bad' : l.status === 'live' ? 'ok' : 'wait', text: d.failed ? `${d.name} failed` : d.name }));
  $('#live-dests').replaceChildren(...chips);
}

$('#golive').addEventListener('click', async () => {
  if (!S) return;
  vibrate();
  if (S.live.status === 'offline') {
    const names = S.settings.destinations.filter((d) => d.enabled).map((d) => d.name);
    if (!names.length) { toast('Enable a destination in Admin first', true); showTab('admin'); return; }
    const ok = await confirmBox('Go live?', [
      h('p', { text: 'This starts a public broadcast on:' }),
      h('ul', {}, names.map((n) => h('li', { text: n }))),
    ], 'Go live');
    if (ok) act('/api/live', { action: 'start' }, 'Starting stream…');
  } else {
    const ok = await confirmBox('Stop the stream?', [h('p', { text: 'The broadcast ends on every platform.' })], 'Stop stream');
    if (ok) act('/api/live', { action: 'stop' }, 'Stream stopped');
  }
});

const UNIT_LABELS = { soldier: 'Soldier', archer: 'Archer', knight: 'Knight', giant: 'Giant' };
let spawnUnit = UNIT_LABELS[local.get('pt.unit')] ? local.get('pt.unit') : 'soldier';
function renderSpawnUnit() {
  $$('#spawn-unit button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.unit === spawnUnit)));
}
$$('#spawn-unit button').forEach((b) => b.addEventListener('click', () => { spawnUnit = b.dataset.unit; local.set('pt.unit', spawnUnit); renderSpawnUnit(); }));
renderSpawnUnit();
$$('[data-team]').forEach((b) => b.addEventListener('click', () => {
  vibrate();
  act('/api/game', { action: 'spawn', team: Number(b.dataset.team), count: Number(b.dataset.count), unit: spawnUnit });
}));
$('#reset-round').addEventListener('click', async () => {
  if (await confirmBox('Reset the round?', [h('p', { text: 'All units are removed and both bases are healed.' })], 'Reset')) {
    act('/api/game', { action: 'reset' }, 'Round reset');
  }
});

// ---------------- confirm dialog ----------------
function confirmBox(title, body, okText) {
  const d = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-body').replaceChildren(...body);
  $('#confirm-ok').textContent = okText;
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true }));
}

// ---------------- admin: destinations ----------------
const HELP = {
  youtube: 'In YouTube Studio choose Go live → Stream, then copy the stream key. The server URL is filled in for you. Vertical streams are shown as Shorts.',
  twitch: 'Twitch Creator Dashboard → Settings → Stream: copy the primary stream key. The server URL is filled in for you.',
  tiktok: 'Copy the server URL and stream key from TikTok LIVE (needs an account with LIVE / RTMP access). The key can change per LIVE.',
  instagram: 'On instagram.com choose Create → Live video, then copy the stream URL and key. Instagram gives a new key every time you go live.',
  kick: 'Kick Dashboard → Settings → Stream: copy the Stream URL (rtmps://…) and the Stream Key.',
  custom: 'Any RTMP or RTMPS server. If your server has no separate key, put the full URL above and leave the key empty.',
};

let editing = null;
const destDialog = $('#dest-dialog');
const destForm = $('#dest-form');

function renderDestinations() {
  const list = S.settings.destinations;
  $('#dest-empty').hidden = list.length > 0;
  $('#dest-note').hidden = S.live.status === 'offline';
  $('#dest-list').replaceChildren(...list.map((d) => {
    const toggle = h('input', { type: 'checkbox', class: 'switch', 'aria-label': `Stream to ${d.name}` });
    toggle.checked = d.enabled;
    toggle.addEventListener('change', () => act('/api/destination', { id: d.id, enabled: toggle.checked }).then((ok) => { if (!ok) toggle.checked = !toggle.checked; }));
    const label = S.platforms[d.platform]?.label ?? d.platform;
    return h('li', {},
      h('button', { class: 'open', type: 'button', onclick: () => openDest(d) },
        h('span', { class: `plat ${d.platform}`, text: label[0], 'aria-hidden': 'true' }),
        h('span', { class: 'meta' },
          h('b', { text: d.name }),
          h('span', { text: `${label} · ${d.hasKey ? `key ${d.keyHint}` : 'no key'}` }))),
      toggle);
  }));
}

function updateDestHelp() {
  $('#dest-help').textContent = HELP[destForm.platform.value] ?? '';
  destForm.name.placeholder = S.platforms[destForm.platform.value]?.label ?? '';
}

function openDest(d = null) {
  editing = d;
  destForm.reset();
  $('#dest-error').textContent = '';
  $('#dest-title').textContent = d ? 'Edit destination' : 'Add destination';
  destForm.platform.value = d?.platform ?? 'youtube';
  lastPlatform = destForm.platform.value;
  destForm.name.value = d?.name ?? '';
  destForm.url.value = d?.url ?? S.platforms[destForm.platform.value].url;
  destForm.key.value = '';
  destForm.key.type = 'password';
  destForm.key.placeholder = d?.hasKey ? `unchanged (${d.keyHint})` : 'paste the stream key';
  destForm.enabled.checked = d?.enabled ?? true;
  $('#dest-delete').hidden = !d;
  updateDestHelp();
  destDialog.showModal();
}

let lastPlatform = 'youtube';
destForm.platform.addEventListener('focus', () => { lastPlatform = destForm.platform.value; });
destForm.platform.addEventListener('change', () => {
  const prevDefault = S.platforms[lastPlatform]?.url ?? '';
  if (!destForm.url.value || destForm.url.value === prevDefault) destForm.url.value = S.platforms[destForm.platform.value].url;
  lastPlatform = destForm.platform.value;
  updateDestHelp();
});
$('#key-toggle').addEventListener('click', () => { destForm.key.type = destForm.key.type === 'password' ? 'text' : 'password'; });
destDialog.querySelector('[data-close]').addEventListener('click', () => destDialog.close());
$('#add-dest').addEventListener('click', () => openDest());

destForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    platform: destForm.platform.value, name: destForm.name.value, url: destForm.url.value,
    key: destForm.key.value, enabled: destForm.enabled.checked,
  };
  if (editing) body.id = editing.id;
  try {
    await api('/api/destination', body);
    destDialog.close();
    toast(editing ? 'Destination saved' : 'Destination added');
  } catch (err) { $('#dest-error').textContent = err.message; }
});

$('#dest-delete').addEventListener('click', async () => {
  if (!editing) return;
  const d = editing;
  destDialog.close();
  if (await confirmBox(`Delete ${d.name}?`, [h('p', { text: 'Its stream key is removed from the server.' })], 'Delete')) {
    act('/api/destination/delete', { id: d.id }, 'Destination deleted');
  }
});

// ---------------- admin: forms ----------------
function trackDirty(form) { form.addEventListener('input', () => { form.dataset.dirty = '1'; }); }
trackDirty($('#sources-form'));
trackDirty($('#rules-form'));

function fillForm(form, values) {
  if (form.dataset.dirty) return;                          // never overwrite what the user is typing
  for (const [k, v] of Object.entries(values)) {
    const el = form.elements[k];
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = Boolean(v); else el.value = v;
  }
}

// ---------------- admin: chat command table ----------------
let cmdRows = null;                                       // the table as edited; null = show what the server has
function renderCommands() {
  const form = $('#rules-form');
  if (!cmdRows || !form.dataset.dirty) cmdRows = S.settings.commands.map((r) => ({ ...r }));
  const touched = () => { form.dataset.dirty = '1'; };
  const rows = cmdRows.map((r, i) => {
    const unit = h('select', { 'aria-label': 'Unit type' }, ...Object.entries(UNIT_LABELS).map(([v, t]) => h('option', { value: v, text: t })));
    unit.value = r.unit;
    unit.addEventListener('change', () => { r.unit = unit.value; touched(); });
    const count = h('input', { type: 'number', min: '1', max: '10', inputmode: 'numeric', value: String(r.count), 'aria-label': 'How many' });
    count.addEventListener('input', () => { r.count = Number(count.value); });
    const del = h('button', { class: 'icon-btn', type: 'button', text: '×', 'aria-label': 'Remove command', disabled: i === 0 });
    del.addEventListener('click', () => { cmdRows.splice(i, 1); touched(); renderCommands(); });
    let word;
    if (i === 0) word = h('span', { class: 'cmd-word cmd-fixed', text: '!red / !blue' });
    else {
      const input = h('input', { value: r.word, maxlength: '12', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Command word' });
      input.addEventListener('input', () => { r.word = input.value.trim().toLowerCase(); });
      word = h('label', { class: 'cmd-word' }, '!', input);
    }
    return h('div', { class: 'cmd-row' }, word, unit, count, del);
  });
  $('#cmd-list').replaceChildren(h('div', { class: 'cmd-head' }, h('span', { text: 'Viewers type' }), h('span', { text: 'Spawns' }), h('span', { text: 'How many' }), h('span')), ...rows);
  $('#cmd-add').disabled = cmdRows.length >= 12;
}
$('#cmd-add').addEventListener('click', () => {
  if (cmdRows.length >= 12) return;
  cmdRows.push({ word: '', unit: 'soldier', count: 1 });
  $('#rules-form').dataset.dirty = '1';
  renderCommands();
  $('#cmd-list').lastElementChild.querySelector('input')?.focus();
});

// ---------------- admin: camera & format ----------------
function renderFormat() {
  const st = S.settings, liveNow = S.live.status !== 'offline' || S.record.active;
  $$('#camera-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.camera === st.camera)));
  $$('#format-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.format === st.orientation));
    b.disabled = liveNow && b.dataset.format !== st.orientation;
  });
  const land = S.output.width > S.output.height;                // the preview takes the stream's shape
  $('#preview-wrap').classList.toggle('landscape', land);
  $('#tab-live').classList.toggle('landscape', land);
  if (cv.width !== S.output.width || cv.height !== S.output.height) { cv.width = S.output.width; cv.height = S.output.height; }
  $('#sandbox').href = `/game?theme=draft${st.orientation === 'horizontal' ? '&o=h' : ''}`;
}
$$('#camera-seg button').forEach((b) => b.addEventListener('click', () => {
  if (S && b.dataset.camera !== S.settings.camera) act('/api/settings', { camera: b.dataset.camera }, b.dataset.camera === 'fixed' ? 'Camera: fixed overview' : 'Camera: cinematic');
}));
$$('#format-seg button').forEach((b) => b.addEventListener('click', async () => {
  if (!S || b.dataset.format === S.settings.orientation) return;
  const horiz = b.dataset.format === 'horizontal';
  const ok = await confirmBox(`Switch to ${horiz ? 'horizontal 16:9' : 'vertical 9:16'}?`, [h('p', {
    text: `The game reloads in the new shape and the round restarts. ${horiz ? 'TikTok and Instagram expect vertical video.' : 'Twitch and Kick viewers usually watch horizontal video.'}`,
  })], 'Switch');
  if (ok) act('/api/settings', { orientation: b.dataset.format }, 'Format changed: the game is reloading');
}));

function renderAdmin() {
  const st = S.settings;
  renderDestinations();
  fillForm($('#sources-form'), { tiktokUsername: st.tiktokUsername, twitchChannel: st.twitchChannel, mockChat: st.mockChat || S.mockForced });
  $('#sources-form').elements.mockChat.disabled = S.mockForced;
  for (const dot of $$('.dot[data-src]')) {
    const s = S.sources[dot.dataset.src];
    dot.className = `dot ${s.status}`;
    dot.title = `${s.status}${s.detail ? `: ${s.detail}` : ''}`;
  }
  const details = Object.entries(S.sources).filter(([, s]) => s.status !== 'off').map(([n, s]) => `${n}: ${s.status}${s.detail ? ` (${s.detail})` : ''}`);
  $('#src-detail').textContent = S.mockForced ? `Simulated chat forced on by --mock. ${details.join(' · ')}` : details.join(' · ');
  fillForm($('#rules-form'), { chatEnabled: st.chatEnabled, likesEnabled: st.likesEnabled, cooldownSec: st.cooldownSec, likesPerSupport: st.likesPerSupport });
  if (!$('#rules-form').dataset.dirty) renderCommands();
  renderFormat();
  $('#autoResume').checked = st.autoResume;

  const o = S.output;
  $('#stream-info').replaceChildren(...[
    ['Output', `${o.width}×${o.height} · ${o.fps} fps`], ['Encoder', `${o.encoder} · ${o.bitrate}`],
    ['FFmpeg', o.ffmpeg ?? 'not installed'],
  ].flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));
  $('#version').textContent = `ProjectT ${S.version}`;
  renderRecording();
}

$('#sources-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const ok = await act('/api/settings', { tiktokUsername: f.tiktokUsername.value, twitchChannel: f.twitchChannel.value, mockChat: f.mockChat.checked }, 'Chat sources saved');
  if (ok) delete f.dataset.dirty;
});
$('#rules-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const ok = await act('/api/settings', {
    chatEnabled: f.chatEnabled.checked, likesEnabled: f.likesEnabled.checked,
    cooldownSec: Number(f.cooldownSec.value), likesPerSupport: Number(f.likesPerSupport.value),
    commands: cmdRows.map((r) => ({ word: r.word, unit: r.unit, count: r.count })),
  }, 'Rules saved');
  if (ok) { delete f.dataset.dirty; cmdRows = null; renderCommands(); }
});
$('#autoResume').addEventListener('change', (e) => act('/api/settings', { autoResume: e.target.checked }, 'Saved'));

function renderRecording() {
  if (!S) return;
  const r = S.record, btn = $('#test-rec');
  btn.disabled = r.active || !S.output.ffmpeg;
  btn.textContent = r.active ? `Recording… ${Math.max(0, Math.ceil((r.until - Date.now()) / 1000))} s` : 'Record 30 s test';
  $('#rec-play').hidden = !r.file || r.active;
}
$('#test-rec').addEventListener('click', () => act('/api/record', { seconds: 30 }, 'Recording a 30 s test…'));
$('#rec-play').addEventListener('click', () => {
  const v = $('#rec-video');
  v.src = `/api/recording?v=${Math.round(S.record.file.time)}`;
  v.hidden = false;
  v.play?.().catch(() => {});
});
$('#logout').addEventListener('click', async () => { await act('/api/logout', {}); showLogin(); });

function renderLook() {
  const g = M?.game, r = M?.renderer;
  const rows = g
    ? [['Models', g.models || '–'], ['Draw calls', g.calls], ['Theme problems', g.themeErrors ? `${g.themeErrors}, see the server log in Debug` : 'none']]
    : [['Game page', r?.status === 'running' ? 'connecting…' : r?.status ?? '–']];
  $('#look-info').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: String(v) })]));
  $('#reload-game').disabled = !r || r.status === 'starting' || r.status === 'restarting';
}
$('#reload-game').addEventListener('click', async () => {
  const live = S?.live.status === 'live';
  const ok = await confirmBox('Reload the game?', [h('p', {
    text: live ? 'New models and textures are loaded, and the round restarts. The stream pauses for a few seconds while the game reloads.'
      : 'New models and textures are loaded, and the round restarts.',
  })], 'Reload');
  if (ok) act('/api/renderer', { action: 'reload' }, 'Reloading the game…');
});

// ---------------- debug ----------------
const tile = (label, value, cls = '', note = '') => h('div', { class: `tile ${cls}` }, h('span', { text: label }),
  h('b', { text: String(value), title: String(value) }), ...(note ? [h('small', { text: note })] : []));

function renderDebug() {
  if (!M) return;
  const e = M.encoder, r = M.renderer, gfx = r.graphics;
  $('#metrics').replaceChildren(
    tile('Renderer', r.status === 'running' ? `${r.fps} fps` : r.status, r.status !== 'running' ? 'bad' : r.fps < 20 ? 'warn' : ''),
    tile('Graphics', !gfx || gfx.name === 'unknown' ? '–' : gfx.gpu ? 'GPU' : 'CPU only',
      r.status === 'running' && gfx && gfx.name !== 'unknown' && !gfx.gpu ? 'warn' : '', gfx?.gpu ? gfx.name : ''),
    tile('Encoder', e ? `${e.fps.toFixed(0)} fps · ${e.speed || '–'}` : 'idle', e && e.fps < 25 ? 'warn' : ''),
    tile('Bitrate', e?.bitrate || '–'),
    tile('Stream time', e?.outTime || '–'),
    tile('Dropped / dup', e ? `${e.drop} / ${e.dup}` : '–', e?.drop > 0 ? 'warn' : ''),
    tile('Commands / min', M.perMin),
    tile('Queue', M.queue, M.queue > 100 ? 'warn' : ''),
    tile('Likes (total)', M.likes),
    tile('Memory', `${M.rssMb} MB`, M.rssMb > 600 ? 'warn' : ''),
    tile('Uptime', dur(M.uptime * 1000)),
    tile('Panels / game pages', `${M.admins} / ${M.games}`, M.games ? '' : 'bad'),
    tile('Renderer restarts', r.restarts, r.restarts ? 'warn' : ''),
  );
  const g = M.game;
  $('#game-tiles').replaceChildren(...(g ? [
    tile('Game fps', g.fps, g.fps < 25 ? 'warn' : ''), tile('Round', g.state === 'ended' ? 'ended' : 'playing'),
    tile('Red units', g.alive[0]), tile('Blue units', g.alive[1]),
    tile('Red base', g.baseHp[0]), tile('Blue base', g.baseHp[1]),
    tile('Score', `${g.wins[0]} – ${g.wins[1]}`), tile('Waiting spawns', g.pending),
    tile('Draw calls', g.calls, g.calls > 150 ? 'warn' : ''), tile('Particles', g.particles), tile('Camera shot', g.camera || '–'),
    tile('Theme problems', g.themeErrors, g.themeErrors ? 'warn' : ''),
  ] : [tile('Game page', 'not connected', 'bad')]));
}

const logLines = [];
function addLog(line) {
  const box = $('#log');
  const el = h('div', { class: line.level }, h('time', { text: clock(line.t) }), line.msg);
  logLines.push(el);
  box.append(el);
  if (logLines.length > 300) logLines.shift().remove();
  scrollLog();
}
function scrollLog() {
  if ($('#log-follow').checked && !$('#tab-debug').hidden) $('#log').scrollTop = $('#log').scrollHeight;
}
$('#log-follow').addEventListener('change', scrollLog);

const BAD_RESULTS = new Set(['chat off', 'queue full']);
function addEvent(e) {
  const list = $('#events');
  list.prepend(h('li', {},
    h('time', { text: clock(e.t) }),
    h('span', { class: 'src', text: e.src }),
    h('span', { class: 'who', text: `${e.name ? `${e.name} · ` : ''}${e.cmd}` }),
    h('span', { class: `res ${BAD_RESULTS.has(e.result) ? 'bad' : e.result}`, text: e.result })));
  while (list.children.length > 40) list.lastChild.remove();
  $('#events-empty').hidden = list.children.length > 0;
}

// ---------------- state ----------------
function onState(s) {
  S = s;
  renderPill();
  renderLive();
  renderAdmin();
  updateNoSignal();
}

renderQuality();
boot();
