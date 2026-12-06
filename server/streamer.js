import { spawn } from 'node:child_process';

export const FPS = 30;
// Vertical 9:16 (TikTok, Instagram, YouTube Shorts) or horizontal 16:9 (Twitch, Kick, YouTube).
export const frameSize = (orientation) => (orientation === 'horizontal' ? { W: 1280, H: 720 } : { W: 720, H: 1280 });

// One encode, fanned out to every destination with FFmpeg's tee muxer. onfail=ignore keeps the
// other platforms live when one of them drops. Arguments are an array: no shell is ever involved.
export function buildFfmpegArgs({ encoder = 'libx264', bitrate = '2500k', output }) {
  if (!['libx264', 'h264_nvenc'].includes(encoder)) throw new Error(`unsupported encoder: ${encoder}`);
  if (!/^\d{3,5}k$/.test(bitrate)) throw new Error(`bad bitrate: ${bitrate}`);
  const kbps = parseInt(bitrate, 10);
  const video = encoder === 'h264_nvenc'
    ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'cbr']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-sc_threshold', '0'];

  let tail;
  if (output.kind === 'file') {
    tail = ['-t', String(output.seconds), '-movflags', '+faststart', '-y', output.path];
  } else if (output.kind === 'rtmp') {
    const targets = output.targets ?? [];
    if (!targets.length) throw new Error('no destinations');
    for (const t of targets) {
      if (!/^rtmps?:\/\//i.test(t) || /[|[\]\\\s]/.test(t)) throw new Error('invalid destination URL');
    }
    tail = ['-flags', '+global_header', '-f', 'tee', targets.map((t) => `[f=flv:onfail=ignore]${t}`).join('|')];
  } else {
    throw new Error(`unknown output kind: ${output.kind}`);
  }

  return [
    '-hide_banner', '-loglevel', 'warning', '-nostats', '-progress', 'pipe:1',
    '-use_wallclock_as_timestamps', '1', '-thread_queue_size', '64', '-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
    '-map', '0:v', '-map', '1:a',
    '-vf', `fps=${FPS},format=yuv420p`,
    ...video, '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', `${kbps * 2}k`, '-g', String(FPS * 2), '-keyint_min', String(FPS * 2),
    '-c:a', 'aac', '-b:a', '64k', '-shortest', ...tail,
  ];
}

// Runs one FFmpeg process fed with JPEG frames. Reports progress, per-destination failures and exit.
export function startEncoder({ args, log, onProgress = () => {}, onSlaveFail = () => {}, onExit = () => {} }) {
  let exited = false, backpressure = false, outBuf = '', errBuf = '', cur = {};
  const finish = (reason) => { if (!exited) { exited = true; onExit(reason); } };

  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  ff.on('error', (e) => {
    log(e.code === 'ENOENT' ? 'ffmpeg is not installed or not on PATH (the Docker image includes it)' : `ffmpeg error: ${e.message}`, 'error');
    finish('failed to start');
  });
  ff.on('exit', (code, signal) => finish(code === 0 ? 'finished' : `exited (${code ?? signal})`));
  ff.stdin.on('error', () => {});

  ff.stdout.on('data', (b) => {                       // -progress output: key=value lines, block ends with progress=...
    outBuf += b.toString();
    let i;
    while ((i = outBuf.indexOf('\n')) >= 0) {
      const line = outBuf.slice(0, i).trim(); outBuf = outBuf.slice(i + 1);
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const k = line.slice(0, eq), v = line.slice(eq + 1);
      cur[k] = v;
      if (k === 'progress') {
        onProgress({
          frame: Number(cur.frame) || 0, fps: Number(cur.fps) || 0, bitrate: cur.bitrate ?? '',
          speed: cur.speed ?? '', drop: Number(cur.drop_frames) || 0, dup: Number(cur.dup_frames) || 0,
          outTime: (cur.out_time ?? '').split('.')[0],
        });
        cur = {};
      }
    }
  });

  ff.stderr.on('data', (b) => {                       // logged through log(), which redacts keys and RTMP paths
    errBuf += b.toString();
    let i;
    while ((i = errBuf.search(/\r?\n/)) >= 0) {
      const line = errBuf.slice(0, i).trim(); errBuf = errBuf.slice(i + 1).replace(/^\n/, '');
      if (!line || /deprecated pixel format used/.test(line)) continue;      // harmless: JPEG frames are full-range
      const m = /Slave muxer #(\d+) failed/.exec(line);
      if (m) onSlaveFail(Number(m[1]));
      log(`ffmpeg: ${line}`, 'warn');
    }
  });

  return {
    get exited() { return exited; },
    write(buf) {
      if (exited || backpressure || !ff.stdin.writable) return false;
      if (!ff.stdin.write(buf)) { backpressure = true; ff.stdin.once('drain', () => { backpressure = false; }); }
      return true;
    },
    async stop() {
      if (exited) return;                             // already gone: nothing to wait for
      try { ff.stdin.end(); } catch {}
      await new Promise((r) => {
        const t = setTimeout(() => { ff.kill('SIGKILL'); r(); }, 8000);
        ff.once('exit', () => { clearTimeout(t); r(); });
      });
    },
  };
}

export function probeFfmpeg() {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn('ffmpeg', ['-hide_banner', '-version'], { windowsHide: true });
    p.on('error', () => resolve(null));
    p.stdout.on('data', (b) => { out += b; });
    p.on('exit', () => resolve(out.split('\n')[0].trim() || null));
  });
}
