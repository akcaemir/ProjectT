import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, sanitizeName, Cooldown, SpawnQueue, LikeCounter, TeamMemory } from '../server/commands.js';
import { validateCommands } from '../server/settings.js';
import { buildFfmpegArgs } from '../server/streamer.js';
import { DEFAULT_COMMANDS } from '../src/units.js';

test('parseCommand: !red / !blue, configured words, team before or after, old counts ignored', () => {
  const words = ['archer', 'giant'];
  assert.deepEqual(parseCommand('!red', words), { team: 0, word: '' });
  assert.deepEqual(parseCommand('  !BLUE 3 ', words), { team: 1, word: '' });          // "!blue 3" from the old rules
  assert.deepEqual(parseCommand('!red archer', words), { team: 0, word: 'archer' });
  assert.deepEqual(parseCommand('!Giant blue', words), { team: 1, word: 'giant' });
  assert.deepEqual(parseCommand('!archer', words), { team: null, word: 'archer' });   // the server picks the team
  assert.deepEqual(parseCommand('!red archer 2', words), { team: 0, word: 'archer' });
  for (const bad of ['red', '!green', '!red now', '!red knight', '!archer green', '!red archer giant', '! red', '', null, undefined, '!red\n!blue']) {
    assert.equal(parseCommand(bad, words), null, String(bad));
  }
});

test('TeamMemory remembers the last team and stays bounded', () => {
  const m = new TeamMemory(2);
  m.set('a', 0); m.set('b', 1); m.set('a', 1); m.set('c', 0);
  assert.equal(m.get('a'), 1);
  assert.equal(m.get('b'), undefined);                                                   // oldest dropped
  assert.equal(m.map.size, 2);
});

test('validateCommands checks words, unit types and counts', () => {
  assert.deepEqual(validateCommands(DEFAULT_COMMANDS), DEFAULT_COMMANDS);
  assert.deepEqual(validateCommands([{ word: '', unit: 'knight', count: '2' }, { word: '!TANK', unit: 'giant', count: 1 }]),
    [{ word: '', unit: 'knight', count: 2 }, { word: 'tank', unit: 'giant', count: 1 }]);
  const bad = [
    [], [{ word: 'x1', unit: 'soldier', count: 1 }],                                       // empty / first row has a word
    [{ word: '', unit: 'soldier', count: 1 }, { word: 'red', unit: 'archer', count: 1 }],
    [{ word: '', unit: 'soldier', count: 1 }, { word: 'aa', unit: 'archer', count: 1 }, { word: 'aa', unit: 'giant', count: 1 }],
    [{ word: '', unit: 'dragon', count: 1 }], [{ word: '', unit: 'soldier', count: 11 }], [{ word: '', unit: 'soldier', count: 0 }],
    [{ word: '', unit: 'soldier', count: 1 }, { word: 'two words', unit: 'archer', count: 1 }],
    [{ word: '', unit: 'toString', count: 1 }],
  ];
  for (const b of bad) assert.throws(() => validateCommands(b), undefined, JSON.stringify(b));
});

test('sanitizeName strips markup and caps length', () => {
  assert.equal(sanitizeName('<img src=x onerror=1>'), 'img srcx onerror');
  assert.equal(sanitizeName('a'.repeat(50)).length, 16);
  assert.equal(sanitizeName(undefined), '');
  assert.equal(sanitizeName('Çağlar_01'), 'Çağlar_01');
});

test('Cooldown blocks repeats until the window passes', () => {
  let t = 0;
  const c = new Cooldown(15000, () => t);
  assert.equal(c.try('u1'), true);
  assert.equal(c.try('u1'), false);
  assert.equal(c.try('u2'), true);
  t = 15000;
  assert.equal(c.try('u1'), true);
});

test('SpawnQueue is FIFO and bounded', () => {
  const q = new SpawnQueue(2);
  assert.equal(q.push(1), true); assert.equal(q.push(2), true); assert.equal(q.push(3), false);
  assert.equal(q.shift(), 1); assert.equal(q.shift(), 2); assert.equal(q.shift(), undefined);
});

test('LikeCounter reports crossed thresholds and ignores junk', () => {
  const l = new LikeCounter(100);
  assert.equal(l.add(60), 0); assert.equal(l.add(60), 1); assert.equal(l.add(250), 2);
  assert.equal(l.add(-5), 0); assert.equal(l.add(NaN), 0);
});

test('buildFfmpegArgs validates input and never uses a shell string', () => {
  const out = { kind: 'file', path: 'out/t.mp4', seconds: 10 };
  assert.ok(Array.isArray(buildFfmpegArgs({ output: out })));
  assert.throws(() => buildFfmpegArgs({ encoder: 'rm -rf', output: out }));
  assert.throws(() => buildFfmpegArgs({ bitrate: '2500k; ls', output: out }));
});

test('buildFfmpegArgs fans out to several platforms with one tee output', () => {
  const targets = ['rtmp://a.rtmp.youtube.com/live2/yt-key', 'rtmps://ig.example:443/rtmp/IG?s_bl=1&a=b'];
  const args = buildFfmpegArgs({ output: { kind: 'rtmp', targets } });
  assert.equal(args[args.indexOf('-f', args.indexOf('+global_header')) + 1], 'tee');
  assert.equal(args.at(-1), '[f=flv:onfail=ignore]rtmp://a.rtmp.youtube.com/live2/yt-key|[f=flv:onfail=ignore]rtmps://ig.example:443/rtmp/IG?s_bl=1&a=b');
  assert.throws(() => buildFfmpegArgs({ output: { kind: 'rtmp', targets: [] } }));
  assert.throws(() => buildFfmpegArgs({ output: { kind: 'rtmp', targets: ['rtmp://x/app/key|evil.mp4'] } }));
  assert.throws(() => buildFfmpegArgs({ output: { kind: 'rtmp', targets: ['file:/etc/passwd'] } }));
});
