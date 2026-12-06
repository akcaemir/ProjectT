// Fake chat and likes for testing. Nothing external is contacted.
export function startMock({ onChat, onLike, onStatus = () => {} }) {
  const names = ['ali', 'zeynep', 'mehmet', 'ayse', 'can', 'deniz', 'ece', 'burak', 'selin', 'kaan'];
  let timer = null;
  (function tick() {
    const n = names[Math.floor(Math.random() * names.length)] + Math.floor(Math.random() * 90 + 10);
    const r = Math.random();
    const msgs = ['!red', '!blue', '!red archer', '!blue knight', '!archer', '!giant red', '!blue', '!red', 'hello', 'gg'];
    onChat(n, n, r < 0.85 ? msgs[Math.floor(Math.random() * msgs.length)] : 'hello');
    if (Math.random() < 0.3) onLike(25);
    timer = setTimeout(tick, 300 + Math.random() * 900);
  })();
  onStatus('connected', 'simulated');
  return { stop() { clearTimeout(timer); onStatus('off', ''); } };
}
