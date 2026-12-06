import * as THREE from 'three';
import { UNIT_TYPES, TYPE_KEYS } from './units.js';

// What the game looks like. Edited in the panel's Studio tab (saved as theme.json in the data volume), or by
// hand in assets/theme.json (see assets/README.md). A missing or broken file never stops the game: that part
// falls back to the built-in look and the reason is logged ("game console: theme: ..." in the server log).
const UNIT = {
  model: '', anims: [], scale: 1, turn: 0, tint: 0.5, speed: 1,
  // exact animation names (the Studio writes these), or words separated by | matched against the names
  clips: {
    idle: 'idle', walk: 'walk|run', attack: 'attack|punch|slash|sword|shoot', death: 'death|die|dead',
    win: 'victory|cheer|celebrat|dance|(^|[^a-z])win|wave|jump',   // not "Swing"
  },
};
const BASE = { model: '', scale: 1, turn: 0, tint: 0.4 };
export const DEFAULTS = {
  background: '#14181f',                        // a color, or an image file
  ground: { texture: '', color: '#ffffff', repeat: 2 },
  red: { color: '#e53935', units: Object.fromEntries(TYPE_KEYS.map((k) => [k, UNIT])), base: BASE },   // soldier, archer, knight, giant
  blue: { color: '#1e88e5', units: Object.fromEntries(TYPE_KEYS.map((k) => [k, UNIT])), base: BASE },
  effects: { particles: true, shadows: true, shake: true },
};
export const ACTIONS = ['idle', 'walk', 'attack', 'death', 'win'];

const FILE_RE = /^(?:[\w-]+\/){0,3}[\w-]+(?:\.[\w-]+)*\.(glb|gltf|png|jpe?g|webp)$/i;
export const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
export const MODEL_RE = /\.(glb|gltf)$/i;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const FPS_BAKE = 12;                            // poses per second baked from animation clips
export const MAX_TRIS = 60000;                  // per soldier model: more would sink the stream's frame rate

// ---------------- config ----------------
function merge(def, over, path, errors) {
  const out = {};
  const src = over && typeof over === 'object' && !Array.isArray(over) ? over : {};
  for (const [k, d] of Object.entries(def)) {
    const v = src[k];
    if (Array.isArray(d)) {
      if (v === undefined) out[k] = [...d];
      else if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) { errors.push(`"${path}${k}" should be a list of file names`); out[k] = [...d]; }
      else out[k] = v.slice(0, 8);
    } else if (d && typeof d === 'object') {
      if (v !== undefined && (typeof v !== 'object' || v === null || Array.isArray(v))) errors.push(`"${path}${k}" should be a group of settings`);
      out[k] = merge(d, v, `${path}${k}.`, errors);
    } else if (v === undefined) out[k] = d;
    else if (typeof v !== typeof d) { errors.push(`"${path}${k}" should be a ${typeof d}`); out[k] = d; }
    else out[k] = v;
  }
  for (const k of Object.keys(src)) if (!(k in def) && !k.startsWith('_')) errors.push(`unknown setting "${path}${k}"`);
  return out;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function validate(cfg, errors) {
  const file = (v, kind, where) => {
    if (!v) return '';
    if (!FILE_RE.test(v) || (kind === 'image' ? !IMAGE_RE.test(v) : !MODEL_RE.test(v))) {
      errors.push(`"${where}": "${v}" is not a valid ${kind === 'image' ? 'image (.png .jpg .webp)' : 'model (.glb .gltf)'} name `
        + '(letters, digits, - and _ only; no spaces)');
      return '';
    }
    return v;
  };
  const color = (v, def, where) => {
    if (COLOR_RE.test(v)) return v.toLowerCase();
    errors.push(`"${where}": "${v}" is not a color like #e53935`);
    return def;
  };
  cfg.background = IMAGE_RE.test(cfg.background) ? file(cfg.background, 'image', 'background') || DEFAULTS.background
    : color(cfg.background, DEFAULTS.background, 'background');
  cfg.ground.texture = file(cfg.ground.texture, 'image', 'ground.texture');
  cfg.ground.color = color(cfg.ground.color, '#ffffff', 'ground.color');
  cfg.ground.repeat = clamp(cfg.ground.repeat, 0.25, 50);
  for (const t of ['red', 'blue']) {
    const b = cfg[t].base;
    cfg[t].color = color(cfg[t].color, DEFAULTS[t].color, `${t}.color`);
    for (const k of TYPE_KEYS) {
      const u = cfg[t].units[k], at = `${t}.units.${k}`;
      u.model = file(u.model, 'model', `${at}.model`);
      u.anims = u.anims.map((a, i) => file(a, 'model', `${at}.anims[${i}]`)).filter(Boolean);
      u.scale = clamp(u.scale, 0.2, 5);
      u.turn = ((Math.round(u.turn) % 360) + 360) % 360;
      u.tint = clamp(u.tint, 0, 1);
      u.speed = clamp(u.speed, 0.25, 4);
      for (const a of ACTIONS) u.clips[a] = u.clips[a].slice(0, 120);
    }
    b.model = file(b.model, 'model', `${t}.base.model`);
    b.scale = clamp(b.scale, 0.2, 3);
    b.turn = ((Math.round(b.turn) % 360) + 360) % 360;
    b.tint = clamp(b.tint, 0, 1);
  }
  return cfg;
}

