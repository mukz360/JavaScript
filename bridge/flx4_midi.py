#!/usr/bin/env python3
"""
DDJ-FLX4 deck detection for Crowd DJ, for when the DJ console is not open in Chrome or Edge.
Listens to the controller's MIDI output alongside Rekordbox (macOS lets several apps read it)
and forwards LOAD, PLAY and fader moves to the app, which works out what is on each deck.

  pip3 install mido python-rtmidi
  python3 bridge/flx4_midi.py --list                 # show MIDI inputs
  python3 bridge/flx4_midi.py --token TOKEN          # run (token from `npm start` or DJ console > Settings)

Status: the message numbers come from the Mixxx DDJ-FLX4 mapping; not yet run against a real FLX4.
"""
import argparse
import json
import sys
import threading
import time
import urllib.request

WANTED = {
    0x96: {0x46, 0x47},  # LOAD deck 1 / 2
    0x90: {0x0B}, 0x91: {0x0B},  # PLAY/PAUSE deck 1 / 2
    0xB0: {0x13}, 0xB1: {0x13},  # channel faders (MSB)
    0xB6: {0x1F},  # crossfader (MSB)
}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--token", help="bridge token")
    ap.add_argument("--url", default="http://127.0.0.1:3000", help="Crowd DJ address")
    ap.add_argument("--port", default="FLX4", help="part of the MIDI input name to open")
    ap.add_argument("--list", action="store_true", help="list MIDI inputs and exit")
    a = ap.parse_args()
    try:
        import mido
    except ImportError:
        sys.exit("mido is not installed. Run: pip3 install mido python-rtmidi")
    names = mido.get_input_names()
    if a.list:
        print("\n".join(names) or "No MIDI inputs found")
        return
    if not a.token:
        sys.exit("Pass --token (shown in the terminal when you run npm start)")
    name = next((n for n in names if a.port.lower() in n.lower()), None)
    if not name:
        sys.exit(f"No MIDI input matching '{a.port}'. Inputs: {', '.join(names) or 'none'}")

    queue, lock = [], threading.Lock()

    def sender():
        while True:
            time.sleep(0.08)
            with lock:
                msgs = queue[:]
                queue.clear()
            if not msgs:
                continue
            req = urllib.request.Request(f"{a.url}/api/bridge/midi", data=json.dumps({"msgs": msgs}).encode(),
                                         headers={"Content-Type": "application/json", "X-Bridge-Token": a.token})
            try:
                urllib.request.urlopen(req, timeout=3).read()
            except Exception as e:  # server restarting: drop this batch
                print(f"Could not reach Crowd DJ: {e}", file=sys.stderr)

    threading.Thread(target=sender, daemon=True).start()
    print(f"Listening to {name}. Ctrl+C to stop.")
    with mido.open_input(name) as port:
        for msg in port:
            b = msg.bytes()
            if len(b) < 3 or b[1] not in WANTED.get(b[0], ()):
                continue
            with lock:
                if b[0] >= 0xB0:  # keep only the newest fader value in a batch
                    queue[:] = [q for q in queue if q[:2] != b[:2]]
                queue.append(b[:3])


if __name__ == "__main__":
    main()
