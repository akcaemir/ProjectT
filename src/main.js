import * as THREE from 'three';
import { loadTheme, shadowGeometry, shadowMaterial } from './theme.js';
import { createParticles } from './effects.js';
import { createDirector } from './camera.js';
import { UNIT_TYPES, TYPE_KEYS } from './units.js';
import { unitPose, SINK_SECS, IDLE, WALK, ATTACK, DIE, CHEER, SULK } from './pose.js';

// ---------------- config ----------------
// Capture mode = the headless renderer that feeds the stream: no antialiasing, at most 30 fps (the stream's rate).
// ?o=h = horizontal 16:9 output (Twitch, Kick, YouTube); vertical 9:16 otherwise (TikTok, Instagram, Shorts).
const params = new URLSearchParams(location.search);
const CAPTURE = document.documentElement.classList.contains('capture');
const HORIZONTAL = params.get('o') === 'h';
const W = HORIZONTAL ? 1280 : 720, H = HORIZONTAL ? 720 : 1280;
const MAX = 50;                 // units per side
const N = MAX * 2;
const ARENA_X = 6, BASE_Z = 10, SPAWN_Z = 8.5;
const AGGRO = 4, BASE_RANGE = 1.8, SEP_K = 6;
const BASE_HP = 300, RESET_SECS = 5, NAME_LIMIT = 10;
const DROP_SECS = 0.35;                          // spawn drop-in from the sky
const TEAM = [                                   // colors come from the theme (assets/theme.json)
  { name: 'RED', css: '#e53935', light: '#ffb3b0', color: new THREE.Color(0xe53935), dirZ: 1 },   // marches toward +z
  { name: 'BLUE', css: '#1e88e5', light: '#b3d9ff', color: new THREE.Color(0x1e88e5), dirZ: -1 },
];
const TYPES = TYPE_KEYS.map((k) => UNIT_TYPES[k]);
const RAD = TYPES.map((t) => 0.3 * t.size);                       // body radius: spacing and reach
const AGGRO2 = TYPES.map((t) => Math.max(AGGRO, t.range + 1.5) ** 2);
const GIANT = TYPE_KEYS.indexOf('giant');

// ---------------- pooled state (allocated once) ----------------
const active = new Uint8Array(N), mov = new Uint8Array(N), atk = new Uint8Array(N), kind = new Uint8Array(N);
const hp = new Float32Array(N), px = new Float32Array(N), pz = new Float32Array(N);
const cd = new Float32Array(N), ph = new Float32Array(N), ox = new Float32Array(N), oz = new Float32Array(N);
const seq = new Uint32Array(N);
const owner = new Array(N).fill('');
const alive = [0, 0], wins = [0, 0], baseHp = [BASE_HP, BASE_HP];
let seqCounter = 0, time = 0, state = 'play', endTimer = 0, winner = -1, lastManual = -10, autoTimer = 0;

// animation-only state: never affects who wins
const born = new Float32Array(N), swingT = new Float32Array(N).fill(-9), hitT = new Float32Array(N).fill(-9);
const dieT = new Float32Array(N), face = new Float32Array(N), yaw = new Float32Array(N), landed = new Uint8Array(N);
const baseHitT = [-9, -9], ghostHp = [BASE_HP, BASE_HP], smokeAcc = [0, 0];
let endedAt = -9, shake = 0, confettiAcc = 0, slowmo = 0;