// Older files have one "unit" per team: that is the soldier now (the other types use their built-in look).
function migrate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = { ...raw };
  for (const t of ['red', 'blue']) {
    const team = out[t];
    if (!team || typeof team !== 'object' || Array.isArray(team) || !('unit' in team)) continue;
    const { unit, ...rest } = team;
    const units = rest.units && typeof rest.units === 'object' && !Array.isArray(rest.units) ? rest.units : {};
    out[t] = { ...rest, units: { soldier: unit, ...units } };
  }
  return out;
}

// Turns the contents of a theme file into a complete, safe config plus a list of problems found.
export function parseTheme(raw) {
  const errors = [];
  return { cfg: validate(merge(DEFAULTS, migrate(raw), '', errors), errors), errors };
}

// ---------------- loaders ----------------
let texLoader = null;
export async function loadTexture(file) {
  texLoader ??= new THREE.TextureLoader();
  const t = await texLoader.loadAsync(`/assets/${file}`);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

let gltfLoader = null;
const gltfCache = new Map();
export function loadGltf(file) {                // each file is fetched and parsed once (until clearModelCache)
  if (!gltfCache.has(file)) {
    const p = (async () => {
      if (!gltfLoader) {
        const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
        gltfLoader = new GLTFLoader();
      }
      const gltf = await gltfLoader.loadAsync(`/assets/${file}`);
      const rest = [];                          // the pose as loaded: baking moves the bones, this puts them back
      gltf.scene.traverse((o) => rest.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
      gltf.restPose = () => { for (const [o, p, q, s] of rest) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); } gltf.scene.updateMatrixWorld(true); };
      return gltf;
    })();
    p.catch(() => gltfCache.delete(file));
    gltfCache.set(file, p);
  }
  return gltfCache.get(file);
}
export function clearModelCache() { gltfCache.clear(); }

// Lambert is far cheaper than the GLB's physically based material on the software renderer in Docker.
function fastMaterial(m, extra = {}) {
  return new THREE.MeshLambertMaterial({
    color: m.color ?? 0xffffff, map: m.map ?? null,
    emissive: m.emissive ?? 0x000000, emissiveMap: m.emissiveMap ?? null,
    transparent: Boolean(m.transparent), opacity: m.opacity ?? 1, alphaTest: m.alphaTest ?? 0,
    side: m.side ?? THREE.FrontSide, ...extra,
  });
}

const WHITE = new THREE.Color(1, 1, 1);
const tintColor = (team, amount) => WHITE.clone().lerp(team, amount);

// ---------------- built-in models (one merged mesh with vertex colors = one draw call) ----------------
const at = (x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) => new THREE.Matrix4().compose(
  new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));

