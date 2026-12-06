import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';

// TikTok LIVE chat + likes (unofficial connector, see ROADMAP safety rule 5), exponential backoff.
export function startTikTok({ username, onChat, onLike, log, onStatus = () => {} }) {
  let conn = null, stopped = false, retryTimer = null, delay = 5000;

  function scheduleRetry(reason) {
    if (stopped || retryTimer) return;
    const wait = delay + Math.floor(Math.random() * 1000);
    onStatus('connecting', `${reason}; retry in ${Math.round(wait / 1000)}s`);
    log(`${reason}; reconnecting in ${Math.round(wait / 1000)}s`);
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, wait);
    delay = Math.min(delay * 2, 120000);
  }

  async function connect() {
    if (stopped) return;
    conn?.removeAllListeners();
    conn?.disconnect().catch(() => {});
    onStatus('connecting', `@${username}`);
    const c = conn = new TikTokLiveConnection(username);
    c.on(WebcastEvent.CHAT, (d) => {
      const u = d.user ?? {};
      onChat(String(u.userId ?? u.uniqueId ?? ''), u.uniqueId ?? '', d.comment);
    });
    c.on(WebcastEvent.LIKE, (d) => onLike(Number(d.likeCount) || 0));
    c.on(ControlEvent.DISCONNECTED, () => { if (c === conn) scheduleRetry('disconnected'); });
    c.on(ControlEvent.ERROR, (e) => log(`connector error: ${e?.message ?? e}`));
    try {
      await c.connect();
      if (c !== conn || stopped) return;
      delay = 5000;
      onStatus('connected', `@${username}`);
      log(`connected to @${username}`);
    } catch (e) {
      if (c === conn) scheduleRetry(`connect failed (${String(e?.message ?? e).slice(0, 120)})`);
    }
  }

  connect();
  return {
    stop() {
      stopped = true; clearTimeout(retryTimer);
      onStatus('off', '');
      conn?.removeAllListeners();
      return conn?.disconnect().catch(() => {});
    },
  };
}
