export function sanitizeName(s) {
  return String(s ?? '').replace(/[^\p{L}\p{N}_.\- ]/gu, '').trim().slice(0, 16);
}

// Chat commands. words: the configured command words (lowercase). Returns { team, word } or null:
//   "!red" / "!blue"                -> plain command (word '')
//   "!red archer" / "!archer blue"  -> that word for that team
//   "!archer"                       -> that word, team null (the server picks: the viewer's last team, else the smaller one)
// A number at the end ("!red 2", the old form) is ignored. Anything else is ordinary chat.
export function parseCommand(text, words = []) {
  const m = /^\s*!([a-z0-9]{1,16})(?:\s+([a-z0-9]{1,16}))?(?:\s+\d{1,2})?\s*$/i.exec(String(text ?? '').slice(0, 40));
  if (!m) return null;
  const a = m[1].toLowerCase(), b = m[2]?.toLowerCase();
  const team = (w) => (w === 'red' ? 0 : w === 'blue' ? 1 : -1);
  if (team(a) >= 0) {
    if (b === undefined || /^\d+$/.test(b)) return { team: team(a), word: '' };
    return words.includes(b) ? { team: team(a), word: b } : null;
  }
  if (!words.includes(a)) return null;
  if (b === undefined || /^\d+$/.test(b)) return { team: null, word: a };
  return team(b) >= 0 ? { team: team(b), word: a } : null;
}

// Remembers which team each viewer picked last, so "!archer" alone joins it. Bounded: oldest entries go first.
export class TeamMemory {
  constructor(max = 5000) { this.max = max; this.map = new Map(); }
  get(key) { return this.map.get(key); }
  set(key, team) {
    this.map.delete(key);
    this.map.set(key, team);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
}

// Per-user cooldown. Returns true (and records) if the user may act now.
export class Cooldown {
  constructor(ms, now = () => Date.now()) { this.ms = ms; this.now = now; this.last = new Map(); }
  try(key) {
    const t = this.now();
    if (this.last.size > 5000) this.prune(t);
    const prev = this.last.get(key);
    if (prev !== undefined && t - prev < this.ms) return false;
    this.last.set(key, t);
    return true;
  }
  prune(t = this.now()) {
    for (const [k, v] of this.last) if (t - v >= this.ms) this.last.delete(k);
  }
}

// Bounded FIFO: when full, new items are dropped (never grows without limit).
export class SpawnQueue {
  constructor(maxLen = 200) { this.maxLen = maxLen; this.items = []; }
  push(item) { if (this.items.length >= this.maxLen) return false; this.items.push(item); return true; }
  shift() { return this.items.shift(); }
  clear() { this.items.length = 0; }
  get length() { return this.items.length; }
}

// Counts likes and reports how many whole thresholds were crossed.
export class LikeCounter {
  constructor(threshold = 100) { this.threshold = threshold; this.total = 0; }
  add(n) {
    const add = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 10000) : 0;
    const before = Math.floor(this.total / this.threshold);
    this.total += add;
    return Math.floor(this.total / this.threshold) - before;
  }
}