function solid(parts) {
  const geos = parts.map(([geo, color, m]) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (m) g.applyMatrix4(m);
    const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    return { pos: g.attributes.position.array, nor: g.attributes.normal.array, col };
  });
  const total = geos.reduce((s, g) => s + g.pos.length, 0);
  const pos = new Float32Array(total), nor = new Float32Array(total), col = new Float32Array(total);
  let o = 0;
  for (const g of geos) { pos.set(g.pos, o); nor.set(g.nor, o); col.set(g.col, o); o += g.pos.length; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

const shade = (c, k) => c.clone().multiplyScalar(k).getHex();
const lighten = (c, k) => c.clone().lerp(WHITE, k).getHex();

// Built-in units, about 1 unit tall, feet at y=0, facing +Z (the glTF convention). The game draws them at the
// type's size (a giant twice as big as a soldier).
const STEEL = 0xb8c0cc, LEATHER = 0x4a3422, WOOD = 0x6b4a2b;
const UNIT_GEOMETRY = {
  soldier: soldierGeometry,
  archer(team) {
    const body = team.getHex(), dark = shade(team, 0.5), skin = 0xf0c8a0;
    return solid([
      [new THREE.BoxGeometry(0.1, 0.26, 0.12), 0x3a3328, at(0.08, 0.13, 0)],
      [new THREE.BoxGeometry(0.1, 0.26, 0.12), 0x3a3328, at(-0.08, 0.13, 0)],
      [new THREE.CylinderGeometry(0.17, 0.23, 0.42, 8), body, at(0, 0.46, 0)],
      [new THREE.CylinderGeometry(0.235, 0.235, 0.05, 8), LEATHER, at(0, 0.3, 0)],
      [new THREE.IcosahedronGeometry(0.17, 1), skin, at(0, 0.81, 0.01)],
      [new THREE.SphereGeometry(0.2, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), dark, at(0, 0.83, -0.02)],   // hood
      [new THREE.ConeGeometry(0.13, 0.26, 6), dark, at(0, 0.98, -0.1, -0.6)],
      [new THREE.BoxGeometry(0.04, 0.045, 0.02), 0x111111, at(0.06, 0.81, 0.17)],
      [new THREE.BoxGeometry(0.04, 0.045, 0.02), 0x111111, at(-0.06, 0.81, 0.17)],
      [new THREE.TorusGeometry(0.3, 0.022, 4, 12, Math.PI), WOOD, at(-0.28, 0.55, 0.05, 0, -Math.PI / 2, -Math.PI / 2)],   // bow
      [new THREE.BoxGeometry(0.008, 0.6, 0.008), 0xeeeeee, at(-0.28, 0.55, 0.05)],                                          // string
      [new THREE.CylinderGeometry(0.06, 0.05, 0.34, 6), LEATHER, at(0.1, 0.62, -0.2, 0.3, 0, -0.3)],                       // quiver
      [new THREE.BoxGeometry(0.1, 0.05, 0.1), 0xf2f2f2, at(0.15, 0.8, -0.26, 0.3, 0, -0.3)],
    ]);
  },
  knight(team) {
    const body = team.getHex(), light = lighten(team, 0.45);
    return solid([
      [new THREE.BoxGeometry(0.13, 0.26, 0.15), 0x8a93a3, at(0.1, 0.13, 0)],
      [new THREE.BoxGeometry(0.13, 0.26, 0.15), 0x8a93a3, at(-0.1, 0.13, 0)],
      [new THREE.CylinderGeometry(0.23, 0.27, 0.44, 8), STEEL, at(0, 0.47, 0)],
      [new THREE.CylinderGeometry(0.28, 0.3, 0.2, 8), body, at(0, 0.34, 0)],                  // team-colored skirt
      [new THREE.BoxGeometry(0.28, 0.3, 0.04), body, at(0, 0.5, 0.25)],                       // tabard
      [new THREE.CylinderGeometry(0.285, 0.285, 0.05, 8), LEATHER, at(0, 0.45, 0)],
      [new THREE.SphereGeometry(0.12, 6, 4), body, at(0.25, 0.68, 0)],                       // shoulders
      [new THREE.SphereGeometry(0.12, 6, 4), body, at(-0.25, 0.68, 0)],
      [new THREE.CylinderGeometry(0.18, 0.2, 0.3, 8), STEEL, at(0, 0.84, 0)],               // helmet
      [new THREE.SphereGeometry(0.18, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), STEEL, at(0, 0.98, 0)],
      [new THREE.BoxGeometry(0.24, 0.035, 0.02), 0x111111, at(0, 0.86, 0.19)],              // visor slit
      [new THREE.ConeGeometry(0.06, 0.26, 6), body, at(0, 1.12, -0.05, -0.3)],              // plume
      [new THREE.BoxGeometry(0.05, 0.48, 0.34), body, at(0.33, 0.5, 0.06)],                 // shield
      [new THREE.BoxGeometry(0.055, 0.3, 0.06), light, at(0.335, 0.52, 0.06)],
      [new THREE.BoxGeometry(0.055, 0.06, 0.22), light, at(0.335, 0.58, 0.06)],
      [new THREE.BoxGeometry(0.055, 0.56, 0.03), 0xe3e8ef, at(-0.32, 0.66, 0.12, 0.35)],    // sword
      [new THREE.BoxGeometry(0.2, 0.04, 0.05), 0xc9a227, at(-0.32, 0.41, 0.03, 0.35)],
    ]);
  },
  giant(team) {
    const body = team.getHex(), skin = 0xb59f78, dark = 0x6d5d45;
    return solid([
      [new THREE.BoxGeometry(0.17, 0.3, 0.18), dark, at(0.12, 0.15, 0)],
      [new THREE.BoxGeometry(0.17, 0.3, 0.18), dark, at(-0.12, 0.15, 0)],
      [new THREE.SphereGeometry(0.33, 8, 6), skin, at(0, 0.56, 0, 0, 0, 0, 1, 1.05, 0.85)],  // big torso
      [new THREE.CylinderGeometry(0.31, 0.31, 0.08, 8), LEATHER, at(0, 0.36, 0)],
      [new THREE.BoxGeometry(0.32, 0.2, 0.05), body, at(0, 0.26, 0.24)],                     // loincloth
      [new THREE.SphereGeometry(0.15, 6, 4), body, at(0.3, 0.76, 0)],                         // shoulder pad
      [new THREE.TorusGeometry(0.335, 0.045, 4, 14), body, at(0, 0.6, 0, -Math.PI / 2, 0.6, 0, 1, 0.86, 1)],   // strap across the chest
      [new THREE.CylinderGeometry(0.07, 0.09, 0.42, 6), skin, at(0.38, 0.5, 0.02, 0, 0, 0.15)],
      [new THREE.CylinderGeometry(0.07, 0.09, 0.42, 6), skin, at(-0.38, 0.5, 0.02, 0, 0, -0.15)],
      [new THREE.IcosahedronGeometry(0.14, 1), skin, at(0, 0.92, 0.05)],
      [new THREE.BoxGeometry(0.2, 0.04, 0.05), dark, at(0, 0.97, 0.17)],                     // brow
      [new THREE.BoxGeometry(0.035, 0.04, 0.02), 0x111111, at(0.05, 0.93, 0.18)],
      [new THREE.BoxGeometry(0.035, 0.04, 0.02), 0x111111, at(-0.05, 0.93, 0.18)],
      [new THREE.CylinderGeometry(0.05, 0.11, 0.62, 6), WOOD, at(-0.44, 0.42, 0.22, 0.6)],   // club
    ]);
  },
};

function soldierGeometry(team) {
  const body = team.getHex(), dark = shade(team, 0.55), skin = 0xf0c8a0;
  return solid([
    [new THREE.BoxGeometry(0.12, 0.26, 0.14), 0x2a2f3a, at(0.09, 0.13, 0)],
    [new THREE.BoxGeometry(0.12, 0.26, 0.14), 0x2a2f3a, at(-0.09, 0.13, 0)],
    [new THREE.CylinderGeometry(0.2, 0.26, 0.42, 8), body, at(0, 0.46, 0)],
    [new THREE.CylinderGeometry(0.265, 0.265, 0.06, 8), 0x4a3422, at(0, 0.3, 0)],
    [new THREE.IcosahedronGeometry(0.19, 1), skin, at(0, 0.82, 0)],
    [new THREE.SphereGeometry(0.205, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), dark, at(0, 0.84, 0)],
    [new THREE.BoxGeometry(0.045, 0.05, 0.02), 0x111111, at(0.07, 0.82, 0.18)],
    [new THREE.BoxGeometry(0.045, 0.05, 0.02), 0x111111, at(-0.07, 0.82, 0.18)],
    [new THREE.BoxGeometry(0.05, 0.46, 0.025), 0xd5dbe3, at(-0.3, 0.62, 0.12, 0.35)],     // sword blade
    [new THREE.BoxGeometry(0.16, 0.035, 0.05), 0x5a4030, at(-0.3, 0.42, 0.05, 0.35)],     // hilt
    [new THREE.CylinderGeometry(0.17, 0.17, 0.05, 10), lighten(team, 0.35), at(0.3, 0.5, 0.06, 0, 0, Math.PI / 2)],
    [new THREE.CylinderGeometry(0.06, 0.06, 0.07, 6), 0xc9a227, at(0.33, 0.5, 0.06, 0, 0, Math.PI / 2)],
  ]);
}

export function defaultUnit(team, ucfg = UNIT, type = 'soldier') {
  const geo = (UNIT_GEOMETRY[type] ?? soldierGeometry)(team);
  if (ucfg.scale !== 1) geo.scale(ucfg.scale, ucfg.scale, ucfg.scale);
  return withType({
    name: 'built-in', frames: [[geo]], clips: { idle: null, walk: null, attack: null, death: null, win: null },
    rest: 0, height: ucfg.scale, tris: geo.attributes.position.count / 3, deathSecs: 0.6, speed: 1, info: null,
    materials: [new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })],
  }, type);
}

