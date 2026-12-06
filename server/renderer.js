import puppeteer from 'puppeteer';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What draws the game, from Chromium's WebGL renderer string. In Docker with the GPU passed in:
// "ANGLE (Microsoft Corporation, D3D12 (NVIDIA GeForce GTX 1650), OpenGL ES 3.1)". Without: "... llvmpipe ...".
export function describeGl(s) {
  const str = String(s ?? '');
  if (!str || str === 'unknown') return { gpu: false, name: 'unknown' };
  if (/llvmpipe|swiftshader|softpipe|software/i.test(str)) return { gpu: false, name: 'CPU (software)' };
  const m = /D3D12 \(([^)]+)\)/.exec(str) ?? /^ANGLE \([^,]+, ([^,]+?)(?: \(0x[0-9a-f]+\))?(?: Direct3D[^,]*)?,/i.exec(str);
  return { gpu: true, name: (m?.[1] ?? str).slice(0, 60) };
}

// Always-on headless Chromium that renders the game page and emits JPEG frames.
// The same frames feed the admin preview and the encoder, so the preview is exactly what goes out.
// If frames stop for 15 s or the browser dies, it relaunches itself with backoff.
// url() and size() are read at every (re)launch, so a format change only needs restart().
export function createRenderer({ url, size, chromePath, noSandbox, log, onFrame, onStatus = () => {} }) {
  let browser = null, gen = 0, stopped = false, status = 'stopped', lastFrame = 0;
  let frames = 0, fps = 0, restarts = 0, delay = 2000, retryTimer = null, graphics = describeGl('');

  const set = (s) => { status = s; onStatus(s); };

  async function closeBrowser(b) {
    if (!b) return;
    await Promise.race([b.close().catch(() => {}), sleep(5000)]);
    try { b.process()?.kill('SIGKILL'); } catch {}
  }

  async function launch() {
    const my = ++gen;
    set('starting');
    let b = null;
    const { W, H } = size();
    try {
      const args = ['--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage',
        '--mute-audio', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
        `--window-size=${W},${H}`];
      if (noSandbox) args.push('--no-sandbox');          // Docker: the container is the sandbox (see Dockerfile)
      for (const a of String(process.env.CHROME_EXTRA_ARGS ?? '').split(/\s+/)) {   // tuning knob, flags only
        if (/^--[a-z0-9-]+(=[\w.,:-]*)?$/i.test(a)) args.push(a);
      }
      b = await puppeteer.launch({
        headless: true, args, executablePath: chromePath || undefined, protocolTimeout: 30000,
        defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
      });
      if (my !== gen) { await closeBrowser(b); return; }
      browser = b;
      b.on('disconnected', () => { if (my === gen) fail('browser disconnected'); });
      const page = await b.newPage();
      page.on('pageerror', (e) => log(`game page error: ${e.message}`, 'warn'));
      page.on('console', (m) => { if (m.type() === 'error') log(`game console: ${m.text()}`, 'warn'); });
      await page.goto(url(), { waitUntil: 'load', timeout: 30000 });
      const cdp = await page.createCDPSession();
      cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
        if (my !== gen) return;
        lastFrame = Date.now(); frames++;
        onFrame(Buffer.from(data, 'base64'));
        cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
      if (my !== gen) return;
      lastFrame = Date.now(); delay = 2000;
      const gl = await page.evaluate(() => {
        const c = document.createElement('canvas').getContext('webgl');
        const ext = c?.getExtension('WEBGL_debug_renderer_info');
        return ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
      }).catch(() => 'unknown');
      graphics = describeGl(gl);
      log(`renderer running on ${graphics.gpu ? 'the GPU' : 'the CPU'} (WebGL: ${String(gl).slice(0, 160)})`);
      set('running');
    } catch (e) {
      if (my === gen) fail(`renderer failed to start: ${e.message.split('\n')[0]}`);
      else await closeBrowser(b);
    }
  }

  function fail(reason) {
    if (stopped) return;
    gen++;                                               // ignore anything the old browser still emits
    log(`${reason}; restarting renderer in ${Math.round(delay / 1000)}s`, 'error');
    restarts++;
    set('restarting');
    const old = browser; browser = null;
    closeBrowser(old);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(launch, delay);
    delay = Math.min(delay * 2, 60000);
  }

  const fpsTimer = setInterval(() => { fps = frames; frames = 0; }, 1000);
  const watchdog = setInterval(() => {
    if (status === 'running' && Date.now() - lastFrame > 15000) fail('no frames for 15s');
  }, 5000);

  return {
    start: launch,
    get info() { return { status, fps, restarts, graphics }; },
    restart() {                                          // on request (new assets): not counted as a failure
      if (stopped) return;
      gen++;
      clearTimeout(retryTimer);
      set('restarting');
      const old = browser; browser = null;
      delay = 2000;
      closeBrowser(old).then(() => { if (!stopped) launch(); });
    },
    async stop() {
      stopped = true; gen++;
      clearInterval(fpsTimer); clearInterval(watchdog); clearTimeout(retryTimer);
      set('stopped');
      await closeBrowser(browser);
      browser = null;
    },
  };
}