// ---------------- three.js scene ----------------
const glCanvas = document.getElementById('gl');
const uiCanvas = document.getElementById('ui');
uiCanvas.width = W; uiCanvas.height = H;
const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: !CAPTURE });
renderer.setPixelRatio(1);
renderer.setSize(W, H, false);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14181f);
const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 120);
const director = createDirector(camera, { horizontal: HORIZONTAL, arenaX: ARENA_X, arenaZ: BASE_Z });
if (params.get('cam') === 'fixed') director.setMode('fixed');
scene.add(new THREE.AmbientLight(0xffffff, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(5, 12, 6);
scene.add(sun);

let fx = { particles: true, shadows: true, shake: true }, themeInfo = { summary: 'loading', errors: 0 };
let particles = null, arrowMesh = null;
const visuals = [null, null], bases = [null, null], shadows = [null, null];
const dummy = new THREE.Object3D();
dummy.rotation.order = 'YXZ';                    // turn first, then lean / roll in the unit's own frame
const proj = new THREE.Vector3();

function instanced(geo, mat, cap) {
  const m = new THREE.InstancedMesh(geo, mat, cap);
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.frustumCulled = false;
  m.count = 0;
  m.visible = false;
  scene.add(m);
  return m;
}
const colored = (m, cap) => {
  m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
  m.instanceColor.setUsage(THREE.DynamicDrawUsage);
  return m;
};

// One batched mesh per pose and material: units sharing a pose are drawn with one call.
function buildUnitVisual(model) {
  const slots = model.frames.map((parts) => ({ n: 0, meshes: parts.map((geo, b) => colored(instanced(geo, model.materials[b], MAX), MAX)) }));
  const size = model.size ?? 1;
  return { model, slots, size, labelY: model.height * size + 0.45 };
}

function buildShadow(color) {
  return Object.assign(instanced(shadowGeometry(color), shadowMaterial(), MAX), { n: 0 });
}

function buildScene(theme) {
  fx = theme.cfg.effects;
  scene.background = theme.background;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 26), theme.groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);
  theme.teams.forEach((tt, t) => {
    Object.assign(TEAM[t], { css: tt.css, color: tt.color, light: `#${tt.color.clone().lerp(new THREE.Color(1, 1, 1), 0.6).getHexString()}` });
    bases[t] = tt.base;
    tt.base.object.position.set(0, 0, -TEAM[t].dirZ * BASE_Z);      // red base at the far end, blue at the near end
    tt.base.object.rotation.y = t === 0 ? 0 : Math.PI;                // both face the arena
    scene.add(tt.base.object);
    visuals[t] = TYPE_KEYS.map((k) => buildUnitVisual(tt.units[k]));
    if (fx.shadows) shadows[t] = buildShadow(tt.color);
  });
  arrowMesh = colored(instanced(new THREE.BoxGeometry(0.035, 0.035, 0.55), new THREE.MeshBasicMaterial(), ARROWS), ARROWS);
  if (fx.particles) particles = createParticles(scene, 400);
  themeInfo = { summary: theme.summary, errors: theme.errors.length };
}

// ---------------- helpers ----------------
function sanitize(s) {
  return String(s ?? '').replace(/[^\p{L}\p{N}_.\- ]/gu, '').trim().slice(0, 16);
}

const emit = (x, y, z, o) => { if (particles) particles.emit(x, y, z, o); };
const startYaw = (t) => (TEAM[t].dirZ > 0 ? 0 : Math.PI);
const teamOf = (i) => (i < MAX ? 0 : 1);

const pending = [];                 // chat spawns that arrive during the end-of-round banner
function spawn(team, name = '', count = 1, auto = false, unit = 'soldier') {
  if (state !== 'play') {
    if (!auto && pending.length < 40) pending.push([team, name, count, unit]);
    return 0;
  }
  const who = sanitize(name), k = Math.max(0, TYPE_KEYS.indexOf(unit)), T = TYPES[k];
  let made = 0, sx = 0, sz = 0;
  for (let c = 0; c < count; c++) {
    let slot = -1;
    for (let i = team * MAX; i < (team + 1) * MAX; i++) if (!active[i] && dieT[i] <= 0) { slot = i; break; }
    if (slot < 0) break;                               // pool full: drop extra spawns
    active[slot] = 1; kind[slot] = k; hp[slot] = T.hp;
    px[slot] = (Math.random() * 2 - 1) * (ARENA_X - 1);
    pz[slot] = -TEAM[team].dirZ * SPAWN_Z + (Math.random() - 0.5) * 1.5;
    cd[slot] = Math.random() * T.cd; ph[slot] = Math.random() * 6.28;
    owner[slot] = who; seq[slot] = ++seqCounter;
    born[slot] = time; landed[slot] = 0; swingT[slot] = -9; hitT[slot] = -9;
    face[slot] = yaw[slot] = startYaw(team);
    alive[team]++; made++; sx += px[slot]; sz += pz[slot];
  }
  if (!auto) lastManual = time;
  if (made && !auto && (k === GIANT || made >= 5)) director.cue('spawn', sx / made, sz / made, time);
  return made;
}