// A small castle, 5 wide, front facing +Z. `object` is what the game moves; the castle sits inside it.
export function defaultBase(team, bcfg = BASE) {
  const wall = shade(team, 0.8), top = team.getHex(), roof = shade(team, 0.45);
  const parts = [
    [new THREE.BoxGeometry(4.2, 0.9, 1.0), wall, at(0, 0.45, 0)],
    [new THREE.BoxGeometry(0.9, 0.6, 0.06), 0x1d1a1a, at(0, 0.3, 0.51)],                    // gate
    [new THREE.CylinderGeometry(0.5, 0.56, 1.3, 8), wall, at(-2.2, 0.65, 0)],
    [new THREE.CylinderGeometry(0.5, 0.56, 1.3, 8), wall, at(2.2, 0.65, 0)],
    [new THREE.ConeGeometry(0.68, 0.6, 8), roof, at(-2.2, 1.6, 0)],
    [new THREE.ConeGeometry(0.68, 0.6, 8), roof, at(2.2, 1.6, 0)],
    [new THREE.BoxGeometry(0.04, 0.55, 0.04), 0x3a3a3a, at(-2.2, 2.05, 0)],                 // flag poles
    [new THREE.BoxGeometry(0.04, 0.55, 0.04), 0x3a3a3a, at(2.2, 2.05, 0)],
  ];
  for (let k = 0; k < 6; k++) parts.push([new THREE.BoxGeometry(0.4, 0.26, 1.0), top, at(-1.5 + k * 0.6, 1.03, 0)]);
  const castle = new THREE.Group();
  castle.add(new THREE.Mesh(solid(parts), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
  const flagGeo = new THREE.PlaneGeometry(0.6, 0.36).translate(0.3, 0, 0);
  const flagMat = new THREE.MeshLambertMaterial({ color: team, side: THREE.DoubleSide });
  const flags = [-2.2, 2.2].map((x) => {
    const f = new THREE.Mesh(flagGeo, flagMat);
    f.position.set(x, 2.15, 0);
    castle.add(f);
    return f;
  });
  castle.scale.setScalar(bcfg.scale);
  const object = new THREE.Group();
  object.add(castle);
  return { object, flags, mixer: null, name: 'built-in', tris: 0 };
}

// Soft shadow with a ring in the team color: tells the sides apart whatever the models look like.
export function shadowGeometry(color) {
  const R = [0, 0.26, 0.4, 0.52], A = [0.5, 0.4, 0.75, 0], seg = 20;
  const pos = [0, 0, 0], col = [0, 0, 0, A[0]], idx = [];
  for (let r = 1; r < R.length; r++) {
    for (let s = 0; s < seg; s++) {
      const a = (s / seg) * Math.PI * 2, c = r >= 2 ? color : { r: 0, g: 0, b: 0 };
      pos.push(Math.cos(a) * R[r], 0, Math.sin(a) * R[r]);
      col.push(c.r, c.g, c.b, A[r]);
    }
  }
  for (let s = 0; s < seg; s++) idx.push(0, 1 + s, 1 + ((s + 1) % seg));
  for (let r = 1; r < R.length - 1; r++) {
    const i0 = 1 + (r - 1) * seg, i1 = 1 + r * seg;
    for (let s = 0; s < seg; s++) {
      const a = i0 + s, b = i0 + ((s + 1) % seg), c = i1 + s, d = i1 + ((s + 1) % seg);
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  geo.setIndex(idx);
  return geo;
}
export const shadowMaterial = () => new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide });

// ---------------- GLB soldiers: animations baked into poses ----------------
// Skinned (animated) meshes can't be drawn in batches, and 100 of them would be far too slow without a
// GPU. So each clip is sampled into a few poses ahead of time; every pose is an ordinary mesh that is
// drawn for all soldiers in that pose with one call.

function prepare(root) {
  root.updateMatrixWorld(true);
  const meshes = [];
  root.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position) meshes.push(o); });
  const buckets = new Map();       // one per textured material + one for every plain-colored part
  for (const mesh of meshes) {
    const g = mesh.geometry, nv = g.attributes.position.count;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = Array.isArray(mesh.material) && g.groups.length ? g.groups
      : [{ start: 0, count: g.index ? g.index.count : nv, materialIndex: 0 }];
    for (const grp of groups) {
      const m = mats[grp.materialIndex] ?? mats[0];
      const key = m.map ? m.uuid : 'plain';
      let b = buckets.get(key);
      if (!b) { b = { textured: Boolean(m.map), src: m, sources: [], verts: 0, index: [], uv: [], color: [] }; buckets.set(key, b); }
      let s = b.sources.find((x) => x.mesh === mesh && x.mat === m);
      if (!s) {
        s = { mesh, mat: m, offset: b.verts };
        b.sources.push(s);
        b.verts += nv;
        const uv = g.attributes.uv, vc = m.vertexColors ? g.attributes.color : null;
        const c = (m.color ?? WHITE);
        for (let i = 0; i < nv; i++) {
          if (b.textured) b.uv.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
          else b.color.push(c.r * (vc ? vc.getX(i) : 1), c.g * (vc ? vc.getY(i) : 1), c.b * (vc ? vc.getZ(i) : 1));
        }
      }
      const end = Math.min(grp.start + grp.count, g.index ? g.index.count : nv);
      for (let k = grp.start; k < end; k++) b.index.push(s.offset + (g.index ? g.index.getX(k) : k));
    }
  }
  return [...buckets.values()].map((b) => ({
    ...b,
    material: b.textured ? fastMaterial(b.src) : new THREE.MeshLambertMaterial({ vertexColors: true }),
    indexAttr: new THREE.BufferAttribute(b.verts > 65535 ? new Uint32Array(b.index) : new Uint16Array(b.index), 1),
    uvAttr: b.textured ? new THREE.BufferAttribute(new Float32Array(b.uv), 2) : null,
    colorAttr: b.textured ? null : new THREE.BufferAttribute(new Float32Array(b.color), 3),
  }));
}

