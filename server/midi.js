// Pioneer DDJ-FLX4 deck detection from its MIDI output, no dependencies.
// The DJ console reads the controller with Web MIDI (Chrome on the Mac), or bridge/flx4_midi.py does,
// and forwards raw 3 byte messages here. Rekordbox keeps working: macOS lets several apps read the same MIDI input.
//
// Message numbers are from the Mixxx DDJ-FLX4 mapping (res/controllers/Pioneer-DDJ-FLX4.midi.xml):
//   LOAD deck 1 / 2      note on, status 0x96, note 0x46 / 0x47
//   PLAY/PAUSE deck 1/2  note on, status 0x90 / 0x91, note 0x0B
//   Channel fader 1/2    CC, status 0xB0 / 0xB1, CC 0x13 (MSB, 0-127)
//   Crossfader           CC, status 0xB6, CC 0x1F (MSB, 0 = full left)

export const FLX4 = {
  load: { status: 0x96, notes: { 0x46: 1, 0x47: 2 } },
  play: { notes: 0x0b, status: { 0x90: 1, 0x91: 2 } },
  fader: { cc: 0x13, status: { 0xb0: 1, 0xb1: 2 } },
  xfader: { status: 0xb6, cc: 0x1f },
};

/**
 * Works out which deck the room can hear from the controller's buttons and faders.
 * onLoad(deck) when a LOAD button is pressed; onLive(deck) once one deck alone has been audible for holdMs.
 * Play state is a guess (each press toggles it, loading resets it), so faders do most of the work.
 */
export class DeckDetector {
  constructor({ onLoad, onLive, holdMs = 2000, now = () => Date.now() }) {
    this.onLoad = onLoad;
    this.onLive = onLive;
    this.holdMs = holdMs;
    this.now = now;
    this.playing = { 1: false, 2: false };
    this.fader = { 1: null, 2: null }; // null until the fader moves: assume up
    this.xf = null; // null until the crossfader moves: assume centre
    this.live = null;
    this.candidate = null;
    this.candidateSince = 0;
    this.lastAt = null;
    this.timer = null;
  }

  /** Feed one MIDI message: [status, data1, data2]. Returns what it meant, for logs and tests. */
  handle(msg) {
    const [status, d1, d2] = msg.map(Number);
    if (!Number.isFinite(status)) return null;
    this.lastAt = this.now();
    let what = null;
    if (status === FLX4.load.status && FLX4.load.notes[d1] && d2 > 0) {
      const deck = FLX4.load.notes[d1];
      this.playing[deck] = false;
      if (this.live === deck) this.live = null;
      this.onLoad?.(deck);
      what = { load: deck };
    } else if (FLX4.play.status[status] && d1 === FLX4.play.notes && d2 > 0) {
      const deck = FLX4.play.status[status];
      this.playing[deck] = !this.playing[deck];
      what = { play: deck, playing: this.playing[deck] };
    } else if (FLX4.fader.status[status] && d1 === FLX4.fader.cc) {
      this.fader[FLX4.fader.status[status]] = d2 / 127;
      what = { fader: FLX4.fader.status[status], value: d2 / 127 };
    } else if (status === FLX4.xfader.status && d1 === FLX4.xfader.cc) {
      this.xf = d2 / 127;
      what = { xfader: d2 / 127 };
    }
    if (what && !what.load) this.evaluate();
    return what;
  }

  /** How loud deck n is in the mix, 0..1 (fader times crossfader curve). */
  gain(n) {
    const f = this.fader[n] ?? 1;
    const x = this.xf ?? 0.5;
    const side = n === 1 ? Math.min(1, (1 - x) * 2) : Math.min(1, x * 2);
    return f * side;
  }

  audible(n) {
    return this.playing[n] && this.gain(n) > 0.25;
  }

  evaluate() {
    const a1 = this.audible(1);
    const a2 = this.audible(2);
    const only = a1 && !a2 ? 1 : a2 && !a1 ? 2 : null;
    clearTimeout(this.timer);
    if (!only || only === this.live) {
      this.candidate = null;
      return;
    }
    if (this.candidate !== only) {
      this.candidate = only;
      this.candidateSince = this.now();
    }
    const left = this.holdMs - (this.now() - this.candidateSince);
    if (left <= 0) {
      this.live = only;
      this.candidate = null;
      this.onLive?.(only);
    } else {
      this.timer = setTimeout(() => this.evaluate(), left + 5);
    }
  }

  status() {
    return { lastAt: this.lastAt, playing: { ...this.playing }, gain: { 1: Math.round(this.gain(1) * 100) / 100, 2: Math.round(this.gain(2) * 100) / 100 }, live: this.live };
  }

  close() {
    clearTimeout(this.timer);
  }
}