function kill(i) {
  const t = teamOf(i), s = TYPES[kind[i]].size;
  active[i] = 0; owner[i] = '';
  alive[t]--;
  dieT[i] = (visuals[t]?.[kind[i]].model.deathSecs ?? 0.6) + SINK_SECS;   // plays the death, then frees the slot
  hitT[i] = time;
  emit(px[i], 0.5 * s, pz[i], { count: Math.round(8 * s), color: [TEAM[t].color, 0xffffff], speed: 3 * s, up: 4, life: 0.7, size: 0.13 * s });
  if (kind[i] === GIANT) shake = Math.max(shake, 0.35);
}

function hitBase(t, dmg, x) {
  baseHp[t] -= dmg; baseHitT[t] = time;
  if (Math.random() < 0.35) emit(x, 0.7, -TEAM[t].dirZ * (BASE_Z - 0.6), { color: [0xffb74d, 0xffe082, 0xffffff], speed: 3, up: 3, life: 0.3, size: 0.08 });
  if (baseHp[t] > 0 && baseHp[t] < BASE_HP * 0.3) director.cue('danger', 0, -TEAM[t].dirZ * BASE_Z, time);
}

function resetRound(winTeam) {
  if (winTeam >= 0) wins[winTeam]++;
  for (let i = 0; i < N; i++) {
    if (active[i]) emit(px[i], 0.4, pz[i], { count: 2, color: 0xcfd6df, speed: 1.2, up: 1.5, gravity: -1, drag: 2, life: 0.5, size: 0.2, grow: 1 });
    active[i] = 0; owner[i] = ''; dieT[i] = 0; mov[i] = 0; atk[i] = 0;
  }
  arrowOn.fill(0);
  alive[0] = alive[1] = 0;
  baseHp[0] = baseHp[1] = BASE_HP;
  ghostHp[0] = ghostHp[1] = BASE_HP;
  state = 'play'; winner = -1; autoTimer = 0;
  for (const [t, n, c, u] of pending.splice(0)) spawn(t, n, c, false, u);
}

// ---------------- arrows (archers) ----------------
// Damage lands when the arrow arrives; an arrow at a unit that died on the way does nothing.
const ARROWS = 80;
const arrowOn = new Uint8Array(ARROWS), aTarget = new Int16Array(ARROWS), aSeq = new Uint32Array(ARROWS);
const aBase = new Int8Array(ARROWS), aDmg = new Float32Array(ARROWS);
const A = (n) => new Float32Array(n);
const ax0 = A(ARROWS), ay0 = A(ARROWS), az0 = A(ARROWS), ax1 = A(ARROWS), ay1 = A(ARROWS), az1 = A(ARROWS);
const aT = A(ARROWS), aDur = A(ARROWS), aArc = A(ARROWS), aTeam = new Uint8Array(ARROWS);

function shoot(i, j, baseTeam = -1) {
  const T = TYPES[kind[i]];
  let a = -1;
  for (let k = 0; k < ARROWS; k++) if (!arrowOn[k]) { a = k; break; }
  if (a < 0) {                                           // too many in the air: hit right away
    if (j >= 0) damage(j, T.dmg); else hitBase(baseTeam, T.base, px[i]);
    return;
  }
  ax0[a] = px[i]; ay0[a] = 0.75 * T.size; az0[a] = pz[i];
  if (j >= 0) { ax1[a] = px[j]; ay1[a] = 0.5 * TYPES[kind[j]].size; az1[a] = pz[j]; }
  else { ax1[a] = px[i] * 0.7; ay1[a] = 0.9; az1[a] = -TEAM[baseTeam].dirZ * (BASE_Z - 0.5); }
  const d = Math.hypot(ax1[a] - ax0[a], az1[a] - az0[a]);
  aT[a] = 0; aDur[a] = Math.min(0.5, Math.max(0.12, d / 13)); aArc[a] = d * 0.12;
  aTarget[a] = j; aSeq[a] = j >= 0 ? seq[j] : 0; aBase[a] = baseTeam; aDmg[a] = j >= 0 ? T.dmg : T.base;
  aTeam[a] = teamOf(i); arrowOn[a] = 1;
}

function damage(j, dmg) {
  hp[j] -= dmg; hitT[j] = time;
  if (hp[j] <= 0) kill(j);
}

