import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAuth, parseCookies } from '../server/auth.js';
import { validateDestination, destinationTarget, validateSettingsPatch } from '../server/settings.js';
import { parseIrc } from '../server/chat/twitch.js';
import { addSecret, redact } from '../server/log.js';

const secret = crypto.randomBytes(32).toString('hex');

test('session tokens: valid, tamper-proof, expire, and die when the password changes', () => {
  let t = 1000;
  const auth = createAuth({ password: 'correct horse', secret, maxAgeMs: 60000, now: () => t });
  assert.equal(auth.checkPassword('correct horse'), true);
  assert.equal(auth.checkPassword('wrong'), false);
  assert.equal(auth.checkPassword(undefined), false);
  const tok = auth.issue();
  assert.equal(auth.verify(tok), true);
  assert.equal(auth.verify(tok.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))), false);
  assert.equal(auth.verify(tok.replace(/^v1\.\d+/, `v1.${t + 1e9}`)), false);           // can't extend expiry
  assert.equal(createAuth({ password: 'new password', secret, now: () => t }).verify(tok), false);
  t += 60001;
  assert.equal(auth.verify(tok), false);
  assert.equal(auth.verify('garbage'), false);
});

test('login attempts are rate limited', () => {
  const auth = createAuth({ password: 'pw123456', secret });
  for (let i = 0; i < 10; i++) { assert.equal(auth.allowAttempt(), true); auth.recordFailure(); }
  assert.equal(auth.allowAttempt(), false);
});

test('parseCookies', () => {
  assert.deepEqual(parseCookies('a=1; pt_session=v1.2.x.y'), { a: '1', pt_session: 'v1.2.x.y' });
  assert.deepEqual(parseCookies(undefined), {});
});

test('validateDestination accepts real platform formats and rejects injection', () => {
  const yt = validateDestination({ platform: 'youtube', key: 'abcd-efgh-ijkl-mnop' });
  assert.equal(yt.url, 'rtmp://a.rtmp.youtube.com/live2');
  assert.equal(yt.name, 'YouTube');
  assert.equal(destinationTarget(yt), 'rtmp://a.rtmp.youtube.com/live2/abcd-efgh-ijkl-mnop');
  const ig = validateDestination({ platform: 'instagram', url: 'rtmps://edgetee-upload.example.fbcdn.net:443/rtmp/', key: 'FB-123-0-Ab?s_bl=1&s_sw=0&a=Xy' });
  assert.equal(destinationTarget(ig), 'rtmps://edgetee-upload.example.fbcdn.net:443/rtmp/FB-123-0-Ab?s_bl=1&s_sw=0&a=Xy');
  // Kick shows its URL without a path: the key must become the stream name, not the app name
  const kick = (url) => destinationTarget(validateDestination({ platform: 'kick', url, key: 'sk_us-west-2_abc' }));
  assert.equal(kick('rtmps://fa723fc1b171.global-contribute.live-video.net'), 'rtmps://fa723fc1b171.global-contribute.live-video.net/app/sk_us-west-2_abc');
  assert.equal(kick('rtmps://fa723fc1b171.global-contribute.live-video.net/'), 'rtmps://fa723fc1b171.global-contribute.live-video.net/app/sk_us-west-2_abc');
  assert.equal(kick('rtmps://fa723fc1b171.global-contribute.live-video.net:443/app/'), 'rtmps://fa723fc1b171.global-contribute.live-video.net:443/app/sk_us-west-2_abc');
  assert.equal(destinationTarget({ url: 'rtmp://example.com/live/full-key-in-url', key: '' }), 'rtmp://example.com/live/full-key-in-url');
  const edited = validateDestination({ enabled: false, key: '' }, ig);              // empty key keeps the old one
  assert.equal(edited.key, ig.key);
  assert.equal(edited.enabled, false);
  assert.throws(() => validateDestination({ platform: 'tiktok' }), /URL is required/);
  assert.throws(() => validateDestination({ platform: 'custom', url: 'http://x/y' }));
  assert.throws(() => validateDestination({ platform: 'twitch', key: 'live_1|evil' }));
  assert.throws(() => validateDestination({ platform: 'twitch', key: 'has space' }));
  assert.throws(() => validateDestination({ platform: 'nope' }));
  assert.equal(validateDestination({ platform: 'kick', url: 'rtmps://k.example/app', name: '<b>My Kick</b>' }).name, 'bMy Kickb');
});

