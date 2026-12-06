import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { UserError } from './settings.js';

const MB = 1024 * 1024;
// What the Studio accepts. The first bytes must match the type: a renamed file can't sneak in.
export const UPLOAD_TYPES = {
  glb: { kind: 'model', max: 40 * MB, magic: (b) => b.subarray(0, 4).toString('latin1') === 'glTF' },
  png: { kind: 'image', max: 12 * MB, magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { kind: 'image', max: 12 * MB, magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  webp: { kind: 'image', max: 12 * MB, magic: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};
export const MAX_TOTAL = 1024 * MB;
const CLEAN_RE = /^[a-z0-9][\w-]{0,59}\.(glb|png|jpg|webp)$/;
const FOLDER_EXT = /\.(glb|gltf|png|jpe?g|webp)$/i;
const SEGMENT = /^[\w-]+(?:\.[\w-]+)*$/;

// "Knight Golden (1).GLB" -> "knight-golden-1.glb"
export function cleanName(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  const m = /^(.*)\.([a-z0-9]+)$/.exec(s);
  if (!m) throw new UserError('the file name needs an extension (.glb, .png, .jpg or .webp)');
  const ext = m[2] === 'jpeg' ? 'jpg' : m[2];
  if (!UPLOAD_TYPES[ext]) throw new UserError(`.${m[2]} files aren't supported: use .glb models and .png, .jpg or .webp images`);
  const base = m[1].normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 60) || 'file';
  return `${base}.${ext}`;
}

const kindOf = (name) => (/\.(glb|gltf)$/i.test(name) ? 'model' : 'image');

// Your models and textures. Uploads live in the data volume (dir); files in the repo's assets/ folder
// (builtinDir) are listed too, read-only. An upload with the same name wins over a folder file.
export function createAssetStore({ dir, builtinDir, log = () => {} }) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.startsWith('.upload-')) fs.rmSync(path.join(dir, f), { force: true });   // interrupted uploads

  const uploaded = () => fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && CLEAN_RE.test(e.name))
    .map((e) => { const st = fs.statSync(path.join(dir, e.name)); return { name: e.name, size: st.size, time: st.mtimeMs, kind: kindOf(e.name), source: 'uploaded' }; });

  function folder() {
    const out = [];
    const walk = (rel, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(path.join(builtinDir, rel), { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (!SEGMENT.test(e.name)) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory() && depth < 3) walk(r, depth + 1);
        else if (e.isFile() && FOLDER_EXT.test(e.name)) {
          const st = fs.statSync(path.join(builtinDir, r));
          out.push({ name: r, size: st.size, time: st.mtimeMs, kind: kindOf(r), source: 'folder' });
        }
      }
    };
    walk('', 0);
    return out;
  }

  const total = () => uploaded().reduce((s, f) => s + f.size, 0);

  return {
    dir,
    // Absolute path for /assets/<rel>, or null. rel has already passed the server's strict name check.
    resolve(rel) {
      if (!rel.includes('/')) {
        const p = path.join(dir, rel);
        if (fs.existsSync(p)) return p;
      }
      const p = path.join(builtinDir, rel);
      return fs.existsSync(p) ? p : null;
    },
    list() {
      const up = uploaded(), names = new Set(up.map((f) => f.name));
      return { files: [...up, ...folder().filter((f) => !names.has(f.name))].sort((a, b) => a.name.localeCompare(b.name)), total: total(), max: MAX_TOTAL };
    },
    async save(rawName, req, { replace = false } = {}) {
      const name = cleanName(rawName);
      const type = UPLOAD_TYPES[name.split('.').pop()];
      const len = Number(req.headers['content-length']);
      if (!Number.isFinite(len) || len <= 0) throw new UserError('empty upload');
      if (len > type.max) throw new UserError(`${name} is ${(len / MB).toFixed(1)} MB: the limit for .${name.split('.').pop()} is ${type.max / MB} MB`);
      const dest = path.join(dir, name);
      if (!replace && fs.existsSync(dest)) throw Object.assign(new UserError(`${name} already exists`), { exists: true });
      const prev = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
      if (total() - prev + len > MAX_TOTAL) throw new UserError(`the library is full (${MAX_TOTAL / MB} MB). Delete some files first`);

      const tmp = path.join(dir, `.upload-${crypto.randomBytes(6).toString('hex')}`);
      let size = 0, head = Buffer.alloc(0);
      const guard = new Transform({
        transform(chunk, _enc, cb) {
          size += chunk.length;
          if (head.length < 16) head = Buffer.concat([head, chunk]).subarray(0, 16);
          cb(size > len || size > type.max ? new UserError('the upload is larger than announced') : null, chunk);
        },
      });
      try {
        await pipeline(req, guard, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o644 }));
        if (size !== len) throw new UserError('the upload was cut off. Try again');
        if (!type.magic(head)) throw new UserError(`${name} isn't a real .${name.split('.').pop()} file`);
        await fs.promises.rename(tmp, dest);
      } catch (e) {
        await fs.promises.rm(tmp, { force: true });
        throw e.userError ? e : new UserError('the upload failed. Try again');
      }
      log(`studio: ${replace && prev ? 'replaced' : 'uploaded'} ${name} (${size >= MB ? `${(size / MB).toFixed(1)} MB` : `${Math.ceil(size / 1024)} KB`})`);
      return { name, size, kind: type.kind, source: 'uploaded' };
    },
    remove(name) {
      if (!CLEAN_RE.test(String(name))) throw new UserError('only uploaded files can be deleted here');
      const p = path.join(dir, name);
      if (!fs.existsSync(p)) throw new UserError(`${name} doesn't exist`);
      fs.rmSync(p);
      log(`studio: deleted ${name}`);
    },
    // Raw theme JSON: 'live' (falls back to the repo's assets/theme.json) or 'draft' (null if none).
    readTheme(which) {
      const files = which === 'draft' ? [path.join(dir, 'theme.draft.json')] : [path.join(dir, 'theme.json'), path.join(builtinDir, 'theme.json')];
      for (const f of files) {
        try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
      }
      return which === 'draft' ? null : {};
    },
    writeTheme(which, obj) {
      const f = path.join(dir, which === 'draft' ? 'theme.draft.json' : 'theme.json');
      const tmp = `${f}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o644 });
      fs.renameSync(tmp, f);
    },
    exists(name) { return Boolean(this.resolve(name)); },
  };
}

// Which parts of a theme use a file: ["red soldier", "blue castle (animation)", ...]
export function usesOf(cfg, name) {
  const out = [];
  if (!cfg) return out;
  for (const t of ['red', 'blue']) {
    for (const [k, u] of Object.entries(cfg[t]?.units ?? {})) {
      if (u?.model === name) out.push(`${t} ${k}`);
      if (u?.anims?.includes(name)) out.push(`${t} ${k} animations`);
    }
    if (cfg[t]?.base?.model === name) out.push(`${t} castle`);
  }
  if (cfg.ground?.texture === name) out.push('ground');
  if (cfg.background === name) out.push('background');
  return out;
}