const _n3 = new THREE.Matrix3(), _v = new THREE.Vector3(), _w = new THREE.Vector3();
const _acc = new THREE.Vector3(), _accN = new THREE.Vector3(), _nv = new THREE.Vector3();

function writeMesh(mesh, rootInv, pos, nor, off) {
  const g = mesh.geometry, P = g.attributes.position, Nm = g.attributes.normal, nv = P.count;
  const rel = new THREE.Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld);
  if (mesh.isSkinnedMesh && g.attributes.skinIndex && g.attributes.skinWeight) {
    const sk = mesh.skeleton, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
    const mats = sk.bones.map((bone, i) => new THREE.Matrix4().multiplyMatrices(rel, mesh.bindMatrixInverse)
      .multiply(bone.matrixWorld).multiply(sk.boneInverses[i]).multiply(mesh.bindMatrix));
    const nmats = mats.map((m) => new THREE.Matrix3().setFromMatrix4(m));
    for (let i = 0; i < nv; i++) {
      _v.fromBufferAttribute(P, i);
      if (Nm) _nv.fromBufferAttribute(Nm, i);
      _acc.set(0, 0, 0); _accN.set(0, 0, 0);
      for (let k = 0; k < 4; k++) {
        const w = SW.getComponent(i, k);
        if (!w) continue;
        const bi = SI.getComponent(i, k);
        _acc.addScaledVector(_w.copy(_v).applyMatrix4(mats[bi]), w);
        if (Nm) _accN.addScaledVector(_w.copy(_nv).applyMatrix3(nmats[bi]), w);
      }
      _acc.toArray(pos, (off + i) * 3);
      _accN.normalize().toArray(nor, (off + i) * 3);
    }
  } else {
    _n3.getNormalMatrix(rel);
    for (let i = 0; i < nv; i++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(rel).toArray(pos, (off + i) * 3);
      if (Nm) _v.fromBufferAttribute(Nm, i).applyMatrix3(_n3).normalize().toArray(nor, (off + i) * 3);
    }
  }
  return Boolean(Nm);
}

