// Central logger: every line is redacted (stream keys, RTMP paths) before it reaches the console,
// the in-memory ring buffer, or the admin panel's debug screen.
const MAX_LINES = 300;
const lines = [];
const secrets = new Set();
const listeners = new Set();

export function addSecret(s) {
  if (s && String(s).length >= 4) secrets.add(String(s));
}

export function redact(s) {
  let out = String(s);
  for (const k of secrets) out = out.split(k).join('***');
  return out.replace(/(rtmps?:\/\/[^/\s'"]+)\/[^\s'"]*/gi, '$1/***');   // never show what follows the host
}

export function log(msg, level = 'info') {
  const line = { t: Date.now(), level, msg: redact(msg).slice(0, 2000) };
  const tag = level === 'info' ? '' : `${level.toUpperCase()} `;
  console.log(`${new Date(line.t).toISOString()} ${tag}${line.msg}`);
  lines.push(line);
  if (lines.length > MAX_LINES) lines.shift();
  for (const fn of listeners) fn(line);
}

export const recentLogs = () => lines.slice();
export function onLog(fn) { listeners.add(fn); return () => listeners.delete(fn); }
