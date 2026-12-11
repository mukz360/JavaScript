// Live beat feed for the TV visuals.
// Beats and tempo come from rkbx_link (Rekordbox master deck) when it is running; sound levels
// come from the DJ console on the Mac, which listens to an audio input. Without either, the TV
// free-runs at the playing track's BPM.

const OSC_FRESH_MS = 5000;
const AUDIO_FRESH_MS = 1500;

export class Pulse {
  constructor() {
    this.bpm = null; // live master tempo from Rekordbox
    this.beatAt = null; // server time of the last beat
    this.beatSource = null; // 'rekordbox' | 'audio'
    this.oscAt = 0;
    this.phrase = '';
    this.level = { bass: 0, mid: 0, high: 0, level: 0 };
    this.levelAt = 0;
    this.listeners = new Set();
    this.lastSubdiv = null;
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(kind) {
    for (const fn of this.listeners) fn(kind);
  }

  beat(source, at = Date.now()) {
    // Audio beat guesses never override Rekordbox's grid while it is live
    if (source === 'audio' && at - this.oscAt < OSC_FRESH_MS) return false;
    const period = 60000 / (this.bpm || 120);
    if (this.beatAt && at - this.beatAt < period * 0.45) return false; // same beat reported twice
    this.beatAt = at;
    this.beatSource = source;
    this.emit('beat');
    return true;
  }

  /** One message from rkbx_link. Only the master deck drives the visuals. */
  osc({ address, args }) {
    const m = address.match(/^\/master\/(bpm\/current|beat\/trigger\/[\d.]+|beat\/subdiv\/[\d.]+|phrase\/current)$/);
    if (!m) return;
    const v = args[0];
    const now = Date.now();
    this.oscAt = now;
    if (m[1] === 'bpm/current') {
      if (typeof v === 'number' && v > 40 && v < 250) this.bpm = Math.round(v * 100) / 100;
    } else if (m[1].startsWith('beat/trigger/')) {
      if (parseFloat(m[1].slice(13)) === 1) this.beat('rekordbox', now);
    } else if (m[1].startsWith('beat/subdiv/')) {
      if (parseFloat(m[1].slice(12)) !== 1 || typeof v !== 'number') return;
      // 0..1 ramp each beat: a wrap back towards 0 is a beat
      if (this.lastSubdiv !== null && v + 0.5 < this.lastSubdiv) this.beat('rekordbox', now);
      this.lastSubdiv = v;
    } else if (m[1] === 'phrase/current') {
      const p = String(v ?? '');
      if (p !== this.phrase) {
        this.phrase = p;
        this.emit('phrase');
      }
    }
  }

  /** Sound levels (0..1) from the DJ console's audio input, about 25 times a second. */
  audio({ bass, mid, high, level, onset }) {
    const c = (x) => Math.max(0, Math.min(1, Number(x) || 0));
    this.level = { bass: c(bass), mid: c(mid), high: c(high), level: c(level) };
    this.levelAt = Date.now();
    if (onset) this.beat('audio', this.levelAt);
    this.emit('audio');
  }

  /** What the TV needs. fallbackBpm is the playing track's tempo. */
  state(fallbackBpm) {
    const now = Date.now();
    const osc = now - this.oscAt < OSC_FRESH_MS;
    const audio = now - this.levelAt < AUDIO_FRESH_MS;
    return {
      now,
      bpm: (osc && this.bpm) || fallbackBpm || 120,
      beatAt: this.beatAt,
      source: osc ? 'rekordbox' : audio ? 'audio' : 'tempo',
      phrase: osc ? this.phrase : '',
      level: audio ? this.level : null,
    };
  }
}