function stepArrows(dt) {
  for (let a = 0; a < ARROWS; a++) {
    if (!arrowOn[a]) continue;
    aT[a] += dt;
    if (aT[a] < aDur[a]) continue;
    arrowOn[a] = 0;
    if (state !== 'play') continue;
    const j = aTarget[a];
    if (j >= 0) {
      if (active[j] && seq[j] === aSeq[a]) {
        emit(ax1[a], ay1[a], az1[a], { count: 2, color: [0xffffff, 0xffe08a], speed: 2, up: 2, life: 0.2, size: 0.06 });
        damage(j, aDmg[a]);
      }
    } else hitBase(aBase[a], aDmg[a], ax1[a]);
  }
}

// ---------------- simulation ----------------
function step(dt) {
  time += dt;
  stepArrows(dt);
  if (state === 'ended') {
    endTimer -= dt;
    if (endTimer <= 0) resetRound(winner);
    return;
  }

  // baseline trickle so the arena never sits empty
  autoTimer += dt;
  if (time - lastManual > 3 && autoTimer > 1.2) {
    autoTimer = 0;
    spawn(alive[0] <= alive[1] ? 0 : 1, '', 1, true);
  }

  // soft separation (O(n^2) per team, ~2500 pair checks); big units keep more room
  ox.fill(0); oz.fill(0);
  for (let t = 0; t < 2; t++) {
    const a = t * MAX, b = a + MAX;
    for (let i = a; i < b; i++) {
      if (!active[i]) continue;
      for (let j = i + 1; j < b; j++) {
        if (!active[j]) continue;
        const dx = px[j] - px[i], dz = pz[j] - pz[i], d2 = dx * dx + dz * dz, r = RAD[kind[i]] + RAD[kind[j]], s2 = r * r;
        if (d2 < s2 && d2 > 1e-6) {
          const k = SEP_K * (1 - d2 / s2);
          ox[i] -= dx * k; oz[i] -= dz * k; ox[j] += dx * k; oz[j] += dz * k;
        }
      }
    }
  }

  // targeting, attacking, moving (squared distances for acquisition)
  for (let i = 0; i < N; i++) {
    if (!active[i]) continue;
    const t = teamOf(i), tm = TEAM[t], T = TYPES[kind[i]], e0 = (1 - t) * MAX, e1 = e0 + MAX;
    let best = -1, bd = AGGRO2[kind[i]];
    for (let j = e0; j < e1; j++) {
      if (!active[j]) continue;
      const dx = px[j] - px[i], dz = pz[j] - pz[i], d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = j; }
    }
    cd[i] -= dt; atk[i] = 0;
    let mx = 0, mz = 0;
    const baseReach = BASE_RANGE + (T.ranged ? T.range - 1.1 : 0) + RAD[kind[i]] - 0.3;
    if (best >= 0) {
      face[i] = Math.atan2(px[best] - px[i], pz[best] - pz[i]);
      const reach = T.range + RAD[kind[best]] - 0.3;
      if (bd <= reach * reach) {
        atk[i] = 1;
        if (cd[i] <= 0) {
          cd[i] = T.cd; swingT[i] = time;
          if (T.ranged) shoot(i, best);
          else {
            if (Math.random() < 0.4) emit((px[i] + px[best]) / 2, 0.55, (pz[i] + pz[best]) / 2, { color: [0xffffff, 0xffe08a], speed: 2.5, up: 2.5, life: 0.25, size: 0.07 * T.size });
            if (kind[i] === GIANT) { emit(px[best], 0.1, pz[best], { count: 5, color: 0x9aa3b0, speed: 2.5, up: 1, gravity: 2, drag: 3, life: 0.4, size: 0.16 }); shake = Math.max(shake, 0.12); }
            damage(best, T.dmg);
          }
        }
      } else {
        const d = Math.sqrt(bd);                         // only for units that are moving
        mx = (px[best] - px[i]) / d; mz = (pz[best] - pz[i]) / d;
      }
    } else if (Math.abs(tm.dirZ * BASE_Z - pz[i]) < baseReach) {
      atk[i] = 1;
      face[i] = startYaw(t);
      if (cd[i] <= 0) {
        cd[i] = T.cd; swingT[i] = time;
        if (T.ranged) shoot(i, -1, 1 - t); else hitBase(1 - t, T.base, px[i]);
      }
    } else {
      mz = tm.dirZ;
    }
    mov[i] = (mx !== 0 || mz !== 0) ? 1 : 0;
    if (mov[i]) face[i] = Math.atan2(mx, mz);
    px[i] += mx * T.speed * dt; pz[i] += mz * T.speed * dt;
  }

  for (let i = 0; i < N; i++) {
    if (!active[i]) continue;
    px[i] = Math.max(-ARENA_X, Math.min(ARENA_X, px[i] + ox[i] * dt));
    pz[i] = Math.max(-BASE_Z, Math.min(BASE_Z, pz[i] + oz[i] * dt));
  }

  for (let t = 0; t < 2; t++) {
    if (baseHp[t] <= 0 && state === 'play') {
      baseHp[t] = 0; state = 'ended'; winner = 1 - t; endTimer = RESET_SECS; endedAt = time;
      mov.fill(0); atk.fill(0);
      emit(0, 1, -TEAM[t].dirZ * BASE_Z, { count: 70, color: [TEAM[t].color, 0x555555, 0xffa726], speed: 7, up: 8, life: 1.4, size: 0.22, jitter: 4 });
      shake = 1;
      if (director.mode === 'cinematic') slowmo = 1.3;  // the collapse in slow motion (real seconds)
    }
  }
}

