import crypto from 'node:crypto';

const sha256 = (s) => crypto.createHash('sha256').update(String(s ?? '')).digest();

// Password login -> signed, stateless session cookie (survives restarts).
// Changing ADMIN_PASSWORD invalidates every existing session, because the signing key depends on it.
export function createAuth({ password, secret, maxAgeMs = 30 * 86400e3, now = () => Date.now() }) {
  const pwHash = sha256(password);
  const key = crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(pwHash).digest();
  const sign = (payload) => crypto.createHmac('sha256', key).update(payload).digest('base64url');
  const failures = [];                        // timestamps of failed logins (global: tailnet traffic can all look local)

  return {
    maxAgeSec: Math.floor(maxAgeMs / 1000),
    checkPassword: (input) => crypto.timingSafeEqual(sha256(input), pwHash),
    issue() {
      const payload = `v1.${now() + maxAgeMs}.${crypto.randomBytes(9).toString('base64url')}`;
      return `${payload}.${sign(payload)}`;
    },
    verify(token) {
      const parts = String(token ?? '').split('.');
      if (parts.length !== 4 || parts[0] !== 'v1') return false;
      const payload = parts.slice(0, 3).join('.');
      const a = Buffer.from(parts[3]), b = Buffer.from(sign(payload));
      return a.length === b.length && crypto.timingSafeEqual(a, b) && Number(parts[1]) > now();
    },
    allowAttempt() {
      const t = now();
      while (failures.length && t - failures[0] > 10 * 60e3) failures.shift();
      return failures.length < 10;
    },
    recordFailure() { failures.push(now()); },
  };
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