test('validateSettingsPatch', () => {
  assert.deepEqual(validateSettingsPatch({ tiktokUsername: '@some.user_1', twitchChannel: '#MyChannel', cooldownSec: '20' }),
    { tiktokUsername: 'some.user_1', twitchChannel: 'mychannel', cooldownSec: 20 });
  assert.throws(() => validateSettingsPatch({ cooldownSec: 1 }));
  assert.throws(() => validateSettingsPatch({ twitchChannel: 'a b' }));
  assert.deepEqual(validateSettingsPatch({ unknown: 1 }), {});
});

test('parseIrc reads Twitch PRIVMSG with tags', () => {
  const m = parseIrc('@badge-info=;display-name=Çağlar;user-id=12345 :caglar!caglar@caglar.tmi.twitch.tv PRIVMSG #chan :!red 2');
  assert.equal(m.command, 'PRIVMSG');
  assert.equal(m.tags['display-name'], 'Çağlar');
  assert.equal(m.tags['user-id'], '12345');
  assert.equal(m.trailing, '!red 2');
  assert.equal(parseIrc('PING :tmi.twitch.tv').command, 'PING');
});

test('redact hides stream keys and RTMP paths', () => {
  addSecret('sk_live_SECRET123');
  assert.equal(redact('key sk_live_SECRET123 here'), 'key *** here');
  assert.equal(redact('[flv @ 0x1] Error opening rtmps://live.example:443/app/another-key'), '[flv @ 0x1] Error opening rtmps://live.example:443/***');
});

test('static allow-list serves assets and loaders, nothing else', async () => {
  const { staticFile, assetPath } = await import('../server/app.js');
  assert.equal(assetPath('/assets/theme.json'), 'theme.json');
  assert.equal(assetPath('/assets/knight.glb'), 'knight.glb');
  assert.equal(assetPath('/assets/models/knight_v2.final.GLB'), 'models/knight_v2.final.GLB');
  assert.equal(staticFile('/vendor/jsm/loaders/GLTFLoader.js'), 'node_modules/three/examples/jsm/loaders/GLTFLoader.js');
  assert.equal(staticFile('/vendor/jsm/controls/OrbitControls.js'), 'node_modules/three/examples/jsm/controls/OrbitControls.js');
  for (const p of ['/assets/../.env', '/assets/..', '/assets/.env', '/assets/a/../../server/index.js', '/assets/notes.txt',
    '/assets/my model.glb', '/assets/x.js', '/assets/.upload-abc', '/assets/theme.json.1a2b.tmp']) {
    assert.equal(assetPath(p), null, p);
  }
  for (const p of ['/vendor/jsm/exporters/GLTFExporter.js', '/vendor/jsm/loaders/../../../package.json',
    '/.env', '/server/index.js', '/data/settings.json', '/assets/knight.glb']) {
    assert.equal(staticFile(p), null, p);
  }
});

test('theme is validated with safe fallbacks', async () => {
  const { parseTheme, DEFAULTS } = await import('../src/theme.js');
  const ok = parseTheme({
    red: { color: '#00FF00', unit: { model: 'knight.glb', anims: ['pack.glb'], scale: 2, clips: { walk: 'Armature|Walk' } } },
    _note: 'comments are fine',
  });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.cfg.red.units.soldier.model, 'knight.glb');
  assert.deepEqual(ok.cfg.red.units.soldier.anims, ['pack.glb']);
  assert.equal(ok.cfg.red.color, '#00ff00');
  assert.equal(ok.cfg.red.units.soldier.scale, 2);
  assert.equal(ok.cfg.red.units.soldier.clips.walk, 'Armature|Walk');
  assert.equal(ok.cfg.red.units.soldier.clips.idle, DEFAULTS.red.units.soldier.clips.idle);
  assert.equal(ok.cfg.blue.color, DEFAULTS.blue.color);
  assert.equal(ok.cfg.blue.units.soldier.scale, 1);                            // teams don't share settings objects
  ok.cfg.blue.units.soldier.anims.push('x.glb');
  assert.deepEqual(DEFAULTS.blue.units.soldier.anims, []);
  assert.deepEqual(ok.cfg.blue.units.archer.anims, []);                // nor do unit types
  assert.equal(ok.cfg.red.units.giant.model, '');                      // an old file's "unit" is the soldier only

  const bad = parseTheme({
    red: { unit: { model: '../server/x.glb', anims: ['ok.glb', 'bad name.glb', 'photo.png'], scale: '3', tint: 7, turn: -90 }, base: { model: 'my castle.glb' }, color: 'red' },
    blue: { unit: 'knight.glb', base: { model: 'photo.png' } },
    ground: { texture: 'grass.glb', repeat: 999 }, effects: 'none', colour: 1,
  });
  assert.equal(bad.cfg.red.units.soldier.model, '');
  assert.deepEqual(bad.cfg.red.units.soldier.anims, ['ok.glb']);
  assert.equal(bad.cfg.red.units.soldier.scale, 1);
  assert.equal(bad.cfg.red.units.soldier.tint, 1);
  assert.equal(bad.cfg.red.units.soldier.turn, 270);
  assert.equal(bad.cfg.red.base.model, '');
  assert.equal(bad.cfg.red.color, DEFAULTS.red.color);
  assert.equal(bad.cfg.blue.units.soldier.model, '');
  assert.equal(bad.cfg.blue.base.model, '');
  assert.equal(bad.cfg.ground.texture, '');
  assert.equal(bad.cfg.ground.repeat, 50);
  assert.equal(bad.cfg.effects.particles, true);
  for (const word of ['red.units.soldier.model', 'anims[1]', 'anims[2]', 'red.units.soldier.scale', 'red.base.model', 'red.color', 'blue.unit', 'blue.base.model', 'ground.texture', 'effects', 'colour']) {
    assert.ok(bad.errors.some((e) => e.includes(word)), `no error about ${word}: ${bad.errors.join(' | ')}`);
  }
  assert.equal(parseTheme({ background: 'sky.jpg' }).cfg.background, 'sky.jpg');
  assert.equal(parseTheme(null).errors.length, 0);
});

