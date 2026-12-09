import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKey, keyLabel, shiftKey, keyFit, transition, rank, findBridge, targetBpm, defaultCurve, bestVariant } from '../server/engine.js';

test('parses Camelot, Open Key and musical notation', () => {
  assert.equal(keyLabel(parseKey('8A')), '8A');
  assert.equal(keyLabel(parseKey('08b')), '8B');
  assert.equal(keyLabel(parseKey('Am')), '8A');
  assert.equal(keyLabel(parseKey('C')), '8B');
  assert.equal(keyLabel(parseKey('F#m')), '11A');
  assert.equal(keyLabel(parseKey('Abm')), '1A');
  assert.equal(keyLabel(parseKey('Bb')), '6B');
  assert.equal(keyLabel(parseKey('E♭m')), '2A');
  assert.equal(keyLabel(parseKey('1m')), '8A'); // Open Key
  assert.equal(keyLabel(parseKey('1d')), '8B');
  assert.equal(parseKey(''), null);
  assert.equal(parseKey('13A'), null);
  assert.equal(parseKey('H'), null);
});

test('one semitone up is +7 on the wheel', () => {
  assert.equal(keyLabel(shiftKey(parseKey('8A'), 1)), '3A'); // Am -> Bbm
  assert.equal(keyLabel(shiftKey(parseKey('8A'), -1)), '1A'); // Am -> Abm
  assert.equal(keyLabel(shiftKey(parseKey('8A'), 12)), '8A');
});

test('key fit scores the standard Camelot moves', () => {
  const k = parseKey;
  assert.equal(keyFit(k('8A'), k('8A')).score, 1);
  assert.equal(keyFit(k('8A'), k('9A')).score, 0.9);
  assert.equal(keyFit(k('8A'), k('7A')).score, 0.9);
  assert.equal(keyFit(k('12A'), k('1A')).score, 0.9); // wraps round
  assert.equal(keyFit(k('8A'), k('8B')).score, 0.85);
  assert.equal(keyFit(k('8A'), k('10A')).score, 0.55);
  assert.equal(keyFit(k('8A'), k('3A')).score, 0);
  assert.equal(keyFit(null, k('3A')).score, 0.5);
});

test('tempo curve rises, plateaus and eases', () => {
  const c = defaultCurve({ startBpm: 112, peakBpm: 126, endBpm: 124 });
  assert.equal(targetBpm(c, 0), 112);
  assert.equal(targetBpm(c, 0.8), 126);
  assert.equal(targetBpm(c, 1), 124);
  assert.ok(targetBpm(c, 0.3) > 112 && targetBpm(c, 0.3) < 126);
  assert.equal(targetBpm(c, 2), 124); // clamps after the end
});

test('half and double time are considered', () => {
  assert.equal(bestVariant(87, 172), 174);
  assert.equal(bestVariant(174, 88), 87);
});

test('transition respects max pitch and key lock', () => {
  const cur = { id: 'a', bpm: 124, key: '8A' };
  assert.equal(transition(cur, { id: 'b', bpm: 126, key: '9A' }).ok, true);
  assert.equal(transition(cur, { id: 'b', bpm: 140, key: '8A' }).ok, false); // too far in tempo
  assert.equal(transition(cur, { id: 'b', bpm: 125, key: '3A' }).ok, false); // key clash
  // Without key lock, pitching 7 % down moves the key, which can create a clash
  const t = transition({ id: 'a', bpm: 120, key: '8A' }, { id: 'b', bpm: 128, key: '8A' }, { keyLock: false, maxPitch: 0.08 });
  assert.equal(keyLabel(t.effKey), '1A'); // pitched down a semitone: Am becomes Abm
  assert.equal(t.ok, false); // 8A -> 1A clashes, which is why key lock matters
  assert.equal(transition({ id: 'a', bpm: 120, key: '8A' }, { id: 'b', bpm: 128, key: '8A' }, { keyLock: true, maxPitch: 0.08 }).ok, true);
});

test('ranking puts voted, mixable, on-tempo tracks first', () => {
  const current = { id: 'now', bpm: 124, key: '8A', playBpm: 124, playKey: '8A' };
  const cands = [
    { id: 'clash', bpm: 124, key: '3A', artist: 'X' },
    { id: 'good', bpm: 125, key: '9A', artist: 'Y' },
    { id: 'voted', bpm: 124, key: '8A', artist: 'Z' },
  ];
  const votes = new Map([['voted', 5], ['clash', 9]]);
  const r = rank(cands, { current, target: 124, votes, opts: {} });
  assert.equal(r[0].track.id, 'voted');
  assert.equal(r[r.length - 1].track.id, 'clash');
  assert.equal(r[r.length - 1].mixable, false);
});

test('finds a bridge track between incompatible keys', () => {
  const current = { id: 'now', bpm: 124, key: '8A' };
  const goal = { id: 'goal', bpm: 124, key: '10A' }; // +2 is allowed directly, use 11A to force a bridge
  goal.key = '11A';
  const pool = [{ id: 'x', bpm: 124, key: '3A' }, { id: 'bridge', bpm: 124, key: '9A' }, { id: 'b2', bpm: 124, key: '10A' }];
  const b = findBridge(current, goal, pool);
  assert.ok(b);
  assert.ok(['bridge', 'b2'].includes(b.id)); // 8A -> 9A -> 11A or 8A -> 10A -> 11A
});

test('tracks without BPM are never promised as a clean mix', () => {
  const t = transition({ id: 'a', bpm: 124, key: '8A' }, { id: 'b', bpm: null, key: '8A' });
  assert.equal(t.ok, false);
  assert.equal(t.unknownTempo, true);
});

test('tracks far ahead of the tempo curve wait their turn', () => {
  const current = { id: 'now', bpm: 120, key: '8A' };
  const r = rank([{ id: 'fast', bpm: 126, key: '8A' }, { id: 'ok', bpm: 121, key: '9A' }], { current, target: 120, votes: new Map([['fast', 10]]), opts: { maxAhead: 5 } });
  const fast = r.find((x) => x.track.id === 'fast');
  assert.equal(fast.mixable, false);
  assert.equal(fast.pace, 'too fast for now');
  assert.equal(r[0].track.id, 'ok');
});

test('a genre change allows a tempo jump and flags a cut', () => {
  const current = { id: 'now', bpm: 125, key: '6A' };
  const r = rank([{ id: 'dnb', bpm: 174, key: '6A' }], { current, target: 172, votes: new Map(), opts: {}, genreJump: true });
  assert.equal(r[0].mixable, true);
  assert.match(r[0].reasons, /plan a cut/);
});
