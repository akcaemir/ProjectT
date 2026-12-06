// Debug panel extras for the /game sandbox: camera mode and vertical / horizontal format.
const cam = document.getElementById('cam');
const format = document.getElementById('format');
if (cam && window.battle) {
  const show = () => { cam.textContent = `Camera: ${window.battle.cameraMode}`; };
  cam.addEventListener('click', () => { window.battle.config({ camera: window.battle.cameraMode === 'fixed' ? 'cinematic' : 'fixed' }); show(); });
  show();
}
if (format) {
  const url = new URL(location.href);
  const horizontal = url.searchParams.get('o') === 'h';
  format.textContent = horizontal ? 'Switch to vertical (9:16)' : 'Switch to horizontal (16:9)';
  if (horizontal) url.searchParams.delete('o'); else url.searchParams.set('o', 'h');
  format.href = url.pathname + url.search;
}