// ---------------- animation ----------------
const TAU = Math.PI * 2;
const wrap = (a) => a - TAU * Math.floor((a + Math.PI) / TAU);
const easeOutBack = (p) => 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2;
const world = { time: 0, state: 'play', endedAt: 0, loserZ: 0, fight: { x: 0, z: 0, n: 0 }, army: { x: 0, z: 0, n: 0 }, shake: 0 };

function animate(dt, realDt) {
  const turn = 1 - Math.exp(-10 * dt);
  let fx0 = 0, fz0 = 0, fn = 0, ax = 0, az = 0, an = 0;
  for (let i = 0; i < N; i++) {
    if (dieT[i] > 0) dieT[i] = Math.max(0, dieT[i] - dt);
    if (!active[i]) continue;
    const t = teamOf(i), won = state === 'ended' && t === winner;
    const target = won ? Math.atan2(camera.position.x - px[i], camera.position.z - pz[i]) : face[i];   // winners turn to the camera
    yaw[i] += wrap(target - yaw[i]) * turn;
    if (atk[i]) { fx0 += px[i]; fz0 += pz[i]; fn++; }
    if (state !== 'ended' || won) { ax += px[i]; az += pz[i]; an++; }
  }

  for (let t = 0; t < 2; t++) {
    const b = bases[t];
    if (!b) continue;
    const f = Math.max(0, 1 - (time - baseHitT[t]) / 0.2);
    let y = 0, tilt = 0;
    if (state === 'ended' && t !== winner) { const p = Math.min(1, (time - endedAt) / 1.2); y = -p * 1.4; tilt = p * 0.12; }
    b.object.position.set((Math.random() - 0.5) * f * 0.12, y, -TEAM[t].dirZ * BASE_Z);
    b.object.rotation.z = tilt;
    b.object.scale.set(1 + f * 0.03, 1 - f * 0.05, 1 + f * 0.03);
    b.flags.forEach((fl, k) => { fl.rotation.y = Math.sin(time * 3 + k * 1.7) * 0.35; fl.scale.x = 1 + Math.sin(time * 6 + k) * 0.06; });
    b.mixer?.update(dt);
    if (time - baseHitT[t] > 0.4) ghostHp[t] = Math.max(baseHp[t], ghostHp[t] - dt * 80);
    if (state === 'play' && baseHp[t] < BASE_HP * 0.35) {                // a badly damaged base smokes
      smokeAcc[t] += dt * 5;
      for (; smokeAcc[t] >= 1; smokeAcc[t]--) {
        emit((Math.random() - 0.5) * 4, 1.3, -TEAM[t].dirZ * BASE_Z, { color: [0x444444, 0x666666, 0x555555], speed: 0.3, up: 1.2, gravity: -0.6, drag: 1.2, life: 1.6, size: 0.22, grow: 1.2 });
      }
    }
  }

  if (state === 'ended' && time - endedAt < 2.5) {                       // confetti for the winner
    confettiAcc += dt * 90;
    for (; confettiAcc >= 1; confettiAcc--) {
      emit((Math.random() - 0.5) * 12, 9, (Math.random() - 0.5) * 16, { color: [TEAM[winner].color, 0xffffff, 0xffd54f], speed: 0.6, up: 0.5, gravity: 2.5, drag: 1.5, life: 3, size: 0.16, flat: true });
    }
  }
  particles?.update(dt);

  shake = Math.max(0, shake - realDt * 1.6);
  world.time = time; world.state = state; world.endedAt = endedAt;
  world.loserZ = winner >= 0 ? -TEAM[1 - winner].dirZ * BASE_Z : 0;
  world.fight.n = fn; world.fight.x = fn ? fx0 / fn : 0; world.fight.z = fn ? fz0 / fn : 0;
  world.army.n = an; world.army.x = an ? ax / an : 0; world.army.z = an ? az / an : 0;
  world.shake = fx.shake ? shake : 0;
  director.update(realDt, world);
}

