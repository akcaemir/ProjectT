// How a soldier stands in one frame: which baked pose of its model, plus the built-in movement on top.
// Shared by the game (src/main.js) and the Studio preview, so the preview moves exactly like the stream.
export const ATK_CD = 0.6, SINK_SECS = 0.35;
export const IDLE = 0, WALK = 1, ATTACK = 2, DIE = 3, CHEER = 4, SULK = 5;
const TAU = Math.PI * 2;

const loopFrame = (clip, time, ph, speed) =>
  clip.start + (Math.floor((time * speed / clip.duration + ph / TAU) * clip.count) % clip.count);

// time: running clock (s). k: seconds since the last swing (ATTACK), since death (DIE) or since the round was won (CHEER).
// ph: per-soldier phase 0..2π.
// Fills o with: frame (pose index), y (lift), pitch (lean forward), roll, sy / sxz (squash), fwd (lunge), scale.
export function unitPose(model, action, time, k, ph, o) {
  const c = model.clips, speed = model.speed ?? 1;
  o.frame = model.rest; o.y = 0; o.pitch = 0; o.roll = 0; o.sy = 1; o.sxz = 1; o.fwd = 0; o.scale = 1;
  if (action === DIE) {
    if (c.death) o.frame = c.death.start + Math.min(c.death.count - 1, Math.floor((k / model.deathSecs) * c.death.count));
    else { const p = Math.min(1, k / model.deathSecs); o.pitch = -p * 1.45; o.y = Math.sin(p * Math.PI) * 0.25; }   // falls over backwards
    const s = Math.max(0, (k - model.deathSecs) / SINK_SECS);
    o.y -= s * 0.6; o.scale = Math.max(0, 1 - s);
  } else if (action === CHEER) {
    if (c.win) {                                                    // the model's own win animation, from its start,
      const t = Math.max(0, k * speed - (ph / TAU) * 0.3);          // a little staggered, then looped
      o.frame = c.win.start + (Math.floor((t / c.win.duration) * c.win.count) % c.win.count);
    } else {                                                        // winners jump for joy
      const hop = Math.abs(Math.sin(time * 7 + ph));
      o.y = hop * 0.45; o.sy = 1 + 0.12 * (hop - 0.4);
      if (c.idle || c.walk) o.frame = loopFrame(c.idle ?? c.walk, time, ph, speed);
    }
  } else if (action === ATTACK) {                                   // the clip is stretched over one swing
    const secs = model.atkSecs ?? ATK_CD;
    if (c.attack) o.frame = c.attack.start + Math.min(c.attack.count - 1, Math.floor(Math.min(0.999, k / secs) * c.attack.count));
    else if (model.style === 'shoot') {                             // draws the bow, then looses the arrow
      const l = k < 0.35 ? Math.sin((k / 0.35) * Math.PI) : 0; o.fwd = -l * 0.1; o.pitch = -l * 0.15;
    } else {                                                        // lunge (slower for slow, heavy hitters)
      const d = 0.3 * Math.max(1, secs / ATK_CD), l = k < d ? Math.sin((k / d) * Math.PI) : 0;
      o.fwd = l * 0.3; o.pitch = 0.15 + l * 0.5;
    }
  } else if (action === WALK) {
    if (c.walk) o.frame = loopFrame(c.walk, time, ph, speed);
    else {                                                          // hop, squash and waddle
      const w = time * 9 + ph, s = Math.abs(Math.sin(w));
      o.y = s * 0.22; o.sy = 1 + 0.16 * (s - 0.4); o.pitch = 0.12; o.roll = Math.sin(w) * 0.08;
    }
  } else {
    if (c.idle) o.frame = loopFrame(c.idle, time, ph, speed);
    else o.sy = 1 + 0.03 * Math.sin(time * 2.5 + ph);              // breathing
    if (action === SULK) o.pitch = 0.25;                            // the losing side hangs its head
  }
  return o;
}
