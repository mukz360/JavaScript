# Crowd DJ

A home party DJ queue. Friends scan a QR code on the TV, vote for tracks from your Rekordbox and Spotify playlists, vote on the genre and chat. Your DJ console ranks what to play next by **crowd votes, Camelot key fit and tonight's tempo curve**, so the night still climbs in order. You stay in control: nothing loads onto your decks by itself.

```
Phones (/vote) ──┐                     ┌── Rekordbox (XML export or bridge/rekordbox_bridge.py)
                 ├── Your Mac: npm start ┤
TV browser (/screen) ┘   + DJ console (/dj)  └── Spotify (your playlists + search)
                                         └── mcp/server.js (optional, for Claude)
```

No npm packages are needed: it runs on plain Node.js 18 or newer.

## Try it in two minutes (demo data)

```bash
git clone https://github.com/mukz360/djparty.git
cd djparty
git checkout claude/dj-queue-voting-app-ha6cuv
npm run demo
```

The terminal prints three addresses and your console PIN:

```
Guests:   http://192.168.1.50:3000/vote
TV:       http://192.168.1.50:3000/screen
You:      http://127.0.0.1:3000/dj   PIN 4821
```

Open them in a browser. The demo has invented tracks so every screen shows something. Demo data lives in `data/demo/`, separate from your real party.

## Setting up for real on your Mac