function bakeFrame(root, rootInv, buckets) {
  root.updateMatrixWorld(true);
  return buckets.map((b) => {
    const pos = new Float32Array(b.verts * 3), nor = new Float32Array(b.verts * 3);
    let normals = true;
    for (const s of b.sources) normals = writeMesh(s.mesh, rootInv, pos, nor, s.offset) && normals;
    const geo = new THREE.BufferGeometry();
    geo.setIndex(b.indexAttr);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    if (b.uvAttr) geo.setAttribute('uv', b.uvAttr);
    if (b.colorAttr) geo.setAttribute('color', b.colorAttr);
    if (!normals) geo.computeVertexNormals();
    return geo;
  });
}

// How well a clip fits a model: the share of its tracks that find a bone or node with that name.
function clipFit(root, clip) {
  if (!clip.tracks.length) return 0;
  let hit = 0;
  for (const t of clip.tracks) {
    const { nodeName } = THREE.PropertyBinding.parseTrackName(t.name);
    if (THREE.PropertyBinding.findNode(root, nodeName)) hit++;
  }
  return hit / clip.tracks.length;
}

// Exact name first (what the Studio saves), then the same name ignoring case, then words like "walk|run".
export function findClip(clips, pattern, used = new Set()) {
  if (!pattern) return null;
  const free = clips.filter((c) => !used.has(c.clip) && c.fit >= 0.5);
  const lower = pattern.toLowerCase();
  let re;
  try { re = new RegExp(pattern, 'i'); } catch { re = { test: (s) => s.toLowerCase().includes(lower) }; }
  return free.find((c) => c.name === pattern) ?? free.find((c) => c.name.toLowerCase() === lower) ?? free.find((c) => re.test(c.name)) ?? null;
}

// gltf: the soldier model. extra: [{ file, animations }] from animation-only files using the same skeleton.
export function bakeUnit(gltf, file, ucfg, extra = []) {
  gltf.restPose?.();
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const rootInv = root.matrixWorld.clone().invert();
  const buckets = prepare(root);
  if (!buckets.length) throw new Error('the model has no meshes');
  const tris = buckets.reduce((n, b) => n + b.index.length / 3, 0);
  if (tris > MAX_TRIS) throw new Error(`it has ${tris.toLocaleString('en')} triangles: the limit is ${MAX_TRIS.toLocaleString('en')} (aim for under 3,000)`);
  let skinned = false;
  root.traverse((o) => { if (o.isSkinnedMesh) skinned = true; });

  const pool = [
    ...gltf.animations.map((clip) => ({ clip, name: clip.name, file, duration: clip.duration, fit: 1 })),
    ...extra.flatMap((x) => x.animations.map((clip) => ({ clip, name: clip.name, file: x.file, duration: clip.duration, fit: clipFit(root, clip) }))),
  ];
  const bindPose = bakeFrame(root, rootInv, buckets);     // before any clip moves the bones
  const frames = [], clips = {}, used = new Set();
  const mixer = pool.length ? new THREE.AnimationMixer(root) : null;
  for (const name of ACTIONS) {
    const pick = mixer ? findClip(pool, ucfg.clips[name], used) : null;
    if (!pick || pick.duration <= 0) { clips[name] = null; continue; }
    used.add(pick.clip);
    const once = name === 'death';
    const count = clamp(Math.round(pick.duration * FPS_BAKE), 4, name === 'win' ? 24 : once ? 14 : 12);   // victory dances run longer
    mixer.stopAllAction();
    const action = mixer.clipAction(pick.clip);
    action.reset(); action.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); action.clampWhenFinished = true; action.play();
    clips[name] = { start: frames.length, count, duration: pick.duration, name: pick.name, file: pick.file };
    for (let k = 0; k < count; k++) {
      mixer.setTime(once ? (k / (count - 1)) * pick.duration * 0.999 : (k / count) * pick.duration);
      frames.push(bakeFrame(root, rootInv, buckets));
    }
  }
  let rest;
  if (clips.idle || clips.walk) rest = (clips.idle ?? clips.walk).start;
  else { rest = frames.length; frames.push(bindPose); }
  mixer?.stopAllAction();
  gltf.restPose?.();

  // Normalize: turn, then fit to 1 unit tall (× scale), centered, feet on the ground.
  const turn = new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(ucfg.turn));
  for (const f of frames) for (const g of f) g.applyMatrix4(turn);
  const box = new THREE.Box3();
  for (const g of frames[rest]) { g.computeBoundingBox(); box.union(g.boundingBox); }
  const size = box.getSize(new THREE.Vector3());
  if (!(size.y > 1e-6)) throw new Error('the model has no height');
  const s = Math.min(1 / size.y, 1.3 / Math.max(size.x, size.z, 1e-6)) * ucfg.scale;
  const fit = new THREE.Matrix4().makeScale(s, s, s)
    .multiply(new THREE.Matrix4().makeTranslation(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2));
  for (const f of frames) for (const g of f) g.applyMatrix4(fit);

  return {
    name: file, frames, clips, rest, height: size.y * s, tris, speed: ucfg.speed,
    templates: buckets.map((b) => b.material),
    deathSecs: clips.death ? clamp(clips.death.duration, 0.5, 1.6) : 0.6,
    info: {
      tris, skinned, materials: buckets.length, poses: frames.length,
      clips: pool.map((c) => ({ name: c.name, file: c.file, duration: c.duration, fits: c.fit >= 0.5 })),
    },
  };
}

