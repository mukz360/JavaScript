#!/usr/bin/env python3
"""
Rekordbox bridge for Crowd DJ. Read only: it never writes to your Rekordbox library.

  python3 bridge/rekordbox_bridge.py report              # phase 0: what can we read?
  python3 bridge/rekordbox_bridge.py push  --token TOKEN # send library + playlists to the app
  python3 bridge/rekordbox_bridge.py watch --token TOKEN # keep sending "now playing" from history

Needs: pip install pyrekordbox   (it handles Rekordbox 6/7's encrypted master.db)
The token is printed in the terminal when you run `npm start`, and shown in DJ console > Settings.

Status: written against pyrekordbox's documented tables but NOT yet run against a real
Rekordbox 7 library. The `report` command exists to find out what works on your Mac.
"""
import argparse
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

SPOTIFY_RE = re.compile(r"spotify[:/]track[:/]([A-Za-z0-9]{22})")


def open_db():
    try:
        from pyrekordbox import Rekordbox6Database
    except ImportError:
        sys.exit("pyrekordbox is not installed. Run: pip3 install pyrekordbox")
    try:
        return Rekordbox6Database()
    except Exception as e:  # key not cached, wrong version, etc.
        sys.exit(f"Could not open the Rekordbox database: {e}\n"
                 "See https://pyrekordbox.readthedocs.io for unlocking master.db")


def first(obj, *names):
    """Return the first attribute that exists and is not empty (pyrekordbox names vary by version)."""
    for n in names:
        try:
            v = getattr(obj, n)
        except Exception:
            continue
        if v not in (None, ""):
            return v
    return None


SHARE_DIR = None


def share_dir(db):
    """Folder that holds Rekordbox's artwork (ImagePath is relative to it)."""
    global SHARE_DIR
    if SHARE_DIR is None:
        d = first(db, "share_directory")
        SHARE_DIR = Path(str(d)) if d else Path.home() / "Library/Pioneer/rekordbox/share"
    return SHARE_DIR


def art_path(c):
    img = str(first(c, "ImagePath") or "")
    if not img or SHARE_DIR is None:
        return None
    full = SHARE_DIR / img.lstrip("/")
    return str(full) if full.exists() else None


def track_from_content(c):
    bpm_raw = first(c, "BPM")
    bpm = round(bpm_raw / 100, 2) if isinstance(bpm_raw, (int, float)) and bpm_raw > 0 else None
    path = str(first(c, "FolderPath") or "")
    blob = " ".join(str(first(c, n) or "") for n in ("FolderPath", "FileNameL", "OrgFolderPath", "SrcID", "Commnt"))
    m = SPOTIFY_RE.search(blob)
    return {
        "id": f"rb:{c.ID}",
        "source": "rekordbox",
        "title": str(first(c, "Title") or "Untitled"),
        "artist": str(first(c, "ArtistName") or ""),
        "bpm": bpm,
        "key": first(c, "KeyName"),
        "genre": str(first(c, "GenreName") or ""),
        "durationSec": first(c, "Length"),
        "isrc": first(c, "ISRC"),
        "spotifyId": m.group(1) if m else None,
        "streaming": bool(path) and not path.startswith("/") and ":" not in path[:3],
        "artPath": art_path(c),
    }


def read_library(db):
    share_dir(db)
    tracks = [track_from_content(c) for c in db.get_content()]
    pls = list(db.get_playlist())
    by_id = {str(p.ID): p for p in pls}

    def path_of(p):
        names = []
        parent = str(first(p, "ParentID") or "root")
        while parent in by_id:
            names.insert(0, by_id[parent].Name)
            parent = str(first(by_id[parent], "ParentID") or "root")
        return names

    playlists = []
    for p in pls:
        attr = first(p, "Attribute")
        if attr == 1:  # folder
            continue
        try:
            songs = sorted(p.Songs, key=lambda s: first(s, "TrackNo") or 0)
            ids = [f"rb:{s.ContentID}" for s in songs]
        except Exception:
            ids = []  # smart playlists have no stored songs
        folder = path_of(p)
        playlists.append({
            "id": "rbpl:" + "/".join(folder + [p.Name]),
            "source": "rekordbox",
            "name": p.Name,
            "folder": " / ".join(folder),
            "trackIds": ids,
        })
    return tracks, playlists


def latest_history_track(db):
    """Most recent row in Rekordbox's play history, or None."""
    try:
        from pyrekordbox.db6 import tables
        q = db.query(tables.DjmdSongHistory)
        col = getattr(tables.DjmdSongHistory, "created_at", None) or getattr(tables.DjmdSongHistory, "ID")
        row = q.order_by(col.desc()).first()
        return row.Content if row is not None else None
    except Exception as e:
        print(f"  history read failed: {e}")
        return None


def post(base, token, path, payload):
    req = urllib.request.Request(base + path, data=json.dumps(payload).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "x-bridge-token": token})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())


def cmd_report(args):
    db = open_db()
    tracks, playlists = read_library(db)
    n = len(tracks)
    with_bpm = sum(1 for t in tracks if t["bpm"])
    with_key = sum(1 for t in tracks if t["key"])
    streaming = [t for t in tracks if t["streaming"] or t["spotifyId"]]
    print(f"Tracks: {n}  with BPM: {with_bpm}  with key: {with_key}")
    print(f"Playlists: {len(playlists)} (folders skipped)")
    print(f"Look like streaming/Spotify: {len(streaming)}  with BPM: {sum(1 for t in streaming if t['bpm'])}")
    for t in streaming[:5]:
        print(f"   {t['artist']} - {t['title']}  bpm={t['bpm']} key={t['key']} spotifyId={t['spotifyId']}")
    print("Sample:")
    for t in tracks[:5]:
        print(f"   {t['artist']} - {t['title']}  bpm={t['bpm']} key={t['key']} genre={t['genre']}")
    h = latest_history_track(db)
    print(f"Latest history entry: {(first(h, 'Title') if h else None) or 'none found'}")
    print("\nPaste this output back to Claude so the bridge can be adjusted if needed.")


def cmd_push(args):
    db = open_db()
    tracks, playlists = read_library(db)
    print(post(args.url, args.token, "/api/bridge/library", {"tracks": tracks, "playlists": playlists}))


def cmd_watch(args):
    last = None
    print(f"Watching Rekordbox history every {args.every}s. Ctrl+C to stop.")
    while True:
        db = open_db()  # reopen so we see Rekordbox's latest writes
        c = latest_history_track(db)
        if c is not None and c.ID != last:
            last = c.ID
            res = post(args.url, args.token, "/api/bridge/now-playing",
                       {"rbId": str(c.ID), "title": first(c, "Title"), "artist": first(c, "ArtistName")})
            print(f"Now playing: {first(c, 'Title')} -> {res}")
        try:
            db.close()
        except Exception:
            pass
        time.sleep(args.every)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["report", "push", "watch"])
    ap.add_argument("--url", default="http://127.0.0.1:3000")
    ap.add_argument("--token", default="")
    ap.add_argument("--every", type=float, default=5)
    args = ap.parse_args()
    if args.command != "report" and not args.token:
        sys.exit("Add --token (shown when you run npm start)")
    {"report": cmd_report, "push": cmd_push, "watch": cmd_watch}[args.command](args)


if __name__ == "__main__":
    main()
