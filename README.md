# Hottest 100 Bingo

A bingo game for the triple j Hottest 100 countdown. Each player fills two 5×5
cards from the official voting list: one with 25 different songs, one with 25
different artists. Squares tick off automatically as triple j plays songs, and
the first player to complete a row, column or diagonal wins that card.

An unofficial game for friends. Not affiliated with triple j or the ABC.

## How it works

- **Song list**: the 1,000 songs on the official voting list, scraped from the
  `officialList` embedded in <https://hottest100.abc.net.au/>
  (`POST /api/admin/sync-songs`). A snapshot is in `data/songs.json`.
- **Games**: someone creates a game and shares the invite link. Players join
  with just a name; their secret token lives in the browser's localStorage.
  Each player also gets a personal link for using another device.
- **Song card**: 25 different songs. A square ticks when that song is played.
- **Artist card**: 25 different artists (everyone credited on the voting list,
  features included, except "triple j", which is credited on Like A Version
  covers). A square ticks when any song crediting that artist is played, even
  one not on the voting list.
- **Locking**: cards can be edited until the countdown starts, then they lock
  and become visible to everyone. Until then other players' cards stay hidden.
- **Late joiners**: anyone can join during the countdown. They fill their cards,
  then press "Lock in"; only plays after that moment count for them (stored as
  `players.locked_at`). Songs already played are greyed out in their picker.
  Anyone who joined early but left both cards empty is treated as a late joiner.
- **Auto-ticking** uses ABC's public "recently played" API
  (`music.abcradio.net.au/api/v1/plays/search.json?station=triplej`). Every
  play inside the countdown window is saved to `plays` and matched to the voting
  list (`lib/match.js` handles differences like "feat.", Like A Version
  suffixes and punctuation). The Nth distinct track played gets position
  #101−N.
- **Winner** (per card): for each line, the time it completed is the latest
  counted play time of its five squares. The earliest completed line wins, so ties are settled
  fairly even when updates arrive in batches.
- **Host tools**: the game creator can tick or untick any song or artist by hand
  (this only affects their game), in case the feed misses something, and can
  remove players.

### Polling

`poll()` in `lib/app.js` fetches triple j's plays and records them. It runs:

1. every minute on countdown day, via a **Neon scheduled trigger** that calls the
   `poller` Neon Function (`neon/poller.mjs`), which POSTs `/api/poll`, and
2. lazily, at most every 40 seconds, whenever someone loads a game during
   the countdown, as a backup if the trigger is down.

Outside the countdown window it does nothing.

## Architecture

Live at **https://hottest100-bingo.vercel.app** (Vercel project `hottest100-bingo`, team `shilkteam`).


| Piece | Where |
| --- | --- |
| Postgres (`db/schema.sql`) | Neon project `hottest100-bingo` (`patient-mouse-90309345`, Singapore) |
| `poller` function + `countdown-poll` trigger (cron `* 0-13 23 1 *`, UTC) | Neon Functions on branch `br-jolly-bread-bih56g5l`. Function env: `POLL_URL`, `POLL_SECRET` |
| Web page (`web/`) + API (`api/`, `lib/`) | Vercel (static files + one Node function, Hono) |

### Environment variables (Vercel)

- `DATABASE_URL`: Neon pooled connection string
- `ADMIN_SECRET`: protects `/api/admin/*` and `/api/poll`

### Admin API (header `x-admin-secret: $ADMIN_SECRET`)

| Request | What it does |
| --- | --- |
| `GET /api/admin/status` | Countdown window, last poll, counts |
| `POST /api/admin/settings` `{countdown_start, countdown_end}` | Change the window (ISO times). Boards lock at `countdown_start` |
| `POST /api/admin/poll` | Poll now, even outside the window |
| `POST /api/admin/clear-plays` | Delete recorded plays (after a rehearsal) |
| `POST /api/admin/sync-songs` | Re-scrape the voting list |

The default window is **Saturday 23 January 2027, 12pm to 11pm AEDT**
(`2027-01-23T01:00Z` to `2027-01-23T12:00Z`).

## Local development

```bash
npm install
createdb bingo && psql bingo -f db/schema.sql
DATABASE_URL=postgres://localhost/bingo ADMIN_SECRET=dev npm run dev   # http://localhost:3000
curl -X POST -H 'x-admin-secret: dev' localhost:3000/api/admin/sync-songs
npm test
```

To rehearse auto-ticking, set the window to a few past hours of any normal day
(`/api/admin/settings`), then `POST /api/admin/poll`: triple j plays plenty of
songs from the voting list in December.
