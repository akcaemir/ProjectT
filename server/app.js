import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { parseCookies, safeEqual } from './auth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COOKIE = 'pt_session';

// Allow-list: nothing outside these paths is ever served (.env, data/, server/, ...).
const STATIC = {
  '/': 'admin.html',
  '/game': 'index.html',
  '/vendor/three.module.js': 'node_modules/three/build/three.module.js',
  '/manifest.webmanifest': 'src/manifest.webmanifest',
  '/icon.svg': 'src/icon.svg',
};
const SRC_RE = /^\/src\/[\w-]+\.(js|css)$/;
// Three.js add-ons (GLTF loader, orbit controls and helpers), straight from node_modules.
const JSM_RE = /^\/vendor\/jsm\/(loaders|utils|controls)\/\w+\.js$/;
// Models and textures: Studio uploads, then the repo's assets/ folder (see server/assets.js).
// Names may use letters, digits, _ - and single dots, so ".." can't match.
const ASSET_RE = /^\/assets\/((?:[\w-]+\/){0,3}[\w-]+(?:\.[\w-]+)*\.(glb|gltf|bin|png|jpe?g|webp|json))$/i;
export const assetPath = (p) => ASSET_RE.exec(p)?.[1] ?? null;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
};
export function staticFile(p) {
  if (STATIC[p]) return STATIC[p];
  if (SRC_RE.test(p)) return p.slice(1);
  if (JSM_RE.test(p)) return 'node_modules/three/examples/' + p.slice('/vendor/'.length);
  return null;
}
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
// The panel's only inline script is its import map (the Studio's 3D view needs it); it's allowed by hash.
// Browsers hash the text with line endings normalized to \n (a Windows checkout may have \r\n).
const importMap = /<script type="importmap">([\s\S]*?)<\/script>/.exec(fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8').replace(/\r\n?/g, '\n'))?.[1];
const IMPORT_MAP_HASH = importMap ? ` 'sha256-${crypto.createHash('sha256').update(importMap).digest('base64')}'` : '';
// blob:/data: in connect-src: the GLTF loader reads textures embedded in .glb files through blob URLs.
const ADMIN_CSP = `default-src 'self'; script-src 'self'${IMPORT_MAP_HASH}; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; `
  + "connect-src 'self' ws: wss: blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const json = (res, code, obj) => {
  res.writeHead(code, { ...BASE_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const text = (res, code, s) => { res.writeHead(code, { ...BASE_HEADERS, 'Content-Type': 'text/plain' }); res.end(s); };

function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return false;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

function readJson(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) { reject(new Error('expected JSON')); return; }
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try { const v = JSON.parse(Buffer.concat(chunks).toString() || '{}'); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

// HTTP server: static pages, admin API (password session), and a WebSocket hub with two roles:
//   admin - the control panel (needs the session cookie): gets state, metrics, logs and preview frames
//   game  - the headless renderer's page (needs a per-boot random token): gets spawn events, sends stats
export function createApp({ host, port, auth, gameToken, api, assets, log }) {
  const isAuthed = (req) => auth.verify(parseCookies(req.headers.cookie)[COOKIE]);
  const admins = new Set(), games = new Set();

  async function serveAsset(req, res, abs) {               // streamed: models can be tens of MB
    let st;
    try { st = await fs.promises.stat(abs); } catch { text(res, 404, 'not found'); return; }
    res.writeHead(200, {
      ...BASE_HEADERS, 'Content-Type': TYPES[path.extname(abs).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': st.size, 'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(abs).pipe(res);
  }

  async function serveFile(req, res, file, extra = {}) {
    let buf;
    try { buf = await fs.promises.readFile(path.join(ROOT, file)); } catch { text(res, 404, 'not found'); return; }
    res.writeHead(200, {
      ...BASE_HEADERS, ...extra,
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': file.startsWith('node_modules/') ? 'public, max-age=86400' : 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  }

  async function serveRecording(req, res) {                // Range support: mobile Safari needs it for <video>
    const file = api.recordingPath();
    let st;
    try { st = await fs.promises.stat(file); } catch { json(res, 404, { error: 'no test recording yet' }); return; }
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0, end = st.size - 1, code = 200;
    if (m) {
      start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
      end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return; }
      code = 206;
    }
    res.writeHead(code, {
      ...BASE_HEADERS, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      'Content-Length': end - start + 1, ...(code === 206 ? { 'Content-Range': `bytes ${start}-${end}/${st.size}` } : {}),
    });
    fs.createReadStream(file, { start, end }).pipe(res);
  }

  async function handleApi(req, res, p) {
    if (req.method === 'POST' && !sameOrigin(req)) { json(res, 403, { error: 'cross-origin request refused' }); return; }

    if (p === '/api/login' && req.method === 'POST') {
      if (!auth.allowAttempt()) { json(res, 429, { error: 'Too many attempts. Wait 10 minutes.' }); return; }
      const body = await readJson(req);
      if (!auth.checkPassword(body.password)) {
        auth.recordFailure(); log('admin login failed', 'warn');
        json(res, 401, { error: 'Wrong password' }); return;
      }
      res.setHeader('Set-Cookie', `${COOKIE}=${auth.issue()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${auth.maxAgeSec}`);
      log('admin signed in');
      json(res, 200, { ok: true }); return;
    }
    if (p === '/api/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      json(res, 200, { ok: true }); return;
    }

    if (!isAuthed(req)) { json(res, 401, { error: 'login required' }); return; }
    if (req.method === 'GET' && p === '/api/state') { json(res, 200, api.state()); return; }
    if (req.method === 'GET' && p === '/api/recording') { await serveRecording(req, res); return; }
    if (req.method === 'GET' && p === '/api/assets') { json(res, 200, api.listAssets()); return; }
    if (req.method === 'GET' && p === '/api/theme') { json(res, 200, api.themes()); return; }
    if (req.method !== 'POST') { json(res, 405, { error: 'method not allowed' }); return; }

    if (p === '/api/assets/upload') {                      // raw file body; the name comes in the query string
      if (!String(req.headers['content-type'] ?? '').startsWith('application/octet-stream')) { json(res, 400, { error: 'expected a file' }); return; }
      const q = new URL(req.url, 'http://x').searchParams;
      try {
        json(res, 200, { ok: true, file: await assets.save(q.get('name'), req, { replace: q.get('replace') === '1' }) });
      } catch (e) {
        if (!e.userError) throw e;
        if (!res.headersSent && !req.socket.destroyed) {
          res.setHeader('Connection', 'close');            // don't wait for the rest of a refused upload
          json(res, e.exists ? 409 : 400, { error: e.message, exists: Boolean(e.exists) });
        }
        req.resume();
      }
      return;
    }

    const action = api.actions[p.slice('/api/'.length)];
    if (!action) { json(res, 404, { error: 'unknown action' }); return; }
    const body = await readJson(req);
    try {
      json(res, 200, { ok: true, ...(await action(body)) });
    } catch (e) {
      if (e.userError) json(res, 400, { error: e.message });
      else throw e;
    }
  }

  async function handle(req, res) {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/healthz') { text(res, 200, 'ok'); return; }
    if (p.startsWith('/api/')) { await handleApi(req, res, p); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { text(res, 405, 'method not allowed'); return; }
    const rel = assetPath(p);
    if (rel) {
      const abs = assets.resolve(rel);
      if (abs) await serveAsset(req, res, abs); else text(res, 404, 'not found');
      return;
    }
    const file = staticFile(p);
    if (!file) { text(res, 404, 'not found'); return; }
    await serveFile(req, res, file, p === '/' ? { 'Content-Security-Policy': ADMIN_CSP } : {});
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const userFacing = /^(expected JSON|body too large|invalid JSON)$/.test(e.message);
      if (!userFacing) log(`http error on ${req.method} ${req.url?.split('?')[0]}: ${e.message}`, 'error');
      if (!res.headersSent) json(res, userFacing ? 400 : 500, { error: userFacing ? e.message : 'internal error' });
      else res.destroy();
    });
  });

  // ---- WebSocket hub ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const reject = (socket, code) => {
    socket.write(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    const role = url.searchParams.get('role');
    if (url.pathname !== '/ws') return reject(socket, 404);
    if (req.headers.origin && !sameOrigin(req)) return reject(socket, 403);          // other websites can't connect
    if (role === 'game') { if (!safeEqual(url.searchParams.get('k'), gameToken)) return reject(socket, 401); }
    else if (role === 'admin') { if (!req.headers.origin || !isAuthed(req)) return reject(socket, 401); }
    else return reject(socket, 400);
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isAlive = true;
      ws.on('pong', () => { ws.isAlive = true; });
      if (role === 'admin') onAdmin(ws); else onGame(ws);
    });
  });

  function onAdmin(ws) {
    const client = { ws, fps: 8, last: 0 };
    admins.add(client);
    for (const msg of api.adminHello()) ws.send(JSON.stringify(msg));
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m; try { m = JSON.parse(data.toString()); } catch { return; }
      if (m?.type === 'preview') client.fps = Math.max(0, Math.min(15, Math.round(Number(m.fps)) || 0));
    });
    ws.on('close', () => admins.delete(client));
    ws.on('error', () => {});
  }

  function onGame(ws) {
    games.add(ws);
    for (const msg of api.gameHello?.() ?? []) ws.send(JSON.stringify(msg));
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let m; try { m = JSON.parse(data.toString()); } catch { return; }
      if (m?.type === 'stats') api.onGameStats(m);
    });
    ws.on('close', () => games.delete(ws));
    ws.on('error', () => {});
  }

  const heartbeat = setInterval(() => {                    // drop sockets of phones that went to sleep
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);

  return {
    listen: () => new Promise((resolve, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(port, host, resolve);
    }),
    close: () => new Promise((resolve) => {
      clearInterval(heartbeat);
      wss.clients.forEach((c) => c.terminate());
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
    get adminCount() { return admins.size; },
    get gameCount() { return games.size; },
    sendAdmin(obj) {
      const msg = JSON.stringify(obj);
      for (const c of admins) if (c.ws.readyState === 1) c.ws.send(msg);
    },
    sendFrame(buf) {                                       // per-client fps cap + skip when a slow phone falls behind
      const now = Date.now();
      for (const c of admins) {
        if (!c.fps || c.ws.readyState !== 1 || now - c.last < 1000 / c.fps || c.ws.bufferedAmount > 1.5e6) continue;
        c.last = now;
        c.ws.send(buf, { binary: true });
      }
    },
    sendGame(obj) {
      const msg = JSON.stringify(obj);
      for (const ws of games) if (ws.readyState === 1) ws.send(msg);
      return games.size > 0;
    },
  };
}
