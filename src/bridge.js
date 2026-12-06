// Connects the game page (running in the headless renderer) to the controller. Only active with ?bridge=1.
const params = new URLSearchParams(location.search);
if (params.get('bridge') === '1' && window.battle) {
  const k = params.get('k') ?? '';
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n | 0));
  let ws = null, delay = 500;
  const connect = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=game&k=${encodeURIComponent(k)}`);
    ws.onopen = () => { delay = 500; };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }       // treat every payload as untrusted
      if (m?.type === 'spawn' && (m.team === 0 || m.team === 1)) {
        window.battle.spawn(m.team, String(m.name ?? '').slice(0, 32), clamp(m.count, 1, 10), false, String(m.unit ?? 'soldier').slice(0, 16));
      } else if (m?.type === 'support') window.battle.support(3);
      else if (m?.type === 'reset') window.battle.reset();
      else if (m?.type === 'config') window.battle.config({ camera: m.camera === 'fixed' ? 'fixed' : 'cinematic' });
    };
    ws.onclose = () => { setTimeout(connect, delay); delay = Math.min(delay * 2, 10000); };
  };
  connect();
  setInterval(() => {                                                // game stats for the panel's debug screen
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'stats', ...window.battle.stats() }));
  }, 1000);
}