test('animation names: exact match first, then words', async () => {
  const { findClip } = await import('../src/theme.js');
  const c = (name, fit = 1) => ({ clip: { name }, name, fit, duration: 1 });
  const pool = [c('Armature|Idle'), c('Walk_Slow'), c('Walk'), c('Run'), c('Sword_Attack'), c('Death', 0)];
  assert.equal(findClip(pool, 'Walk').name, 'Walk');                 // exact beats the earlier partial match
  assert.equal(findClip(pool, 'walk').name, 'Walk');
  assert.equal(findClip(pool, 'Armature|Idle').name, 'Armature|Idle');   // a name with | is taken literally
  assert.equal(findClip(pool, 'attack|punch').name, 'Sword_Attack');
  assert.equal(findClip(pool, 'death|die'), null);                   // clip for another skeleton is skipped
  assert.equal(findClip(pool, ''), null);
  assert.equal(findClip(pool, 'Run('), null);                        // a broken pattern is plain text, not a crash
  assert.equal(findClip([c('Jump (2)')], 'Jump (2').name, 'Jump (2)');

  const { DEFAULTS } = await import('../src/theme.js');
  const win = DEFAULTS.red.units.soldier.clips.win;                           // the automatic win pick
  assert.equal(findClip([c('Sword_Swing'), c('Anim_Win')], win).name, 'Anim_Win');   // "Swing" is not a win
  assert.equal(findClip([c('Victory_Pose')], win).name, 'Victory_Pose');
  assert.equal(findClip([c('Win')], win).name, 'Win');
  assert.equal(findClip([c('Swing'), c('Twin_Strike')], win), null);
});