// ---------------- rendering ----------------
const pose = {};
function renderUnits() {
  for (let t = 0; t < 2; t++) {
    for (const v of visuals[t]) for (const s of v.slots) s.n = 0;
    if (shadows[t]) shadows[t].n = 0;
  }
  for (let i = 0; i < N; i++) {
    const dying = dieT[i] > 0;
    if (!active[i] && !dying) continue;
    const t = teamOf(i), v = visuals[t][kind[i]], model = v.model, S = v.size;
    let action = IDLE, k = 0;
    if (dying) { action = DIE; k = model.deathSecs + SINK_SECS - dieT[i]; }
    else if (state === 'ended') { action = t === winner ? CHEER : SULK; k = time - endedAt; }
    else if (atk[i]) { action = ATTACK; k = time - swingT[i]; }
    else if (mov[i]) action = WALK;
    const P = unitPose(model, action, time, k, ph[i], pose);
    let y = P.y * S, sy = P.sy, sxz = P.sxz, fwd = P.fwd * S;
    const { pitch, roll, scale, frame } = P;

    if (!dying) {                                                         // drops in from the sky
      const age = time - born[i];
      if (age < DROP_SECS) { const p = age / DROP_SECS; y += (1 - p * p) * 3 * S; sy *= 1.15; sxz *= 0.9; }
      else if (age < DROP_SECS + 0.15) { const q = 1 - (age - DROP_SECS) / 0.15; sy *= 1 - 0.3 * q; sxz *= 1 + 0.15 * q; }
      if (age >= DROP_SECS && !landed[i]) {
        landed[i] = 1;
        emit(px[i], 0.05, pz[i], { count: Math.round(4 * S * S), color: 0x9aa3b0, speed: 1.6 * S, up: 0.8, gravity: 2, drag: 3, life: 0.4, size: 0.14 * S });
        if (kind[i] === GIANT) shake = Math.max(shake, 0.3);
      }
    }

    const f = Math.max(0, 1 - (time - hitT[i]) / 0.15);                 // hit: flash and knock back
    const bright = 1 + f * 1.8;
    fwd -= f * 0.08 / S;

    const yw = yaw[i], sinY = Math.sin(yw), cosY = Math.cos(yw);
    dummy.position.set(px[i] + sinY * fwd, y, pz[i] + cosY * fwd);
    dummy.rotation.set(pitch, yw, roll);
    dummy.scale.set(sxz * scale * S, sy * scale * S, sxz * scale * S);
    dummy.updateMatrix();
    const slot = v.slots[frame];
    for (const m of slot.meshes) { m.setMatrixAt(slot.n, dummy.matrix); m.instanceColor.setXYZ(slot.n, bright, bright, bright); }
    slot.n++;

    const sh = shadows[t];
    if (sh) {
      const s = Math.max(0.35, 1 - Math.max(0, y / S) * 0.25) * scale * S;
      dummy.position.set(px[i], 0.02, pz[i]);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(s, 1, s);
      dummy.updateMatrix();
      sh.setMatrixAt(sh.n++, dummy.matrix);
    }
  }
  for (let t = 0; t < 2; t++) {
    for (const v of visuals[t]) {
      for (const s of v.slots) {
        for (const m of s.meshes) {
          m.count = s.n; m.visible = s.n > 0;
          if (s.n) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; }
        }
      }
    }
    const sh = shadows[t];
    if (sh) { sh.count = sh.n; sh.visible = sh.n > 0; if (sh.n) sh.instanceMatrix.needsUpdate = true; }
  }
  renderArrows();
  renderer.render(scene, camera);
}