// What the type changes about how a model moves: its swing lasts one attack, archers draw a bow instead of lunging.
function withType(model, type) {
  const t = UNIT_TYPES[type] ?? UNIT_TYPES.soldier;
  return Object.assign(model, { type, atkSecs: t.cd, style: t.ranged ? 'shoot' : 'melee', size: t.size });
}

function unitForTeam(model, team, ucfg) {
  const k = tintColor(team, ucfg.tint);
  return { ...model, speed: ucfg.speed, materials: model.templates.map((m) => { const c = m.clone(); c.color.multiply(k); return c; }) };
}

// A unit of one type for one team. bakeCache (optional) shares the baked poses when teams or types use the same model.
export async function loadUnit(ucfg, team, report, bakeCache = null, type = 'soldier') {
  if (ucfg.model) {
    try {
      const key = JSON.stringify([ucfg.model, ucfg.anims, ucfg.scale, ucfg.turn, ucfg.clips]);
      let baked = bakeCache?.get(key);
      if (!baked) {
        const gltf = await loadGltf(ucfg.model);
        const extra = [];
        for (const f of ucfg.anims) {
          try { extra.push({ file: f, animations: (await loadGltf(f)).animations }); }
          catch { report(`animation file ${f} could not be loaded`); }
        }
        baked = bakeUnit(gltf, ucfg.model, ucfg, extra);
        bakeCache?.set(key, baked);
      }
      return withType(unitForTeam(baked, team, ucfg), type);
    } catch (e) { report(`${ucfg.model} could not be used: ${e.message}`); }
  }
  return defaultUnit(team, ucfg, type);
}

// A castle for one team: the GLB itself (its own animations play on a loop), fitted into the castle's space.
export async function loadBase(bcfg, team, report) {
  if (bcfg.model) {
    try {
      const gltf = await loadGltf(bcfg.model);
      gltf.restPose?.();
      let skinned = false, tris = 0;
      gltf.scene.traverse((o) => {
        if (o.isSkinnedMesh) skinned = true;
        if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
      });
      if (tris > MAX_TRIS * 2) throw new Error(`it has ${tris.toLocaleString('en')} triangles: the limit is ${(MAX_TRIS * 2).toLocaleString('en')}`);
      let model;
      if (skinned) {
        const { clone } = await import('three/addons/utils/SkeletonUtils.js');
        model = clone(gltf.scene);
      } else model = gltf.scene.clone(true);
      const k = tintColor(team, bcfg.tint);
      model.traverse((o) => {
        if (!o.isMesh) return;
        const conv = (m) => { const c = fastMaterial(m, { vertexColors: Boolean(m.vertexColors) }); c.color.multiply(k); return c; };
        o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
      });
      model.rotation.y = THREE.MathUtils.degToRad(bcfg.turn);
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3());
      if (!(size.x + size.y + size.z > 1e-6)) throw new Error('the model is empty');
      const s = Math.min(5 / Math.max(size.x, 1e-6), 2.6 / Math.max(size.y, 1e-6), 2.2 / Math.max(size.z, 1e-6)) * bcfg.scale;
      model.scale.multiplyScalar(s);
      model.position.set(-(box.min.x + box.max.x) / 2 * s, -box.min.y * s, -(box.min.z + box.max.z) / 2 * s);
      const object = new THREE.Group();
      object.add(model);
      let mixer = null;
      if (gltf.animations.length) {
        mixer = new THREE.AnimationMixer(model);
        for (const clip of gltf.animations) mixer.clipAction(clip).play();
      }
      return { object, flags: [], mixer, name: bcfg.model, tris };
    } catch (e) { report(`${bcfg.model} could not be used: ${e.message}`); }
  }
  return defaultBase(team, bcfg);
}

