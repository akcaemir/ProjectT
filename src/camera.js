// Cinematic camera for the stream. It picks shots from what happens in the battle and moves between them:
//   wide    the whole arena, drifting slowly
//   action  close on the main fight, from the side; often a hard cut in, like a sports broadcast
//   spawn   a giant or a big group drops in: cut close, then a slow push-in
//   danger  a castle that is about to fall
//   finale  the castle collapses, then a slow orbit around the winners
// "fixed" keeps the classic overview. Works for vertical (9:16) and horizontal (16:9) output.
const TAU = Math.PI * 2;
const wrap = (a) => a - TAU * Math.floor((a + Math.PI) / TAU);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function createDirector(camera, { horizontal = false, arenaX = 6, arenaZ = 10 } = {}) {
  // The overview. Vertical: from behind the blue castle, the arena runs up the screen.
  // Horizontal: from the side, so the arena runs across the screen with red on the left.
  const HOME = horizontal
    ? { x: 0, z: 0, yaw: -Math.PI / 2, pitch: 0.95, dist: 22.5, fov: 38, lookY: -0.6 }
    : { x: 0, z: 0, yaw: 0, pitch: Math.atan2(20, 15), dist: 25, fov: 50, lookY: 0 };
  const cur = { ...HOME }, goal = { ...HOME };
  const focus = { x: 0, z: 0 };
  let mode = 'cinematic', shot = 'wide', shotStart = 0, shotLen = 7, side = 1, rate = 1;
  let cue = null, cueReady = 0, quietSince = 0, orbitFrom = null;

  // Looking at something near one end: stand on the arena side of it, so the castle doesn't block the view.
  const facingEnd = (z) => (z > 0 ? Math.PI : 0);

  function begin(name, now, len) { shot = name; shotStart = now; shotLen = len; }
  function cut() { Object.assign(cur, goal); }

  function wide(now, w) {
    Object.assign(goal, {
      x: 0, z: clamp(w.army.n ? w.army.z * 0.15 : 0, -1.5, 1.5),
      yaw: HOME.yaw + Math.sin(now * 0.07) * 0.1, pitch: HOME.pitch + Math.sin(now * 0.05) * 0.03,
      dist: HOME.dist * (1.02 + Math.sin(now * 0.045) * 0.03), fov: HOME.fov, lookY: HOME.lookY,
    });
    rate = 0.9;
  }

  function action(now, dt) {
    const k = 1 - Math.exp(-1.6 * dt);
    const t = now - shotStart;
    Object.assign(goal, {
      x: clamp(focus.x, -arenaX + 2, arenaX - 2), z: clamp(focus.z, -arenaZ + 2, arenaZ - 2),
      yaw: HOME.yaw + side * 0.5 + Math.sin(t * 0.18) * 0.12, pitch: HOME.pitch - 0.32,
      dist: HOME.dist * (horizontal ? 0.5 : 0.56) - t * 0.08, fov: HOME.fov - 4, lookY: 0.6,
    });
    rate = 1.4;
    return k;
  }

  function schedule(now, dt, w) {
    if (w.fight.n >= 3) quietSince = now;
    const t = now - shotStart;
    if (shot === 'action' && now - quietSince > 2.5) begin('wide', now, 6 + Math.random() * 3);   // the fight ended
    else if (t > shotLen) {
      if (shot !== 'action' && w.fight.n >= 3) {
        begin('action', now, 7 + Math.random() * 5);
        side = Math.random() < 0.5 ? -1 : 1;
        focus.x = w.fight.x; focus.z = w.fight.z;
        action(now, dt);
        if (Math.random() < 0.6) cut();                     // hard cut into the fight
      } else begin('wide', now, 6 + Math.random() * 4);
    }
    if (shot === 'action') {
      const k = action(now, dt);
      if (w.fight.n) { focus.x += (w.fight.x - focus.x) * k; focus.z += (w.fight.z - focus.z) * k; }
    } else wide(now, w);
  }

  function cueShot() {
    if (cue.kind === 'spawn') {
      Object.assign(goal, {
        x: clamp(cue.x * 0.8, -arenaX + 2, arenaX - 2), z: cue.z, yaw: facingEnd(cue.z) + (cue.x > 0 ? -0.4 : 0.4),
        pitch: 0.72, dist: HOME.dist * 0.5, fov: HOME.fov - 4, lookY: 0.8,
      });
      rate = 1.1;
    } else {                                                // danger: a castle about to fall
      Object.assign(goal, {
        x: 0, z: cue.z * 0.72, yaw: facingEnd(cue.z) + side * 0.55,
        pitch: 0.62, dist: HOME.dist * 0.5, fov: HOME.fov - 4, lookY: 0.8,
      });
      rate = 1.5;
    }
  }

  function finale(since, w) {
    shot = 'finale';
    if (since < 1.8) {                                      // the castle collapses
      Object.assign(goal, {
        x: 0, z: w.loserZ * 0.68, yaw: facingEnd(w.loserZ) + 0.5,
        pitch: 0.5, dist: HOME.dist * 0.52, fov: HOME.fov - 6, lookY: 1,
      });
      rate = 2.2;
      orbitFrom = null;
    } else {                                                // a slow orbit around the winners
      orbitFrom ??= cur.yaw;
      Object.assign(goal, {
        x: clamp(w.army.x * 0.5, -3, 3), z: clamp(w.army.z, -arenaZ + 3, arenaZ - 3), yaw: orbitFrom + (since - 1.8) * 0.3,
        pitch: 0.55, dist: HOME.dist * 0.55, fov: HOME.fov - 4, lookY: 0.7,
      });
      rate = 1.6;
    }
  }

  function apply(now, shake) {
    let yaw = cur.yaw, pitch = cur.pitch;
    if (mode === 'cinematic') {                             // a little hand-held life
      yaw += Math.sin(now * 0.9) * 0.006 + Math.sin(now * 1.7) * 0.003;
      pitch += Math.sin(now * 1.1) * 0.004;
    }
    const cp = Math.cos(pitch);
    camera.position.set(cur.x + Math.sin(yaw) * cp * cur.dist, Math.sin(pitch) * cur.dist, cur.z + Math.cos(yaw) * cp * cur.dist);
    if (shake > 0) {
      camera.position.x += (Math.random() - 0.5) * shake * 0.6;
      camera.position.y += (Math.random() - 0.5) * shake * 0.4;
    }
    if (Math.abs(camera.fov - cur.fov) > 0.01) { camera.fov = cur.fov; camera.updateProjectionMatrix(); }
    camera.lookAt(cur.x, cur.lookY, cur.z);
  }

  apply(0, 0);
  return {
    get mode() { return mode; },
    get shot() { return mode === 'fixed' ? 'fixed' : cue ? cue.kind : shot; },
    setMode(m) {
      mode = m === 'fixed' ? 'fixed' : 'cinematic';
      cue = null;
      if (mode === 'fixed') { Object.assign(goal, HOME); cut(); }
    },
    // Something worth a close look happened at (x, z): kind 'spawn' or 'danger'.
    cue(kind, x, z, now) {
      if (mode !== 'cinematic' || now < cueReady || (cue && now < cue.until)) return;
      cue = { kind, x, z, until: now + (kind === 'danger' ? 3.5 : 2.6) };
      cueReady = now + (kind === 'danger' ? 14 : 12);
      side = Math.random() < 0.5 ? -1 : 1;
      cueShot();
      if (kind === 'spawn') { cut(); cur.dist *= 1.2; }   // cut close, then push in while it lands
    },
    // w: { time, state, endedAt, loserZ, fight: {x, z, n}, army: {x, z, n}, shake }
    update(dt, w) {
      const now = w.time;
      if (mode === 'fixed') { Object.assign(goal, HOME); rate = 6; }
      else if (w.state === 'ended') { cue = null; finale(now - w.endedAt, w); }
      else if (cue && now < cue.until) cueShot();
      else {
        if (cue) { cue = null; begin('wide', now, 4 + Math.random() * 3); }
        schedule(now, dt, w);
      }
      const k = 1 - Math.exp(-rate * dt);
      cur.x += (goal.x - cur.x) * k; cur.z += (goal.z - cur.z) * k;
      cur.yaw += wrap(goal.yaw - cur.yaw) * k;
      cur.pitch += (goal.pitch - cur.pitch) * k;
      cur.dist += (goal.dist - cur.dist) * k;
      cur.fov += (goal.fov - cur.fov) * k;
      cur.lookY += (goal.lookY - cur.lookY) * k;
      apply(now, w.shake);
    },
  };
}