1. **Install Node.js** (LTS) from [nodejs.org](https://nodejs.org) or `brew install node`.
2. **Give the Mac a fixed IP** in your router (a DHCP reservation). TV browsers often cannot find `yourmac.local`, so the QR code uses the IP.
3. `npm start`, then open `http://127.0.0.1:3000/dj` **on the Mac** and enter the PIN.
4. **Settings tab:** party name, Wi‑Fi name and password (the TV then shows a join Wi‑Fi QR too), set length (2 or 3 hours) and start/peak/end BPM.
5. **Spotify** (see below), then **Playlists tab:** tick the playlists friends can vote from and give each a genre. Playlists named after a genre ("Tech House bangers") get it filled in automatically.
6. **TV:** open the TV's web browser at the `TV:` address, bookmark it, and turn off the TV's screensaver or eco dimming.
7. When you start mixing, press **Start set clock** and **Start decks**, then tap **Crossfaded** after each mix (see *Showing what is on the decks*). The engine needs this to know your current key and tempo.
8. If macOS asks whether `node` may accept incoming connections, choose **Allow**, or phones and the TV cannot connect. To stop the Mac sleeping during the party, start with `caffeinate -i npm start`.

### Spotify

The app needs its own free Spotify developer app (the Spotify access Claude has in chat is separate and cannot be used by this app).

1. Go to [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), log in, **Create app**.
2. Redirect URI: `http://127.0.0.1:3000/spotify/callback` (exactly this; Spotify no longer accepts `localhost`). Tick **Web API**.
3. Copy the **Client ID** into DJ console > Settings > Spotify Client ID, and save. No client secret is needed (the app uses PKCE).
4. DJ console > Library and sources > **Connect Spotify**. Do this on the Mac itself, because Spotify sends you back to `127.0.0.1`.
5. Your own playlists load. Press **Reload my playlists** after you edit them in Spotify.

**BPM and key for Spotify tracks.** Spotify stopped giving BPM and key to new apps in November 2024. The app fills them in from, in order:

1. **Rekordbox:** a Spotify track you also have in Rekordbox (same artist and title, ISRC, or a Spotify ID the bridge finds) gets Rekordbox's analysis.
2. **GetSongBPM** (optional, free key at [getsongbpm.com/api](https://getsongbpm.com/api)): **Look up missing**. These are marked *est.* and count for less in key scoring.
3. **By hand:** Library and sources > Find a track > edit BPM and key.

A track with no BPM is never promised as a clean mix; it shows **Check BPM/key** on your console.

Open Spotify search (friends searching all of Spotify) is a switch under **What friends can pick from**. Turn it on or off any time during the party.

### Rekordbox

Pick one:

- **XML export (simplest):** Rekordbox > File > Export Collection in xml format, then upload it under Library and sources.
- **Bridge (reads the library directly, can follow what you play):**
  ```bash
  pip3 install pyrekordbox
  python3 bridge/rekordbox_bridge.py report                 # phase 0: see what it can read
  python3 bridge/rekordbox_bridge.py push  --token TOKEN    # send library and playlists
  python3 bridge/rekordbox_bridge.py watch --token TOKEN    # auto "now playing" from history
  ```
  TOKEN is printed when you run `npm start` and shown in Settings. The bridge is read only.

## How the next track is chosen

Every few seconds the engine scores each track friends can pick from:

| Part | Weight | What it measures |
|---|---|---|
| Votes | 0.50 | Votes with a 15 minute half life, so old votes fade |
| Key | 0.25 | Camelot move from what is playing: same key 1.0, ±1 0.9, relative major/minor 0.85, +2 energy boost 0.55, diagonal 0.4, clash 0 |
| Tempo | 0.20 | How close its BPM (or half/double time) is to tonight's target right now |
| Freshness | 0.05 | Not the same artist as the last three tracks |

**Hard rules:** the pitch needed to match must be within ±6%. A track more than 5 BPM ahead of (or 8 behind) the curve waits until later in the night. Played tracks drop out. With key lock off, the engine works out the key after pitching (about 6% tempo per semitone). If a crowd favourite clashes, the console suggests a **bridge track** that connects the two, and phones show "2 tracks away".

**Genres:** when you switch genre, the target BPM moves into that genre's usual range (DnB 168–178, Latino 90–110, etc.). For the first track the ±6% rule is relaxed, with a reminder to plan a cut or echo out.

All weights and limits are in Settings.

### Crowd picks that mix

A second card on the console takes the crowd's **top 8 voted songs** and re-ranks them purely by how cleanly each one mixes out of the live deck, as a score out of 100:

| Part | Points | How |
|---|---|---|
| Key | 60 | Same Camelot fit as above (same key 60, ±1 54, relative 51, +2 boost 33, clash 0) |
| Tempo | 40 | 40 with no pitch change, falling to 0 at your pitch limit (±6%), using half or double time when closer |

Each row says why, for example `+1 (8A → 9A) · +1.6% pitch`, and red ones say they need a bridge track or a wait. The card also lists the **safe keys** from what is playing (same, ±1, relative, +2), so you can eyeball the Rekordbox browser.

## Fair play

So one loud group can't own the night (all in the console's **Fair play** card):

- **Request cap:** each phone can add 3 brand new songs from Spotify per night (0 = no cap). Voting for songs already up is never capped beyond the usual vote tokens. Phones show how many requests they have left.
- **Artist rest:** after an artist plays, their other songs rest for 30 minutes. They can't be voted for, and the engine won't suggest them; phones and the TV show *Artist resting*. Credits like "A feat. B" or "A & B" count for each artist.
- **Veto:** every track on the console has a Veto button. Its votes come off and the vote tokens go back to the guests who spent them; it can't be voted for, requested or lined up again tonight. The Fair play card lists vetoes with Undo.

## Reactions and the energy meter

Phones get a row of emoji buttons (🔥 🙌 ❤️ 💃 🤯) under Now playing. Each tap floats up across the TV, over the visuals too, and feeds a **crowd energy** score (0 to 100) shown big on the console and small at the bottom of the TV, with a trend arrow and the most used emoji.

The score is taps per minute per connected phone over the last minute, squashed so a few keen guests can't max it out alone. Each phone is limited to 20 taps a minute, muted phones are silently ignored, and the TV caps how many float at once so slow TV browsers stay smooth. Switch reactions off in Fair play.

## End of the night recap

The **End of the night** card on the console:

- **Show the recap on the TV and phones** turns the TV into a wrap-up screen (songs played, votes, guests, reactions, most wanted songs, crowd heroes, the peak energy moment, and a QR code), and adds a recap button to every phone. The recap page is at `/recap`; until you switch it on only you can see it (Preview recap).
- **Make the Spotify playlist** saves every song played tonight, in order, as a public playlist on your Spotify account, named after the party and date. Songs from Rekordbox are matched on Spotify by ISRC or title and artist; any it can't find are listed. Guests open it from the recap page.

Making playlists needs extra Spotify permission: if you connected Spotify before this version, press Disconnect then Connect once. It uses the February 2026 Web API endpoints (`POST /me/playlists`, `POST /playlists/{id}/items`); Spotify's development mode has had reports of 403 errors on playlist creation, so try it in the dress rehearsal. The recap's song list works either way.

Crowd heroes only shows guests who entered a name, and ranks them by votes, requests (count double) and lined up songs.

## What friends can pick from

- **Playlists you ticked**, **genres you enabled** and **open Spotify search**: each on/off.
- When playlists and genres are both on: **Either**, **Both must match**, **Playlists only** or **Genres only**.
- **Follow active genre:** after you switch genre, track votes narrow to it.
- **Freeze track votes:** pause track voting; genre vote and chat continue.

**Genre vote:** each phone has one genre vote. The console marks a genre **Ready to switch** when it leads by 10+ points for 2 minutes, at least 10 minutes after your last switch. It is only an indicator: nothing changes until you press Switch.

**Lining up songs for a genre:** on the Genre vote tab, guests can pick any genre that is not playing and add songs to its list, searching your whole library and, when Spotify is connected, all of Spotify (this works even with open Spotify requests off). Others can +1 a song already on the list. It costs no vote tokens; each guest can back up to 5 songs per genre. When you switch to that genre, every lined-up song joins the pool and each backer's support becomes a fresh vote, so the crowd board is ready straight away. The console shows what is lined up under each genre with a × to remove songs, and Sources has a switch to turn this off.

**Fair votes:** each phone gets 2 votes and regains one every 5 minutes.

## Trippy visuals on the TV

The TV can show music-reactive WebGL visuals, either behind the queue or full screen (with just Now playing and the vote QR code on top). Turn them on in the console's **TV visuals** card and pick a style: Kaleidoscope, Tunnel or Liquid, plus an intensity.

What drives them, best first:

1. **Rekordbox beat grid** via rkbx_link (same setup as the deck info below): pulses land exactly on the beat, the tempo follows your pitch fader, and the colours shift when the phrase changes.
2. **Live sound**: press *Listen to an audio input* in the console on the Mac (it must be opened at http://127.0.0.1 for the browser to allow the microphone). The Mac's mic hearing the room works fine; bass makes the visuals swell and warp, highs add shimmer, and kicks set the beat when rkbx_link isn't running.
3. **Nothing connected**: it free-runs at the playing track's BPM.

Kept TV friendly: it renders below full resolution and drops further if the TV struggles, and there are no strobes or hard flashes (the beat is a smooth swell). Very old TV browsers without WebGL just keep the normal screen.

## Showing what is on the decks (with artwork)

The TV shows two cards across the top: Deck 1 and Deck 2, each with artwork, title, artist, BPM and key. The deck on air gets a red LIVE badge; the other shows NEXT. Until any deck data arrives the same two cards show Now playing and Up next instead.

There are two ways to fill them.

| Way | How it works | Effort |
|---|---|---|
| Automatic: rkbx_link | A free tool that reads Rekordbox's memory and sends each deck's title, artist and BPM as OSC (UDP) messages. Crowd DJ listens on `127.0.0.1:4460`, its default. | Set up once, then hands free |
| Manual: **Crossfaded** button | Tap once after each mix. The other deck goes live and the deck you left is filled with your locked pick, or else the crowd's best mixable track. Load something different? Tap D1 or D2 on it. On a phone the button sits at the bottom of the DJ page. | Always works, any Rekordbox version |

### DDJ-FLX4 deck detection (no rkbx_link needed)

The console can read the FLX4 directly over MIDI, alongside Rekordbox (macOS lets several apps listen to the same controller):

- **LOAD** on a deck puts the current Up next pick (your locked one, else the crowd's best mixable track) on that deck in the app. Load the track the console suggests and the queue stays honest; it shows *On the deck* on phones and the TV.
- **PLAY plus the faders** decide which deck the room hears: once one deck alone is playing with its channel fader and crossfader open for 2 seconds, it goes live, which marks its song as played and clears its votes. During a blend, when both are up, nothing changes.

Turn it on with **Connect DDJ-FLX4** in the Decks card. That uses Web MIDI, so open the console in Chrome or Edge on the Mac at http://127.0.0.1 (Safari has no Web MIDI). For a headless option run `python3 bridge/flx4_midi.py --token YOUR_TOKEN` (needs `pip3 install mido python-rtmidi`).

Limits: MIDI can't tell which track you picked in the Rekordbox browser, so if you load something other than the suggestion, tap D1 or D2 on it. Play state is a guess from button presses (cue juggling can confuse it), so the faders do most of the work. When rkbx_link is sending data it wins, because it reads the real titles; MIDI then only reports. Message numbers are from the Mixxx FLX4 mapping (LOAD `0x96 0x46/0x47`, PLAY `0x90/0x91 0x0B`, channel faders CC `0x13`, crossfader `0xB6` CC `0x1F`).

### rkbx_link setup

1. Download it from https://github.com/grufkork/rkbx_link (GPL‑3.0) and unzip it.
2. Edit the `config` file next to the program:
   ```
   osc.enabled true
   osc.destination 127.0.0.1:4460
   keeper.decks 2
   keeper.rekordbox_version 7.2.8   # must match your Rekordbox exactly
   ```
3. Start Rekordbox, then rkbx_link, then `npm start`. The DJ console's Decks card shows **rkbx_link connected** once data arrives.

Caveats, from the project's own README (checked December 2026). **Rekordbox 7.2.19 is not supported on a Mac** (it is only in the paid Windows list), so on 7.2.19 use the Crossfaded button.
- macOS support is described as community supported and somewhat experimental, Apple Silicon only, with memory offsets for a few Rekordbox 7 versions (7.2.8, 7.2.17, 7.2.18 at the time of writing). If your version is not listed, it will not work until someone adds offsets. Do not auto‑update Rekordbox before a party.
- On Windows the free evaluation covers an older version; newer versions need a paid licence.
- It sends no play/pause state, so "live" follows rkbx_link's master deck, which Rekordbox moves when you crossfade or change the tempo master.

### Artwork

| Track came from | Artwork source |
|---|---|
| Spotify playlists or search | Album art from Spotify |
| Rekordbox via `bridge/rekordbox_bridge.py push` | The artwork file Rekordbox already stores (served by the Mac at `/art?id=…`, image files only) |
| Rekordbox XML export | None (the XML has no artwork), so a coloured initials tile |
| A deck track not in the library | Looked up on Spotify search if you are logged in, else an initials tile |

Tracks loaded on a deck that are not in your library still show on the TV, but never enter the vote pool. They are cleared by **Reset night**.

A bridge or script can also push decks directly: `POST /api/bridge/decks` with `{"decks":[{"n":1,"title":"…","artist":"…"}],"master":1}` and the `x-bridge-token` header.

## Claude (optional MCP server)

`mcp/server.js` lets Claude Desktop see the crowd and the engine ("what should I play next and why?", "lock the top pick", "turn on open Spotify search"). Add to `claude_desktop_config.json`:

```json
"crowd-dj": {
  "command": "node",
  "args": ["/full/path/to/djparty/mcp/server.js"],
  "env": { "CROWD_DJ_URL": "http://127.0.0.1:3000", "CROWD_DJ_TOKEN": "your bridge token" }
}
```

Tools: `get_now_playing`, `get_recommendations`, `get_vote_board`, `get_genre_vote`, `search_library`, `lock_next`, `mark_playing`, `switch_genre`, `set_sources`, `veto`.

## Hosting

GitHub holds the code. The app itself runs on your Mac, because GitHub Pages only serves static files: it cannot hold shared votes and chat, keep the Spotify login, or reach Rekordbox.

## Project layout

```
server/index.js     HTTP server, routes, live updates (Server-Sent Events), QR codes
server/state.js     settings, library, pool rules, votes, genre vote, chat, the set, fair play, reactions, recap
server/engine.js    Camelot keys, tempo curve, ranking, bridge tracks, mix hints (pure, tested)
server/midi.js      DDJ-FLX4 MIDI: LOAD, PLAY and faders to deck state
server/library.js   Rekordbox XML parsing, Spotify/Rekordbox matching, genres
server/spotify.js   Spotify PKCE login, playlists, search; GetSongBPM lookup
server/demo.js      invented sample library for npm run demo
public/             vote (phone), screen (TV), dj (console), recap
bridge/             Rekordbox reader (Python, pyrekordbox), FLX4 MIDI listener (mido)
docs/               plan, dress rehearsal checklist
mcp/                MCP server for Claude
test/               npm test
```

## Status and known gaps

- **Tested here:** engine, pool rules, votes, chat and the HTTP flow, OSC parsing and the deck display (`npm test`, 31 tests), the OSC listener with simulated rkbx_link packets over UDP, and all three pages driven in a headless browser with demo data.
- **Not yet tested on real accounts:** the Spotify login and playlist loading (written to the current Web API, with a fallback for the playlist items endpoint), the GetSongBPM endpoint, and the Rekordbox bridge against a real Rekordbox 7 library. Run `bridge/rekordbox_bridge.py report` first and share the output if anything looks wrong.
- **Not tested with the real rkbx_link** on a Mac: the OSC addresses follow its documentation, but its Mac build is experimental and version specific.
- **Not tested on real hardware:** FLX4 MIDI deck detection (tested with recorded message sequences only) and Spotify playlist creation. Work through [docs/dress-rehearsal.md](docs/dress-rehearsal.md) before the party.
- Settings, votes and chat are saved in `data/` (not committed). **Reset the night** clears votes, chat and history but keeps your library and settings.

The vendored QR code generator (`server/vendor/qrcode.cjs`) is © Kazuhiko Arase, MIT licence.
