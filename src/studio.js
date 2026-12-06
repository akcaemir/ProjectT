// Studio tab: upload models and textures, preview them in 3D with their animations, assign them to the
// soldiers, castles and arena, test the result in the sandbox and apply it to the stream.
// The preview uses the game's own loading, baking and posing code, so what you see is what streams.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  ACTIONS, IMAGE_RE, MODEL_RE, parseTheme, loadUnit, loadBase, loadGround, loadBackground,
  shadowGeometry, shadowMaterial, defaultUnit, clearModelCache,
} from './theme.js';
import { unitPose, ATK_CD, SINK_SECS, IDLE, WALK, ATTACK, DIE, CHEER } from './pose.js';
import { UNIT_TYPES, TYPE_KEYS } from './units.js';

const SLOTS = {
  'red-unit': { team: 'red', part: 'unit', label: 'Red units' },
  'blue-unit': { team: 'blue', part: 'unit', label: 'Blue units' },
  'red-base': { team: 'red', part: 'base', label: 'Red castle' },
  'blue-base': { team: 'blue', part: 'base', label: 'Blue castle' },
  arena: { part: 'arena', label: 'Arena' },
};
const ACTION_LABEL = { idle: 'Idle', walk: 'Walk', attack: 'Attack', death: 'Death', win: 'Win' };
const LIMITS = { glb: 40, png: 12, jpg: 12, jpeg: 12, webp: 12 };            // MB, same as the server
const HEAVY_TRIS = 3000;
const MB = 1048576;

const clone = (o) => JSON.parse(JSON.stringify(o));
const size = (b) => (b >= 1024 * MB ? `${+(b / 1024 / MB).toFixed(1)} GB` : b >= MB ? `${(b / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const num = (n) => Math.round(n).toLocaleString('en');
const other = (team) => (team === 'red' ? 'blue' : 'red');
const cap = (w) => w[0].toUpperCase() + w.slice(1);
const typeInfo = (k) => {
  const t = UNIT_TYPES[k];
  return `${t.hp} health · ${t.dmg} damage every ${t.cd} s · ${t.ranged ? `shoots arrows (reach ${t.range})` : 'melee'} · speed ${t.speed} · drawn ${t.size}× a soldier's size`;
};
// Same rule as the server (server/assets.js): what a file will be called after upload.
function cleanName(raw) {
  const m = /^(.*)\.([a-z0-9]+)$/.exec(String(raw).trim().toLowerCase());
  if (!m) return null;
  const ext = m[2] === 'jpeg' ? 'jpg' : m[2];
  const base = m[1].normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 60) || 'file';
  return `${base}.${ext}`;
}

function usesOf(cfg, name) {
  const out = [];
  if (!cfg) return out;
  for (const t of ['red', 'blue']) {
    for (const k of TYPE_KEYS) {
      if (cfg[t].units[k].model === name) out.push(`${t} ${k}`);
      if (cfg[t].units[k].anims.includes(name)) out.push(`${t} ${k} animations`);
    }
    if (cfg[t].base.model === name) out.push(`${t} castle`);
  }
  if (cfg.ground.texture === name) out.push('ground');
  if (cfg.background === name) out.push('background');
  return out;
}