const arrowColor = [new THREE.Color(), new THREE.Color()];
function renderArrows() {
  let n = 0;
  arrowColor[0].set(TEAM[0].light); arrowColor[1].set(TEAM[1].light);
  for (let a = 0; a < ARROWS; a++) {
    if (!arrowOn[a]) continue;
    const p = Math.min(1, aT[a] / aDur[a]), q = Math.min(1, p + 0.04);
    const at = (s) => [ax0[a] + (ax1[a] - ax0[a]) * s, ay0[a] + (ay1[a] - ay0[a]) * s + Math.sin(s * Math.PI) * aArc[a], az0[a] + (az1[a] - az0[a]) * s];
    const [x, y, z] = at(p), [x2, y2, z2] = at(q);
    dummy.position.set(x, y, z);
    dummy.scale.set(1, 1, 1);
    dummy.lookAt(x2, y2, z2);                          // the arrow's long side (+z) along its flight
    dummy.updateMatrix();
    arrowMesh.setMatrixAt(n, dummy.matrix);
    arrowMesh.instanceColor.setXYZ(n, arrowColor[aTeam[a]].r, arrowColor[aTeam[a]].g, arrowColor[aTeam[a]].b);
    n++;
  }
  arrowMesh.count = n; arrowMesh.visible = n > 0;
  if (n) { arrowMesh.instanceMatrix.needsUpdate = true; arrowMesh.instanceColor.needsUpdate = true; }
}

const ctx = uiCanvas.getContext('2d');
ctx.textAlign = 'center'; ctx.lineJoin = 'round';

function label(text, x, y, size, color = '#fff') {
  ctx.font = `bold ${size}px system-ui, sans-serif`;
  ctx.lineWidth = Math.max(3, size / 6); ctx.strokeStyle = '#000'; ctx.fillStyle = color;
  ctx.strokeText(text, x, y); ctx.fillText(text, x, y);
}

function bar(cx, y, t) {
  const w = 320, h = 22, x = cx - w / 2, hit = Math.max(0, 1 - (time - baseHitT[t]) / 0.25);
  ctx.fillStyle = hit > 0 ? `rgba(255,255,255,${0.35 + hit * 0.5})` : 'rgba(0,0,0,.6)';
  ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
  ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#f5f5f5'; ctx.fillRect(x, y, w * Math.max(0, ghostHp[t] / BASE_HP), h);   // recent damage
  ctx.fillStyle = TEAM[t].css; ctx.fillRect(x, y, w * Math.max(0, baseHp[t] / BASE_HP), h);
}

const toScreen = (x, y, z) => {
  proj.set(x, y, z).project(camera);
  return proj.z < 1 ? [(proj.x * 0.5 + 0.5) * W, (-proj.y * 0.5 + 0.5) * H] : null;   // null: behind the camera
};

const pick = new Int16Array(NAME_LIMIT);
function drawNameplates() {
  let n = 0;
  for (let i = 0; i < N; i++) {
    if (!active[i] || !owner[i]) continue;
    if (n < NAME_LIMIT) { pick[n++] = i; continue; }
    let m = 0;
    for (let k = 1; k < NAME_LIMIT; k++) if (seq[pick[k]] < seq[pick[m]]) m = k;
    if (seq[i] > seq[pick[m]]) pick[m] = i;
  }
  for (let k = 0; k < n; k++) {
    const i = pick[k], t = teamOf(i), s = toScreen(px[i], visuals[t][kind[i]].labelY, pz[i]);
    if (s) label(owner[i], s[0], s[1], 22, TEAM[t].light);
  }
}

// Health bars over hurt knights and giants: they last long enough that viewers want to see them wear down.
function drawUnitBars() {
  for (let i = 0; i < N; i++) {
    if (!active[i] || TYPES[kind[i]].hp < 70) continue;
    const T = TYPES[kind[i]], f = hp[i] / T.hp;
    if (f >= 1) continue;
    const t = teamOf(i), s = toScreen(px[i], visuals[t][kind[i]].labelY - 0.2, pz[i]);
    if (!s) continue;
    const w = 22 + 18 * T.size, x = s[0] - w / 2, y = s[1] + (owner[i] ? 6 : -4);
    ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.fillRect(x - 2, y - 2, w + 4, 9);
    ctx.fillStyle = TEAM[t].css; ctx.fillRect(x, y, w * Math.max(0, f), 5);
  }
}