// ---------------- ground ----------------
function defaultGroundTexture(red, blue) {
  const c = document.createElement('canvas');
  c.width = 448; c.height = 832;                        // 14 × 26 arena
  const g = c.getContext('2d');
  g.fillStyle = '#232a35'; g.fillRect(0, 0, c.width, c.height);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const tile = 32;
  for (let y = 0; y < c.height; y += tile) {             // stone tiles with a little variation
    for (let x = 0; x < c.width; x += tile) {
      const l = 30 + Math.floor(rnd() * 9);
      g.fillStyle = `hsl(216 14% ${l / 2.2}%)`;
      g.fillRect(x + 1, y + 1, tile - 2, tile - 2);
    }
  }
  const zone = (col, y0, y1) => {
    const grad = g.createLinearGradient(0, y0, 0, y1);
    grad.addColorStop(0, `${col}55`); grad.addColorStop(1, `${col}00`);
    g.fillStyle = grad; g.fillRect(0, Math.min(y0, y1), c.width, Math.abs(y1 - y0));
  };
  zone(`#${red.getHexString(THREE.SRGBColorSpace)}`, 0, 230);          // red end (top of the screen)
  zone(`#${blue.getHexString(THREE.SRGBColorSpace)}`, c.height, c.height - 230);
  g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 4; g.setLineDash([18, 14]);
  g.beginPath(); g.moveTo(0, c.height / 2); g.lineTo(c.width, c.height / 2); g.stroke();
  g.setLineDash([]); g.beginPath(); g.arc(c.width / 2, c.height / 2, 54, 0, Math.PI * 2); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Unlit: the ground is flat, so lighting would only darken it evenly, and it covers most of the screen.
export async function loadGround(cfg, report) {
  const colors = ['red', 'blue'].map((t) => new THREE.Color(cfg[t].color));
  let map = null;
  if (cfg.ground.texture) {
    try {
      map = await loadTexture(cfg.ground.texture);
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.set(cfg.ground.repeat, cfg.ground.repeat * 26 / 14);
    } catch { report(`ground image ${cfg.ground.texture} could not be loaded`); }
  }
  if (!map) map = defaultGroundTexture(colors[0], colors[1]);
  return new THREE.MeshBasicMaterial({ map, color: new THREE.Color(cfg.ground.color) });
}

export async function loadBackground(cfg, report) {
  if (IMAGE_RE.test(cfg.background)) {
    try { return await loadTexture(cfg.background); } catch { report(`background ${cfg.background} could not be loaded`); }
    return new THREE.Color(DEFAULTS.background);
  }
  return new THREE.Color(cfg.background);
}

// ---------------- entry ----------------
// source: 'theme.json' (what streams) or 'theme.draft.json' (the Studio's sandbox; falls back to theme.json).
export async function loadTheme({ builtIn = false, source = 'theme.json' } = {}) {
  const errors = [];
  const report = (msg) => { errors.push(msg); console.error(`theme: ${msg}`); };
  let raw = {};
  if (!builtIn) {
    try {
      let r = await fetch(`/assets/${source}`, { cache: 'no-store' });
      if (r.status === 404 && source !== 'theme.json') r = await fetch('/assets/theme.json', { cache: 'no-store' });
      if (r.ok) raw = await r.json();
      else if (r.status !== 404) report(`${source}: HTTP ${r.status}`);
    } catch (e) { report(`${source} is not valid JSON (${e.message})`); }
  }
  const parsed = parseTheme(raw);
  const cfg = parsed.cfg;
  for (const e of parsed.errors) report(e);

  const background = await loadBackground(cfg, report);
  const groundMaterial = await loadGround(cfg, report);
  const bakeCache = new Map();
  const teams = [];
  for (const t of ['red', 'blue']) {                    // one after the other: they may share a cached model
    const color = new THREE.Color(cfg[t].color);
    const units = {};
    for (const k of TYPE_KEYS) units[k] = await loadUnit(cfg[t].units[k], color, (m) => report(`${t} ${k}: ${m}`), bakeCache, k);
    const base = await loadBase(cfg[t].base, color, (m) => report(`${t} castle: ${m}`));
    teams.push({ color, css: cfg[t].color, units, base });
  }
  clearModelCache();

  // "red: built-in · blue: soldier knight.glb (idle+walk+attack+death), giant ogre.glb (walk+attack)"
  const clipNames = (u) => ACTIONS.filter((a) => u.clips[a]).join('+') || 'no animations';
  const summary = teams.map((tm, i) => {
    const custom = TYPE_KEYS.filter((k) => tm.units[k].name !== 'built-in').map((k) => `${k} ${tm.units[k].name} (${clipNames(tm.units[k])})`);
    return `${i ? 'blue' : 'red'}: ${custom.join(', ') || 'built-in'}`;
  }).join(' · ');
  return { cfg, errors, background, groundMaterial, teams, summary };
}
