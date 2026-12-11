# Dress rehearsal checklist

None of the parts below have run on real accounts or hardware yet. Do this a few days before the party, with the real Mac, DDJ-FLX4, Rekordbox, TV and two phones. Allow about an hour. Tick each line, and note what failed in the last column so it can be fixed.

**Before you start:** don't update Rekordbox until after the party (rkbx_link is version specific). Note the exact Rekordbox version: Rekordbox > About.

## 0. Server and network (5 min)

| ✓ | Step | Pass when | If it fails |
|---|---|---|---|
| ☐ | `git pull`, then `npm start` in the project folder | Terminal shows the Guests, TV and You addresses, PIN and bridge token | Node 18 or newer: `node -v` |
| ☐ | Open `http://127.0.0.1:3000/dj` in **Chrome** on the Mac, enter the PIN | Console loads | |
| ☐ | Settings: party name, Wi‑Fi name and password, Save | | |
| ☐ | Phone on the party Wi‑Fi scans the TV QR code | Vote page opens, asks for a name | Mac firewall: allow incoming for Node. Guest network isolation must be off |

## 1. Spotify (10 min)

| ✓ | Step | Pass when | If it fails |
|---|---|---|---|
| ☐ | developer.spotify.com > your app > add redirect URI exactly `http://127.0.0.1:3000/spotify/callback`; add your account under User Management | | |
| ☐ | Settings: paste Client ID, Save. Library and sources > Connect Spotify | Returns to the console saying playlists loaded | Copy the terminal error. A 403 usually means the account isn't in User Management |
| ☐ | Playlists tab shows your Spotify playlists; tick one and give it a genre | Phones can search and vote its songs | |
| ☐ | Turn on Open Spotify search; on a phone, request a song not in the library | It appears on the crowd board; phone says requests left went down | |
| ☐ | End of the night > **Make the Spotify playlist** (after marking 2 or 3 songs as playing) | A playlist link appears and opens in Spotify | If 403: try Disconnect, remove the app at spotify.com/account/apps, Connect again. Note the exact error |
| ☐ | Delete the test playlist in Spotify afterwards | | |

## 2. Rekordbox library (10 min)

| ✓ | Step | Pass when | If it fails |
|---|---|---|---|
| ☐ | `pip3 install pyrekordbox`, then `python3 bridge/rekordbox_bridge.py report` | Prints track and playlist counts | Send the output; the bridge was written against docs only |
| ☐ | `python3 bridge/rekordbox_bridge.py push --token TOKEN` | Rekordbox playlists show on the Playlists tab, with artwork on the TV | Fallback: Rekordbox File > Export Collection in xml format, then import it under Library and sources |
| ☐ | Spot check 3 tracks: BPM and key match Rekordbox | | |

## 3. Decks: rkbx_link (10 min, Apple Silicon Mac only)

| ✓ | Step | Pass when | If it fails |
|---|---|---|---|
| ☐ | Check your Rekordbox version is in rkbx_link's supported Mac list (7.2.19 is not) | | Skip to section 4 |
| ☐ | Set rkbx_link's config (`osc.destination 127.0.0.1:4460`, your Rekordbox version); start Rekordbox, then rkbx_link | Decks card says **rkbx_link connected** | Check the version line in its config |
| ☐ | Load a track on each deck in Rekordbox | TV shows both with the right title and artwork | |
| ☐ | Mix from deck 1 to deck 2 | Deck 2 gets LIVE on the TV, its song moves to Played tonight | |

## 4. Decks: DDJ-FLX4 over MIDI (10 min)

| ✓ | Step | Pass when | If it fails |
|---|---|---|---|
| ☐ | Quit rkbx_link for this test. FLX4 plugged in, Rekordbox open | | |
| ☐ | Decks card > **Connect DDJ-FLX4**, allow MIDI | Shows a green tag with the FLX4's name | No name? Note what inputs it lists. Try `python3 bridge/flx4_midi.py --list` |
| ☐ | Note the Up next song, load it in Rekordbox and press **LOAD** on deck 2 | Deck 2 in the app shows that song, "On the deck" on phones | Note what the status line says after "Last:" |
| ☐ | Press PLAY on deck 2, bring its fader up, crossfader across, then fade deck 1 down | After 2 seconds deck 2 is LIVE and the song is in Played tonight | Try again without touching CUE. Note which step didn't register |
| ☐ | Confirm Rekordbox still plays and responds normally the whole time | | Stop and report: the app must never get in Rekordbox's way |

## 5. TV (10 min)

| ✓ | Step | Pass when | If it fails |
|---|---|---|---|
| ☐ | Open the TV address in the TV's browser, full screen | Decks, votes, QR codes readable from the sofa | |
| ☐ | TV visuals: Behind the queue, then Full screen | Smooth, no stutter | Lower intensity; if no WebGL the normal screen stays, that's fine |
| ☐ | Console: Listen to an audio input (Mac mic) with music playing | Visuals swell with the bass | Must be at http://127.0.0.1, not the LAN address |
| ☐ | Tap emojis on two phones | They float up on the TV; energy meter moves on the console | |
| ☐ | Leave the TV on for 20 minutes | Still updating, no "Reconnecting" | Note the TV model; it may need the polling fallback |

## 6. Fair play and recap (5 min)

| ✓ | Step | Pass when | If it fails |
|---|---|---|---|
| ☐ | Veto a voted song | Votes disappear, the voter gets their vote back, phones can't vote it again | |
| ☐ | Play a song, then try to vote another song by the same artist | Phone says the artist is resting | |
| ☐ | Turn on **Show the recap on the TV and phones** | TV switches to the wrap-up; phones get a recap button; QR opens `/recap` | |
| ☐ | Turn it off, then **Reset the night** | Votes, chat, history and recap totals cleared, library kept | |

## On the night

1. Rekordbox, then rkbx_link (if used), then `npm start`, then the console in Chrome and Connect DDJ-FLX4.
2. Plug the Mac into power and turn off sleep (System Settings > Displays / Battery).
3. Keep the **Crossfaded** button as the fallback if deck detection plays up.