export function createStudio({ api, toast, confirmBox, h, $, $$, local, getState }) {
  let live = null, draft = null, files = [], libTotal = 0, libMax = 0, loaded = false;
  let slot = SLOTS[local.get('pt.slot')] ? local.get('pt.slot') : 'red-unit';
  let utype = TYPE_KEYS.includes(local.get('pt.utype')) ? local.get('pt.utype') : 'soldier';
  let action = 'walk', open = false, raf = 0, last = 0, time = 0;
  let saveTimer = null, buildTimer = null, buildGen = 0, saving = null;
  let shown = null, problems = [], saveErrors = [], building = false;
  const bakeCache = new Map();
  const ui = {};

  // ---------------- 3D view ----------------
  const canvas = $('#studio-canvas');
  let renderer = null;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true }); }
  catch { $('#viewer-msg').textContent = "This browser can't show 3D (WebGL is off)."; }
  renderer?.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 300);
  scene.add(new THREE.AmbientLight(0xffffff, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.position.set(5, 12, 6);
  scene.add(sun);
  const controls = renderer ? new OrbitControls(camera, canvas) : null;
  if (controls) { controls.enableDamping = true; controls.dampingFactor = 0.12; }

  function resize() {
    if (!renderer) return;
    const r = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), hh = Math.max(1, Math.round(r.height));
    renderer.setSize(w, hh, false);
    camera.aspect = w / hh;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);

  function frameCamera(kind) {
    if (!controls) return;
    const k = Math.max(1, UNIT_TYPES[utype].size * 0.85);   // a giant needs the camera further back
    const views = {
      unit: [[2.2 * k, 1.5 * k, 3.0 * k], [0, 0.55 * k, 0], 0.8, 14 * k],
      base: [[0, 4.5, 9.5], [0, 1, 0], 3, 30],
      arena: [[0, 22, 17], [0, 0, 0], 8, 70],
    };
    const [p, t, min, max] = views[kind];
    camera.position.set(...p);
    controls.target.set(...t);
    controls.minDistance = min; controls.maxDistance = max;
    controls.update();
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0);
    last = now; time += dt;
    shown?.update(dt);
    controls?.update();
    renderer?.render(scene, camera);
  }

  // A soldier made of the model's baked poses, posed every frame like in the game.
  function soldier(model, color) {
    const group = new THREE.Group(), body = new THREE.Group();
    group.add(body);
    const meshes = model.frames[model.rest].map((g, b) => new THREE.Mesh(g, model.materials[b]));
    for (const m of meshes) body.add(m);
    body.rotation.order = 'YXZ';
    const ring = new THREE.Mesh(shadowGeometry(color), shadowMaterial());
    ring.position.y = 0.01;
    group.add(ring);
    const o = {};
    return {
      group,
      pose(act, k, ph) {
        const p = unitPose(model, act, time, k, ph, o);
        const parts = model.frames[p.frame];
        meshes.forEach((m, b) => { m.geometry = parts[b]; });
        body.position.set(0, p.y, p.fwd);
        body.rotation.set(p.pitch, 0, p.roll);
        body.scale.set(p.sxz * p.scale, p.sy * p.scale, p.sxz * p.scale);
        ring.scale.setScalar(Math.max(0.35, 1 - Math.max(0, p.y) * 0.25) * p.scale);
      },
      dispose() {
        ring.geometry.dispose(); ring.material.dispose();
        for (const m of model.materials) m.dispose();
        if (model.name === 'built-in') model.frames[0][0].dispose();
      },
    };
  }

  function previewPose(model) {
    if (action === 'walk') return [WALK, 0];
    if (action === 'attack') return [ATTACK, time % (model.atkSecs ?? ATK_CD)];
    if (action === 'death') { const total = model.deathSecs + SINK_SECS; return [DIE, Math.min(time % (total + 0.8), total)]; }
    if (action === 'win') return [CHEER, time];
    return [IDLE, 0];
  }

  function disposeTree(obj) {
    obj.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      for (const m of [].concat(o.material)) { m.map?.dispose?.(); m.dispose(); }
    });
  }

  function trimBakeCache() {                            // keep the last few baked models for quick tweaks
    while (bakeCache.size > 6) {
      const [k, v] = bakeCache.entries().next().value;
      bakeCache.delete(k);
      for (const f of v.frames) for (const g of f) g.dispose();
      for (const m of v.templates) m.dispose();
    }
  }

  async function unitView(cfg, team, report) {
    const color = new THREE.Color(cfg[team].color);
    const model = await loadUnit(cfg[team].units[utype], color, report, bakeCache, utype);
    trimBakeCache();
    const group = new THREE.Group();
    const s = soldier(model, color);
    s.group.scale.setScalar(model.size ?? 1);            // the size it has in the game
    const ref = defaultUnit(color);                     // faded built-in soldier: shows the size soldiers have in game
    const refMesh = new THREE.Mesh(ref.frames[0][0], new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.25, depthWrite: false }));
    refMesh.position.set(-1.1, 0, 0);
    group.add(refMesh);
    group.add(s.group);
    group.add(new THREE.GridHelper(6, 12, 0x3a4357, 0x232a38));
    return {
      kind: 'unit', group, model,
      update() { const [a, k] = previewPose(model); s.pose(a, k, 0); },
      dispose() { s.dispose(); refMesh.geometry.dispose(); refMesh.material.dispose(); ref.materials[0].dispose(); },
    };
  }

  async function baseView(cfg, team, report) {
    const base = await loadBase(cfg[team].base, new THREE.Color(cfg[team].color), report);
    const group = new THREE.Group();
    group.add(base.object);
    group.add(new THREE.GridHelper(12, 24, 0x3a4357, 0x232a38));
    return {
      kind: 'base', group, base,
      update(dt) {
        base.flags.forEach((f, k) => { f.rotation.y = Math.sin(time * 3 + k * 1.7) * 0.35; });
        base.mixer?.update(dt);
      },
      dispose() { disposeTree(base.object); },
    };
  }

  async function arenaView(cfg, report) {
    const group = new THREE.Group();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 26), await loadGround(cfg, report));
    ground.rotation.x = -Math.PI / 2;
    group.add(ground);
    const troops = [], parts = [ground];
    for (const [i, team] of ['red', 'blue'].entries()) {
      const color = new THREE.Color(cfg[team].color), dir = i ? -1 : 1;
      const base = await loadBase(cfg[team].base, color, report);
      base.object.position.set(0, 0, -dir * 10);
      base.object.rotation.y = i ? Math.PI : 0;
      group.add(base.object);
      parts.push(base.object);
      const line = [['soldier', -4.6], ['archer', -2.5], ['knight', -0.3], ['giant', 2.3], ['soldier', 4.7]];
      const models = {};
      for (const [k] of line) models[k] ??= await loadUnit(cfg[team].units[k], color, report, bakeCache, k);
      line.forEach(([k, x], n) => {
        const s = soldier(models[k], color);
        s.group.position.set(x, 0, -dir * 6.5);
        s.group.rotation.y = i ? Math.PI : 0;
        s.group.scale.setScalar(models[k].size ?? 1);
        group.add(s.group);
        troops.push([s, n * 1.3]);
      });
      troops.push([{ base, pose() {}, dispose() {} }, 0]);
    }
    trimBakeCache();
    return {
      kind: 'arena', group,
      update(dt) {
        for (const [s, ph] of troops) {
          if (s.base) { s.base.flags.forEach((f, k) => { f.rotation.y = Math.sin(time * 3 + k * 1.7) * 0.35; }); s.base.mixer?.update(dt); }
          else s.pose(WALK, 0, ph);
        }
      },
      dispose() { for (const [s] of troops) s.dispose(); disposeTree(ground); for (const p of parts.slice(1)) disposeTree(p); },
    };
  }

  function scheduleBuild(delay = 150) {
    clearTimeout(buildTimer);
    buildTimer = setTimeout(build, delay);
  }

  async function build() {
    if (!draft || !renderer) return;
    const my = ++buildGen;
    building = true;
    $('#viewer-msg').hidden = Boolean(shown);
    const found = [];
    const report = (m) => found.push(m);
    const cfg = draft, s = SLOTS[slot];
    let next = null, bg = null;
    try {
      next = s.part === 'unit' ? await unitView(cfg, s.team, report)
        : s.part === 'base' ? await baseView(cfg, s.team, report) : await arenaView(cfg, report);
      bg = await loadBackground(cfg, report);
    } catch (e) { report(e.message); }
    if (my !== buildGen) { next?.dispose(); return; }
    building = false;
    if (shown) { scene.remove(shown.group); shown.dispose(); }
    shown = next;
    if (next) scene.add(next.group);
    if (scene.background?.isTexture) scene.background.dispose();
    scene.background = bg ?? new THREE.Color(0x14181f);
    problems = found;
    $('#viewer-msg').hidden = true;
    refreshInfo();
  }

  // ---------------- saving ----------------
  function setDraftState() {
    const same = JSON.stringify(draft) === JSON.stringify(live);
    const el = $('#draft-state');
    el.textContent = same ? 'Same as the stream' : 'Not on the stream yet';
    el.classList.toggle('warn-text', !same);
    $('#apply').disabled = same;
    $('#discard').disabled = same;
  }

  function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const body = { target: 'draft', theme: draft };
    saving = api('/api/theme', body)
      .then((r) => { saveErrors = r.errors ?? []; refreshInfo(); })
      .catch((e) => { if (e.message !== 'Signed out') toast(`Draft not saved: ${e.message}`, true); })
      .finally(() => { saving = null; });
    return saving;
  }

  // Every edit: save the draft soon, rebuild the preview, update the inspector.
  function changed({ rebuild = true, rerender = false } = {}) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 600);
    setDraftState();
    renderLibrary();                                    // "used by" labels follow the draft
    if (rebuild) scheduleBuild();
    if (rerender) renderInspector();
  }

  // ---------------- inspector ----------------
  const models = () => files.filter((f) => f.kind === 'model');
  const images = () => files.filter((f) => f.kind === 'image');

  function select(options, value, onChange, attrs = {}) {
    const el = h('select', attrs, ...options.map(([v, label, disabled]) => h('option', { value: v, text: label, disabled: Boolean(disabled) })));
    el.value = value;
    if (el.value !== value) el.value = options[0]?.[0] ?? '';
    el.addEventListener('change', () => onChange(el.value));
    return el;
  }

  function range(label, value, min, max, step, fmt, onInput) {
    const out = h('output', { text: fmt(value) });
    const input = h('input', { type: 'range', min, max, step, value: String(value), 'aria-label': label });
    input.addEventListener('input', () => { const v = Number(input.value); out.textContent = fmt(v); onInput(v); });
    return h('label', { class: 'range-row' }, h('span', { text: label }), out, input);
  }

  function facing(value, onPick) {
    const seg = h('div', { class: 'seg four', role: 'group', 'aria-label': 'Facing' });
    for (const deg of [0, 90, 180, 270]) {
      const b = h('button', { type: 'button', text: `${deg}°`, 'aria-pressed': String(value === deg) });
      b.addEventListener('click', () => { for (const x of seg.children) x.setAttribute('aria-pressed', String(x === b)); onPick(deg); });
      seg.append(b);
    }
    return h('div', { class: 'field-block' }, h('span', { class: 'lbl', text: 'Facing (turn if it walks backwards or sideways)' }), seg);
  }

  function teamColor(team) {
    const input = h('input', { type: 'color', value: draft[team].color, 'aria-label': `${team} team color` });
    input.addEventListener('input', () => { draft[team].color = input.value.toLowerCase(); changed(); });
    return h('label', { class: 'switch-row' }, h('span', { text: 'Team color' }), input);
  }

  function renderInspector() {
    const box = $('#inspector'), s = SLOTS[slot];
    $$('#slots button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.slot === slot)));
    $('#viewer-title').textContent = s.part === 'unit' ? `${cap(s.team)} ${UNIT_TYPES[utype].label.toLowerCase()}` : s.label;
    $('#viewer-actions').hidden = s.part !== 'unit';
    if (!draft) { box.replaceChildren(h('p', { class: 'muted', text: 'Loading…' })); return; }
    ui.note = h('div', { class: 'note warn', hidden: true });
    ui.info = h('div', { class: 'info' });
    const kids = [h('h2', { text: s.label }), ui.note];

    if (s.part === 'unit') {
      const u = draft[s.team].units[utype], tl = UNIT_TYPES[utype].label.toLowerCase();
      kids[0] = h('h2', { text: `${cap(s.team)} ${tl}` });
      const seg = h('div', { class: 'seg four spaced', role: 'group', 'aria-label': 'Unit type' });
      for (const k of TYPE_KEYS) {
        seg.append(h('button', {
          type: 'button', text: UNIT_TYPES[k].label, 'aria-pressed': String(k === utype),
          onclick: () => { if (k !== utype) { utype = k; local.set('pt.utype', k); switchView(); } },
        }));
      }
      kids.splice(1, 0, seg, h('p', { class: 'muted small', text: typeInfo(utype) }));
      kids.push(h('label', {}, 'Model', select(
        [['', `Built-in ${tl}`], ...models().map((f) => [f.name, f.name])], u.model,
        (v) => { u.model = v; u.clips = clone(parseTheme({}).cfg.red.units.soldier.clips); u.anims = u.anims.filter((a) => a !== v); changed({ rerender: true }); },
      )), ui.info);
      if (u.model) {
        ui.clips = h('div', { class: 'form' });
        ui.anims = h('div', { class: 'form' });
        kids.push(h('h3', { text: 'Animations' }), ui.clips, ui.anims);
        kids.push(
          facing(u.turn, (v) => { u.turn = v; changed(); }),
          range('Team tint', u.tint, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => { u.tint = v; changed(); }),
          range('Animation speed', u.speed, 0.25, 3, 0.05, (v) => `${v.toFixed(2)}×`, (v) => { u.speed = v; changed(); }),
        );
      } else kids.push(h('p', { class: 'muted small', text: `The built-in ${tl} uses the built-in movement: hop when walking, ${UNIT_TYPES[utype].ranged ? 'draw the bow' : 'lunge'} when attacking, fall over when dying.` }));
      kids.push(range('Size', u.scale, 0.3, 3, 0.05, (v) => `${v.toFixed(2)}×`, (v) => { u.scale = v; changed(); }));
      kids.push(teamColor(s.team));
      if (utype !== 'soldier') {
        kids.push(h('button', {
          class: 'btn ghost small block', type: 'button', text: `Use the ${s.team} soldier's model`,
          onclick: () => { draft[s.team].units[utype] = clone(draft[s.team].units.soldier); changed({ rerender: true }); toast(`The ${tl} now uses the soldier's model, at its own size`); },
        }));
      }
      kids.push(h('button', {
        class: 'btn ghost small block', type: 'button', text: `Use the same ${tl} for ${other(s.team)}`,
        onclick: () => { draft[other(s.team)].units[utype] = clone(u); changed({ rebuild: false }); toast(`Copied to the ${other(s.team)} ${tl}`); },
      }));
    } else if (s.part === 'base') {
      const b = draft[s.team].base;
      kids.push(h('label', {}, 'Model', select(
        [['', 'Built-in castle'], ...models().map((f) => [f.name, f.name])], b.model,
        (v) => { b.model = v; changed({ rerender: true }); },
      )), ui.info);
      if (b.model) {
        kids.push(
          facing(b.turn, (v) => { b.turn = v; changed(); }),
          range('Team tint', b.tint, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => { b.tint = v; changed(); }),
        );
      }
      kids.push(range('Size', b.scale, 0.3, 3, 0.05, (v) => `${v.toFixed(2)}×`, (v) => { b.scale = v; changed(); }));
      kids.push(teamColor(s.team));
      kids.push(h('button', {
        class: 'btn ghost small block', type: 'button', text: `Use the same castle for ${other(s.team)}`,
        onclick: () => { draft[other(s.team)].base = clone(b); changed({ rebuild: false }); toast(`Copied to the ${other(s.team)} castle`); },
      }));
    } else {
      const g = draft.ground, isImg = IMAGE_RE.test(draft.background);
      kids.push(h('label', {}, 'Ground image', select(
        [['', 'Built-in stone floor'], ...images().map((f) => [f.name, f.name])], g.texture,
        (v) => { g.texture = v; changed({ rerender: true }); },
      )));
      if (g.texture) kids.push(range('Repeat', g.repeat, 0.25, 20, 0.25, (v) => `${v}×`, (v) => { g.repeat = v; changed(); }));
      const gc = h('input', { type: 'color', value: g.color, 'aria-label': 'Ground brightness' });
      gc.addEventListener('input', () => { g.color = gc.value.toLowerCase(); changed(); });
      kids.push(h('label', { class: 'switch-row' }, h('span', {}, 'Ground tint ', h('span', { class: 'muted small', text: 'white = as is' })), gc));
      kids.push(h('label', {}, 'Background', select(
        [['color', 'A color'], ...images().map((f) => [f.name, `Image: ${f.name}`])], isImg ? draft.background : 'color',
        (v) => { draft.background = v === 'color' ? '#14181f' : v; changed({ rerender: true }); },
      )));
      if (!isImg) {
        const bc = h('input', { type: 'color', value: draft.background, 'aria-label': 'Background color' });
        bc.addEventListener('input', () => { draft.background = bc.value.toLowerCase(); changed(); });
        kids.push(h('label', { class: 'switch-row' }, h('span', { text: 'Background color' }), bc));
      }
      kids.push(h('h3', { text: 'Effects' }));
      for (const [k, label] of [['particles', 'Sparks, debris and confetti'], ['shadows', 'Shadows and team rings'], ['shake', 'Camera shake when a castle falls']]) {
        const sw = h('input', { type: 'checkbox', class: 'switch' });
        sw.checked = draft.effects[k];
        sw.addEventListener('change', () => { draft.effects[k] = sw.checked; changed({ rebuild: false }); });
        kids.push(h('label', { class: 'switch-row' }, h('span', { text: label }), sw));
      }
      kids.push(h('p', { class: 'muted small', text: 'Effects show in the sandbox and on the stream.' }));
    }
    box.replaceChildren(...kids);
    refreshInfo();
  }

  // The parts of the inspector that depend on the loaded model: info line, problems, animation pickers.
  function refreshInfo() {
    if (!ui.info || !draft) return;
    const s = SLOTS[slot], all = [...problems, ...saveErrors];
    ui.note.replaceChildren(...all.map((p) => h('div', { text: p })));
    ui.note.hidden = !all.length;
    const bits = [];
    if (building || !shown) bits.push(h('span', { text: 'Loading…' }));
    else if (s.part === 'unit' && shown.model) {
      const info = shown.model.info, tris = shown.model.tris;
      if (info) {
        bits.push(h('span', { class: tris > HEAVY_TRIS ? 'warn' : '', text: `${num(tris)} triangles${tris > HEAVY_TRIS ? ' (heavy: may lower the stream frame rate)' : ''}` }));
        bits.push(h('span', { text: info.skinned ? 'animated' : 'not animated' }));
        bits.push(h('span', { text: `${info.clips.length} animation${info.clips.length === 1 ? '' : 's'}` }));
        bits.push(h('span', { text: `${info.poses} poses` }));
      }
    } else if (s.part === 'base' && shown.base && shown.base.name !== 'built-in') {
      bits.push(h('span', { text: `${num(shown.base.tris)} triangles` }));
      if (shown.base.mixer) bits.push(h('span', { text: 'animations loop' }));
    }
    if (s.part === 'base' || s.part === 'unit') ui.info.replaceChildren(...bits);
    if (s.part === 'unit' && ui.clips && shown?.model?.info) renderClips(s.team, shown.model);
  }

  function renderClips(team, model) {
    const u = draft[team].units[utype], info = model.info;
    const opts = [['', 'Built-in movement'], ...info.clips.map((c) => [c.name,
      `${c.name} (${c.duration.toFixed(1)} s)${c.file !== u.model ? ` · ${c.file}` : ''}${c.fits ? '' : ' · other skeleton'}`, !c.fits])];
    ui.clips.replaceChildren(...ACTIONS.map((a) => h('div', { class: 'clip-row' },
      h('span', { text: ACTION_LABEL[a] }),
      select(opts, model.clips[a]?.name ?? '', (v) => { u.clips[a] = v; action = a; time = 0; markAction(); changed(); }),
    )));
    if (!info.clips.length) ui.clips.append(h('p', { class: 'muted small', text: "This model has no animations, so it uses the built-in movement. Add an animation file below if you have one for the same skeleton." }));

    const chips = h('ul', { class: 'chips left' }, ...u.anims.map((f) => h('li', {}, f,
      h('button', { class: 'x', type: 'button', 'aria-label': `Remove ${f}`, text: '×', onclick: () => { u.anims = u.anims.filter((x) => x !== f); changed({ rerender: true }); } }))));
    const addable = models().filter((f) => f.name !== u.model && !u.anims.includes(f.name));
    const add = select([['', addable.length ? 'Add animations from another file…' : 'No other model files in the library'], ...addable.map((f) => [f.name, f.name])], '',
      (v) => { if (v && u.anims.length < 8) { u.anims.push(v); changed({ rerender: true }); } });
    add.disabled = !addable.length;
    ui.anims.replaceChildren(
      h('span', { class: 'lbl', text: 'Extra animation files' }),
      ...(u.anims.length ? [chips] : []), add,
      h('p', { class: 'muted small', text: 'Animations from another .glb work when it uses the same skeleton (the same bone names), like an animation pack made for this character.' }),
    );
  }

  // ---------------- library ----------------
  function renderLibrary() {
    const list = $('#library');
    list.replaceChildren(...files.map((f) => {
      const uses = [...new Set([...usesOf(live, f.name).map((u) => `${u} (stream)`), ...usesOf(draft, f.name).map((u) => `${u} (draft)`)])];
      return h('li', {},
        h('span', { class: `ftype ${f.kind}`, text: f.kind === 'model' ? '3D' : 'IMG' }),
        h('div', { class: 'meta grow' },
          h('b', { text: f.name, title: f.name }),
          h('span', { text: [size(f.size), f.source === 'folder' ? 'assets folder' : 'uploaded', uses.length ? `used: ${uses.join(', ')}` : ''].filter(Boolean).join(' · ') })),
        f.source === 'uploaded' ? h('button', {
          class: 'icon-btn', type: 'button', 'aria-label': `Delete ${f.name}`, title: 'Delete',
          onclick: () => removeFile(f),
        }, trashIcon()) : null);
    }));
    $('#library-note').textContent = files.length
      ? `${size(libTotal)} of ${size(libMax)} used. Uploads are kept in the data volume.`
      : 'No files yet. Upload .glb models (soldiers, castles, animation packs) and .png, .jpg or .webp images (ground, background).';
  }

  function trashIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6');
    svg.append(p);
    return svg;
  }

  async function refreshLibrary() {
    const r = await api('/api/assets');
    files = r.files; libTotal = r.total; libMax = r.max;
    renderLibrary();
  }

  async function removeFile(f) {
    const uses = [...usesOf(live, f.name), ...usesOf(draft, f.name)];
    if (uses.length) { toast(`${f.name} is still used (${[...new Set(uses)].join(', ')}). Pick another file there first.`, true); return; }
    if (!await confirmBox(`Delete ${f.name}?`, [h('p', { text: 'The file is removed from the library. This can’t be undone.' })], 'Delete')) return;
    try { await api('/api/assets/delete', { name: f.name }); toast(`${f.name} deleted`); clearModelCache(); await refreshLibrary(); renderInspector(); }
    catch (e) { if (e.message !== 'Signed out') toast(e.message, true); }
  }

  function setProgress(frac, label) {
    const p = $('#upload-progress');
    p.hidden = frac == null;
    if (frac == null) return;
    p.firstElementChild.style.width = `${Math.round(frac * 100)}%`;
    p.lastElementChild.textContent = label;
  }

  function upload(file, name, replace) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `/api/assets/upload?name=${encodeURIComponent(name)}${replace ? '&replace=1' : ''}`);
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = (e) => { if (e.lengthComputable) setProgress(e.loaded / e.total, `${name} · ${Math.round((e.loaded / e.total) * 100)}%`); };
      x.onload = () => {
        let d = {};
        try { d = JSON.parse(x.responseText); } catch {}
        if (x.status === 200) resolve(d.file);
        else reject(new Error(d.error || (x.status === 401 ? 'Signed out: sign in again' : `upload failed (${x.status})`)));
      };
      x.onerror = () => reject(new Error('the connection dropped during the upload'));
      x.send(file);
    });
  }

  async function uploadFiles(list) {
    const done = [];
    for (const file of list) {
      const name = cleanName(file.name), ext = name?.split('.').pop();
      if (!name || !LIMITS[ext]) { toast(`${file.name}: only .glb models and .png, .jpg or .webp images`, true); continue; }
      if (file.size > LIMITS[ext] * MB) { toast(`${file.name} is ${size(file.size)}: the limit is ${LIMITS[ext]} MB`, true); continue; }
      const existing = files.find((f) => f.name === name && f.source === 'uploaded');
      if (existing && !await confirmBox(`Replace ${name}?`, [h('p', { text: 'A file with this name is already in the library. The new one replaces it everywhere it is used.' })], 'Replace')) continue;
      try {
        setProgress(0, name);
        done.push(await upload(file, name, Boolean(existing)));
        toast(`${name} uploaded`);
      } catch (e) { toast(`${name}: ${e.message}`, true); }
    }
    setProgress(null);
    if (!done.length) return;
    clearModelCache();
    for (const [k, v] of bakeCache) { bakeCache.delete(k); for (const f of v.frames) for (const g of f) g.dispose(); }
    await refreshLibrary();
    // Offer to use a single new file right away where it fits.
    const s = SLOTS[slot];
    if (done.length === 1) {
      const f = done[0];
      const what = s.part === 'unit' ? `${s.team} ${UNIT_TYPES[utype].label.toLowerCase()}` : s.label.toLowerCase();
      if (f.kind === 'model' && s.part !== 'arena'
        && await confirmBox(`Use ${f.name} for the ${what}?`, [h('p', { text: 'You can change it any time. The stream only changes when you apply.' })], 'Use it')) {
        if (s.part === 'unit') { draft[s.team].units[utype].model = f.name; draft[s.team].units[utype].clips = clone(parseTheme({}).cfg.red.units.soldier.clips); }
        else draft[s.team].base.model = f.name;
        changed({ rerender: true });
        return;
      }
      if (f.kind === 'image' && s.part === 'arena'
        && await confirmBox(`Use ${f.name} as the ground?`, [h('p', { text: 'You can also pick it as the background in the Arena settings.' })], 'Use it')) {
        draft.ground.texture = f.name;
        changed({ rerender: true });
        return;
      }
    }
    renderInspector();
    scheduleBuild(0);
  }

  // ---------------- wiring ----------------
  function markAction() {
    $$('#viewer-actions button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.act === action)));
  }
  $$('#viewer-actions button').forEach((b) => b.addEventListener('click', () => { action = b.dataset.act; time = 0; markAction(); }));
  function switchView() {                              // another slot or unit type: new inspector and 3D view
    problems = [];
    renderInspector();
    frameCamera(SLOTS[slot].part);
    if (shown) { scene.remove(shown.group); shown.dispose(); shown = null; }
    $('#viewer-msg').textContent = 'Loading…';
    scheduleBuild(0);
  }
  $$('#slots button').forEach((b) => b.addEventListener('click', () => {
    if (slot === b.dataset.slot) return;
    slot = b.dataset.slot; local.set('pt.slot', slot);
    switchView();
  }));
  $('#upload-btn').addEventListener('click', () => $('#upload-input').click());
  $('#upload-input').addEventListener('change', (e) => { const list = [...e.target.files]; e.target.value = ''; uploadFiles(list); });
  $('#sandbox').addEventListener('click', () => { if (saveTimer) saveDraft(); });   // the sandbox reads the saved draft
  $('#apply').addEventListener('click', async () => {
    const liveNow = getState()?.live?.status === 'live';
    if (!await confirmBox('Apply this look to the stream?', [h('p', {
      text: `The game reloads with the new models and textures, and the round restarts.${liveNow ? ' The stream pauses for a few seconds.' : ''}`,
    })], 'Apply')) return;
    try {
      clearTimeout(saveTimer); saveTimer = null;
      const r = await api('/api/theme', { target: 'live', theme: draft });
      live = clone(draft);
      saveErrors = r.errors ?? [];
      setDraftState(); renderLibrary(); refreshInfo();
      toast('Applied: the game is reloading');
    } catch (e) { if (e.message !== 'Signed out') toast(e.message, true); }
  });
  $('#discard').addEventListener('click', async () => {
    if (!await confirmBox('Discard your changes?', [h('p', { text: 'The draft goes back to what is on the stream now.' })], 'Discard')) return;
    draft = clone(live);
    saveDraft();
    setDraftState(); renderInspector(); renderLibrary();
    scheduleBuild(0);
  });

  async function load() {
    try {
      const [t] = await Promise.all([api('/api/theme'), refreshLibrary()]);
      live = t.live;
      draft = t.draft ?? clone(t.live);
      loaded = true;
      setDraftState(); renderInspector(); renderLibrary(); markAction();
      frameCamera(SLOTS[slot].part);
      scheduleBuild(0);
    } catch (e) { if (e.message !== 'Signed out') { $('#viewer-msg').textContent = `Could not load: ${e.message}`; } }
  }

  renderInspector();
  return {
    open() {
      if (open) return;
      open = true;
      resize();
      if (!loaded) load(); else refreshLibrary().catch(() => {});
      last = 0;
      if (renderer) raf = requestAnimationFrame(loop);
    },
    close() {
      open = false;
      cancelAnimationFrame(raf);
      if (saveTimer) saveDraft();
    },
  };
}
