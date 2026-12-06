import WebSocket from 'ws';

// Parses one IRC line: "@tags :prefix COMMAND params :trailing".
export function parseIrc(line) {
  let rest = line;
  const tags = {};
  if (rest.startsWith('@')) {
    const i = rest.indexOf(' ');
    for (const kv of rest.slice(1, i).split(';')) {
      const j = kv.indexOf('=');
      tags[j < 0 ? kv : kv.slice(0, j)] = j < 0 ? '' : kv.slice(j + 1);
    }
    rest = rest.slice(i + 1);
  }
  let prefix = '';
  if (rest.startsWith(':')) {
    const i = rest.indexOf(' ');
    prefix = rest.slice(1, i);
    rest = rest.slice(i + 1);
  }
  let trailing = null;
  const t = rest.indexOf(' :');
  if (t >= 0) { trailing = rest.slice(t + 2); rest = rest.slice(0, t); }
  const [command = '', ...params] = rest.split(' ').filter(Boolean);
  return { tags, prefix, command, params, trailing };
}

// Read-only Twitch chat via anonymous IRC login (no account or token needed).
export function startTwitch({ channel, onChat, log, onStatus = () => {} }) {
  let ws = null, stopped = false, retryTimer = null, delay = 3000, lastMsg = 0;

  function scheduleRetry(reason) {
    if (stopped || retryTimer) return;
    onStatus('connecting', `${reason}; retry in ${Math.round(delay / 1000)}s`);
    log(`${reason}; reconnecting in ${Math.round(delay / 1000)}s`);
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
    delay = Math.min(delay * 2, 120000);
  }

  function connect() {
    if (stopped) return;
    onStatus('connecting', `#${channel}`);
    const s = ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    s.on('open', () => {
      lastMsg = Date.now();
      s.send('CAP REQ :twitch.tv/tags');
      s.send('PASS SCHMOOPIIE');
      s.send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
      s.send(`JOIN #${channel}`);
    });
    s.on('message', (buf) => {
      lastMsg = Date.now();
      for (const line of buf.toString().split('\r\n')) {
        if (!line) continue;
        const m = parseIrc(line);
        if (m.command === 'PING') s.send(`PONG :${m.trailing ?? 'tmi.twitch.tv'}`);
        else if (m.command === 'JOIN' || m.command === '366') { delay = 3000; onStatus('connected', `#${channel}`); log(`joined #${channel}`); }
        else if (m.command === 'PRIVMSG') {
          const nick = m.prefix.split('!')[0];
          onChat(m.tags['user-id'] || nick, m.tags['display-name'] || nick, m.trailing ?? '');
        } else if (m.command === 'RECONNECT') s.close();
        else if (m.command === 'NOTICE') log(`notice: ${m.trailing ?? ''}`);
      }
    });
    s.on('close', () => { if (s === ws) scheduleRetry('disconnected'); });
    s.on('error', (e) => log(`socket error: ${e.message}`));
  }

  const liveness = setInterval(() => {               // Twitch pings about every 5 min; silence for 7 min = dead socket
    if (ws?.readyState === WebSocket.OPEN && Date.now() - lastMsg > 7 * 60e3) ws.terminate();
  }, 60e3);

  connect();
  return {
    stop() {
      stopped = true; clearTimeout(retryTimer); clearInterval(liveness);
      onStatus('off', '');
      try { ws?.close(); } catch {}
    },
  };
}
