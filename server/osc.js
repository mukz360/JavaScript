// Minimal OSC (Open Sound Control) receiver over UDP, no dependencies.
// Used to read Rekordbox deck info sent by rkbx_link (https://github.com/grufkork/rkbx_link):
//   /1/track/title, /1/track/artist, /2/track/title, ..., /master/track/title, /1/bpm/original ...

import dgram from 'node:dgram';

function readString(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end++;
  const s = buf.toString('utf8', off, end);
  return [s, (end + 4) & ~3];
}

/** Parse one OSC packet (message or bundle) into a list of { address, args }. */
export function parseOsc(buf) {
  const out = [];
  if (buf.length >= 8 && buf.toString('ascii', 0, 7) === '#bundle') {
    let off = 16; // "#bundle\0" + 8 byte timetag
    while (off + 4 <= buf.length) {
      const size = buf.readInt32BE(off);
      off += 4;
      if (size <= 0 || off + size > buf.length) break;
      out.push(...parseOsc(buf.subarray(off, off + size)));
      off += size;
    }
    return out;
  }
  let [address, off] = readString(buf, 0);
  if (!address.startsWith('/')) return out;
  let tags = ',';
  if (off < buf.length && buf[off] === 0x2c) [tags, off] = readString(buf, off);
  const args = [];
  for (const t of tags.slice(1)) {
    if (t === 's') {
      let s;
      [s, off] = readString(buf, off);
      args.push(s);
    } else if (t === 'f') {
      args.push(buf.readFloatBE(off));
      off += 4;
    } else if (t === 'i') {
      args.push(buf.readInt32BE(off));
      off += 4;
    } else if (t === 'd') {
      args.push(buf.readDoubleBE(off));
      off += 8;
    } else if (t === 'T') args.push(true);
    else if (t === 'F') args.push(false);
    else break; // unknown type: stop rather than misread
  }
  out.push({ address, args });
  return out;
}

/** Build an OSC message (used by tests). */
export function encodeOsc(address, ...args) {
  const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) || 4)]);
  const str = (s) => pad(Buffer.from(s, 'utf8'));
  const parts = [str(address), str(',' + args.map((a) => (typeof a === 'string' ? 's' : 'f')).join(''))];
  for (const a of args) {
    if (typeof a === 'string') parts.push(str(a));
    else {
      const b = Buffer.alloc(4);
      b.writeFloatBE(a);
      parts.push(b);
    }
  }
  return Buffer.concat(parts);
}

/**
 * Follow deck state from rkbx_link's OSC stream and report changes once titles settle.
 * onDeck(n, { title, artist, bpm }) when deck n loads a new track; onMaster({ title, artist }) when the master changes.
 */
export class DeckFollower {
  constructor({ onDeck, onMaster, settleMs = 400 }) {
    this.onDeck = onDeck;
    this.onMaster = onMaster;
    this.settleMs = settleMs;
    this.state = {};
    this.reported = {};
    this.timers = {};
  }

  handle({ address, args }) {
    const m = address.match(/^\/(master|\d)\/(track\/title|track\/artist|bpm\/original)$/);
    if (!m) return;
    const deck = m[1];
    const s = (this.state[deck] ||= { title: '', artist: '', bpm: null });
    if (m[2] === 'track/title') s.title = String(args[0] ?? '');
    else if (m[2] === 'track/artist') s.artist = String(args[0] ?? '');
    else if (typeof args[0] === 'number' && args[0] > 0) s.bpm = Math.round(args[0] * 100) / 100;
    if (m[2] === 'bpm/original') return; // BPM alone never signals a new track
    clearTimeout(this.timers[deck]);
    this.timers[deck] = setTimeout(() => this.settle(deck), this.settleMs);
  }

  settle(deck) {
    const s = this.state[deck];
    const sig = `${s.title}\u0000${s.artist}`;
    if (!s.title || this.reported[deck] === sig) return;
    this.reported[deck] = sig;
    if (deck === 'master') this.onMaster({ title: s.title, artist: s.artist });
    else this.onDeck(Number(deck), { title: s.title, artist: s.artist, bpm: s.bpm });
  }

  close() {
    Object.values(this.timers).forEach(clearTimeout);
  }
}

export function listenOsc(port, host, onMessage) {
  const sock = dgram.createSocket('udp4');
  sock.on('message', (buf) => {
    try {
      for (const msg of parseOsc(buf)) onMessage(msg);
    } catch {
      /* ignore malformed packets */
    }
  });
  sock.on('error', (e) => console.error(`OSC listener on ${host}:${port} failed: ${e.message}`));
  sock.bind(port, host);
  return sock;
}