test('asset library: clean names, checked uploads, limits, themes', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { Readable } = await import('node:stream');
  const { createAssetStore, cleanName, usesOf } = await import('../server/assets.js');

  assert.equal(cleanName('Knight Golden (1).GLB'), 'knight-golden-1.glb');
  assert.equal(cleanName('Çimen_Doku.JPEG'), 'cimen_doku.jpg');
  assert.equal(cleanName('../../etc/passwd.png'), 'etc-passwd.png');
  assert.throws(() => cleanName('script.js'), /aren't supported/);
  assert.throws(() => cleanName('model.gltf'), /aren't supported/);
  assert.throws(() => cleanName('noext'), /extension/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-assets-'));
  const builtin = path.join(tmp, 'builtin'), dir = path.join(tmp, 'data');
  fs.mkdirSync(path.join(builtin, 'pack'), { recursive: true });
  fs.writeFileSync(path.join(builtin, 'theme.json'), '{"background":"#000000"}');
  fs.writeFileSync(path.join(builtin, 'pack', 'tree.glb'), 'glTF....');
  fs.writeFileSync(path.join(builtin, 'notes.txt'), 'x');
  const store = createAssetStore({ dir, builtinDir: builtin });
  const req = (buf, len = buf.length) => Object.assign(Readable.from([buf]), { headers: { 'content-length': String(len) } });
  const glb = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(60)]);

  const saved = await store.save('My Knight.glb', req(glb));
  assert.deepEqual([saved.name, saved.kind], ['my-knight.glb', 'model']);
  await assert.rejects(store.save('my-knight.glb', req(glb)), /already exists/);
  await store.save('my-knight.glb', req(glb), { replace: true });
  await assert.rejects(store.save('fake.png', req(glb)), /isn't a real \.png/);
  await assert.rejects(store.save('huge.glb', req(glb, 41 * 1024 * 1024)), /limit/);
  await assert.rejects(store.save('short.glb', req(glb, glb.length + 10)), /cut off/);
  await assert.rejects(store.save('long.glb', req(glb, 8)), /larger than announced/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['my-knight.glb']);   // no temp files left behind

  const names = store.list().files.map((f) => `${f.name}:${f.source}`);
  assert.deepEqual(names, ['my-knight.glb:uploaded', 'pack/tree.glb:folder']);
  assert.equal(store.resolve('my-knight.glb'), path.join(dir, 'my-knight.glb'));
  assert.equal(store.resolve('pack/tree.glb'), path.join(builtin, 'pack', 'tree.glb'));
  assert.equal(store.resolve('missing.glb'), null);

  assert.deepEqual(store.readTheme('live'), { background: '#000000' });   // falls back to the folder's theme
  assert.equal(store.readTheme('draft'), null);
  store.writeTheme('live', { background: '#111111' });
  assert.deepEqual(store.readTheme('live'), { background: '#111111' });
  assert.equal(store.resolve('theme.json'), path.join(dir, 'theme.json'));

  assert.throws(() => store.remove('../settings.json'), /only uploaded/);
  assert.throws(() => store.remove('pack/tree.glb'), /only uploaded/);
  store.remove('my-knight.glb');
  assert.equal(store.resolve('my-knight.glb'), null);

  const { parseTheme } = await import('../src/theme.js');
  const cfg = parseTheme({ red: { units: { soldier: { model: 'a.glb', anims: ['b.glb'] }, giant: { model: 'a.glb' } } }, blue: { base: { model: 'a.glb' } }, ground: { texture: 'g.png' } }).cfg;
  assert.deepEqual(usesOf(cfg, 'a.glb'), ['red soldier', 'red giant', 'blue castle']);
  assert.deepEqual(usesOf(cfg, 'b.glb'), ['red soldier animations']);
  assert.deepEqual(usesOf(cfg, 'g.png'), ['ground']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('graphics: GPU or CPU from the WebGL renderer string', async () => {
  const { describeGl } = await import('../server/renderer.js');
  assert.deepEqual(describeGl('ANGLE (Microsoft Corporation, D3D12 (NVIDIA GeForce GTX 1650), OpenGL ES 3.1)'), { gpu: true, name: 'NVIDIA GeForce GTX 1650' });
  assert.deepEqual(describeGl('ANGLE (Intel, Intel(R) UHD Graphics (0x00009BA4) Direct3D11 vs_5_0 ps_5_0, D3D11)'), { gpu: true, name: 'Intel(R) UHD Graphics' });
  assert.equal(describeGl('ANGLE (Mesa/X.org, llvmpipe (LLVM 15.0.6 256 bits), OpenGL ES 3.2)').gpu, false);
  assert.equal(describeGl('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)').gpu, false);
  assert.deepEqual(describeGl('unknown'), { gpu: false, name: 'unknown' });
});

test('win animation: plays from its start when the round is won, built-in hop otherwise', async () => {
  const { unitPose, CHEER } = await import('../src/pose.js');
  const o = {};
  const model = { rest: 0, speed: 1, deathSecs: 0.6, clips: { idle: { start: 0, count: 4, duration: 1 }, win: { start: 10, count: 8, duration: 2 } } };
  assert.equal(unitPose(model, CHEER, 123.4, 0, 0, o).frame, 10);             // first win pose right at the win
  assert.equal(unitPose(model, CHEER, 123.4, 1, 0, o).frame, 14);             // halfway through after 1 s
  assert.equal(unitPose(model, CHEER, 123.4, 2.1, 0, o).frame, 10);           // then loops
  assert.equal(o.y, 0);                                                        // the clip moves, no extra hop
  model.clips.win = null;
  unitPose(model, CHEER, 0.2, 0, 0, o);
  assert.ok(o.y > 0 && o.frame < 4);                                          // built-in: hops on the idle loop
});