function renderHud() {
  ctx.clearRect(0, 0, W, H);
  if (HORIZONTAL) {                                  // red end on the left, blue on the right
    label(`RED ${wins[0]}  –  ${wins[1]} BLUE`, W / 2, 56, 36);
    bar(W * 0.19, 26, 0); bar(W * 0.81, 26, 1);
    label(`${alive[0]} units`, W * 0.19, 86, 24, TEAM[0].css);
    label(`${alive[1]} units`, W * 0.81, 86, 24, TEAM[1].css);
  } else {                                           // red end at the top, blue at the bottom
    label(`RED ${wins[0]}  –  ${wins[1]} BLUE`, W / 2, 62, 38);
    label(`${alive[0]} units`, W * 0.25, 100, 24, TEAM[0].css);
    label(`${alive[1]} units`, W * 0.75, 100, 24, TEAM[1].css);
    bar(W / 2, 128, 0);
    bar(W / 2, H - 64, 1);
  }
  drawUnitBars();
  drawNameplates();
  if (state === 'ended') {
    const p = easeOutBack(Math.min(1, (time - endedAt) / 0.45));
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(0, H / 2 - 110 * Math.min(1, p), W, 220 * Math.min(1, p));
    ctx.save();
    ctx.translate(W / 2, H / 2 + 10); ctx.scale(p, p);
    label(`${TEAM[winner].name} WINS!`, 0, 0, 78, TEAM[winner].css);
    ctx.restore();
    label(`next round in ${Math.ceil(endTimer)}`, W / 2, H / 2 + 70, 30);
  }
}

// ---------------- main loop ----------------
const stats = document.getElementById('stats');
let last = performance.now(), frames = 0, fpsT = 0, fps = 0, nextAt = 0;
const STEP_MS = 1000 / 30;
function frame(now) {
  requestAnimationFrame(frame);
  if (CAPTURE) {            // the stream is 30 fps: render on a 30 fps schedule, even when the browser's clock is uneven
    if (now < nextAt - 6) return;
    nextAt = now - nextAt > STEP_MS ? now + STEP_MS : nextAt + STEP_MS;
  }
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  const simDt = slowmo > 0 ? dt * 0.35 : dt;          // slow motion while a castle collapses
  slowmo = Math.max(0, slowmo - dt);
  step(simDt);
  animate(simDt, dt);
  renderUnits();
  renderHud();
  frames++; fpsT += dt;
  if (fpsT >= 1) {
    fps = Math.round(frames / fpsT); frames = 0; fpsT = 0;
    if (stats) stats.textContent = `FPS ${fps} · red ${alive[0]} · blue ${alive[1]} · ${renderer.info.render.calls} draw calls · camera: ${director.shot}`;
  }
}

// Models and textures load first (built-in look if anything fails), then the loop starts.
const source = params.get('theme') === 'draft' ? 'theme.draft.json' : 'theme.json';
loadTheme({ source })
  .catch((e) => { console.error(`theme: failed, using the built-in look (${e.message})`); return loadTheme({ builtIn: true }); })
  .then((theme) => {
    buildScene(theme);
    last = performance.now();
    requestAnimationFrame(frame);
  });

// ---------------- debug panel + hook for the bridge ----------------
const nameInput = document.getElementById('name');
const unitInput = document.getElementById('unit');
document.querySelectorAll('button[data-t]').forEach((b) =>
  b.addEventListener('click', () => spawn(+b.dataset.t, nameInput?.value, +b.dataset.n, false, unitInput?.value)));
document.getElementById('reset')?.addEventListener('click', () => resetRound(-1));
// Likes bonus: reinforce whichever side currently has fewer units
function support(n = 3) { spawn(alive[0] <= alive[1] ? 0 : 1, '', n, true); }
const getStats = () => ({
  fps, alive: [...alive], baseHp: baseHp.map(Math.round), wins: [...wins], state, pending: pending.length,
  models: themeInfo.summary, themeErrors: themeInfo.errors, calls: renderer.info.render.calls, particles: particles?.count ?? 0,
  camera: director.shot,
});
window.battle = {
  spawn, support, stats: getStats, reset: () => resetRound(-1),
  config(c) { if (c?.camera) director.setMode(c.camera); },           // called by src/bridge.js
  get cameraMode() { return director.mode; },
};
