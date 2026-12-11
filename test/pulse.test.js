import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Pulse } from '../server/pulse.js';
import { createApp } from '../server/index.js';

test('pulse follows Rekordbox beats, tempo and phrases', () => {
  const p = new Pulse();
  let beats = 0;
  p.on((k) => { if (k === 'beat') beats += 1; });
  p.osc({ address: '/master/bpm/current', args: [128] });
  p.osc({ address: '/master/beat/trigger/1.0', args: [1] });
  assert.equal(beats, 1);
  p.osc({ address: '/master/beat/trigger/1', args: [1] }); // same beat twice: ignored
  assert.equal(beats, 1);
  p.osc({ address: '/master/phrase/current', args: ['Chorus'] });
  const s = p.state(100);
  assert.equal(s.source, 'rekordbox');
  assert.equal(s.bpm, 128);
  assert.equal(s.phrase, 'Chorus');
  // Audio onsets never override a live Rekordbox grid
  p.beatAt = Date.now() - 10000;
  p.audio({ bass: 0.9, onset: true });
  assert.ok(Date.now() - p.beatAt > 9000);
  // Deck 1 messages and other subdivisions do not drive the visuals
  p.osc({ address: '/1/beat/trigger/1', args: [1] });
  p.osc({ address: '/master/beat/trigger/4', args: [1] });
  assert.equal(beats, 1);
});

test('pulse subdiv ramp wraps count as beats; audio alone falls back sensibly', () => {
  const p = new Pulse();
  let beats = 0;
  p.on((k) => { if (k === 'beat') beats += 1; });
  for (const v of [0.2, 0.6, 0.95]) p.osc({ address: '/master/beat/subdiv/1', args: [v] });
  p.osc({ address: '/master/beat/subdiv/1', args: [0.05] });
  assert.equal(beats, 1);

  const q = new Pulse();
  assert.equal(q.state(124).source, 'tempo');
  assert.equal(q.state(124).bpm, 124);
  q.audio({ bass: 2, mid: 0.4, high: -1, level: 0.5, onset: true });
  const s = q.state(124);
  assert.equal(s.source, 'audio');
  assert.deepEqual(s.level, { bass: 1, mid: 0.4, high: 0, level: 0.5 });
  assert.ok(s.beatAt);
});

test('http: /pulse streams visuals settings and DJ audio levels', async () => {
  const app = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'crowddj-')), port: 0 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ctl = new AbortController();
  try {
    const login = await fetch(`${base}/api/dj/login`, { method: 'POST', body: JSON.stringify({ pin: app.store.settings.pin }) });
    const dj = login.headers.get('set-cookie').split(';')[0];
    const set = await (await fetch(`${base}/api/dj/settings`, { method: 'POST', headers: { cookie: dj }, body: JSON.stringify({ visuals: { mode: 'full', style: 'nope', intensity: 3 } }) })).json();
    assert.equal(set.ok, true);
    assert.deepEqual(app.store.settings.visuals, { mode: 'full', style: 'kaleido', intensity: 1 });
    assert.equal((await fetch(`${base}/api/dj/pulse`, { method: 'POST', body: '{}' })).status, 401);
    await fetch(`${base}/api/dj/pulse`, { method: 'POST', headers: { cookie: dj }, body: JSON.stringify({ bass: 0.8, mid: 0.2, high: 0.1, level: 0.4 }) });
    const res = await fetch(`${base}/pulse`, { signal: ctl.signal });
    const reader = res.body.getReader();
    let text = '';
    while (!text.includes('\n\n{') && !/data: .*\n\n/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
    const msg = JSON.parse(text.match(/data: (.*)\n\n/)[1]);
    assert.equal(msg.visuals.mode, 'full');
    assert.equal(msg.source, 'audio');
    assert.equal(msg.level.bass, 0.8);
  } finally {
    ctl.abort();
    app.close();
  }
});
