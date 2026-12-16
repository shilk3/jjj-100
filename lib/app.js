// Hottest 100 Bingo API (Hono). Served by Vercel from api/[...route].js,
// with data in Neon Postgres.
//
// Songs are ticked off by poll(), which pulls triple j's public play history.
// It runs (a) every minute on countdown day via a Neon scheduled trigger that
// calls POST /api/poll (see neon/), and (b) lazily whenever someone loads a
// game during the countdown, so it keeps working even without the trigger.

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import pg from 'pg';
import crypto from 'node:crypto';
import { buildIndex, matchPlay, scoreBoard } from './match.js';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, idleTimeoutMillis: 10000 });
// Neon drops idle connections (scale to zero); don't crash on that.
pool.on('error', (e) => console.warn('pg pool error', e.message));
const q = (text, params) => pool.query(text, params);

const PLAYS_API = 'https://music.abcradio.net.au/api/v1/plays/search.json';
const VOTING_PAGE = 'https://hottest100.abc.net.au/';
const UA = 'hottest100-bingo/1.0 (friends bingo game)';

const app = new Hono();
app.use('/api/*', cors());

const token = () => crypto.randomBytes(18).toString('base64url');
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.randomBytes(5), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
const safeEq = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const clean = (s, max = 40) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

async function getSettings() {
  const { rows } = await q('SELECT key, value FROM settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const start = Date.parse(s.countdown_start);
  const end = Date.parse(s.countdown_end);
  return { start, end, lastPoll: s.last_poll || null, lastPollResult: s.last_poll_result || null, locked: Date.now() >= start };
}

function requireAdmin(c) {
  const secret = process.env.ADMIN_SECRET;
  return secret && safeEq(c.req.header('x-admin-secret'), secret);
}

// ---------------------------------------------------------------- songs ----

app.get('/api/songs', async (c) => {
  const { rows } = await q('SELECT id, title, artist, aus FROM songs ORDER BY artist, title');
  c.header('Cache-Control', 'public, max-age=600');
  return c.json(rows.map((r) => [r.id, r.title, r.artist, r.aus ? 1 : 0]));
});

// ---------------------------------------------------------------- games ----

app.post('/api/games', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const name = clean(body.name, 60) || 'Hottest 100 Bingo';
  const playerName = clean(body.playerName);
  if (!playerName) return c.json({ error: 'Enter your name' }, 400);
  const adminToken = token();
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    const r = await q('INSERT INTO games (code, name, admin_token) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING code', [code, name, adminToken]);
    if (r.rowCount) {
      const player = await addPlayer(code, playerName);
      return c.json({ code, adminToken, ...player });
    }
  }
  return c.json({ error: 'Could not create game, try again' }, 500);
});

async function addPlayer(code, name) {
  const t = token();
  const { rows } = await q(
    `INSERT INTO players (game_code, name, token, board) VALUES ($1,$2,$3,$4)
     ON CONFLICT (game_code, name) DO NOTHING RETURNING id`,
    [code, name, t, Array(25).fill(0)],
  );
  if (!rows.length) return null;
  return { playerId: rows[0].id, playerToken: t };
}

app.post('/api/games/:code/players', async (c) => {
  const code = c.req.param('code').toUpperCase();
  const { name } = await c.req.json().catch(() => ({}));
  const playerName = clean(name);
  if (!playerName) return c.json({ error: 'Enter your name' }, 400);
  const g = await q('SELECT 1 FROM games WHERE code=$1', [code]);
  if (!g.rowCount) return c.json({ error: 'Game not found' }, 404);
  const s = await getSettings();
  if (s.locked) return c.json({ error: 'The countdown has started, boards are locked' }, 409);
  const player = await addPlayer(code, playerName);
  if (!player) return c.json({ error: `Someone called "${playerName}" is already in this game` }, 409);
  return c.json(player);
});

// Songs that count for a game: auto-detected plays plus host overrides.
async function playedForGame(code) {
  const [auto, marks] = await Promise.all([
    q(`SELECT song_id, min(played_at) AS at FROM plays WHERE song_id IS NOT NULL GROUP BY song_id`),
    q(`SELECT song_id, marked, marked_at FROM marks WHERE game_code=$1`, [code]),
  ]);
  const played = new Map(); // songId -> {at, source}
  for (const r of auto.rows) played.set(r.song_id, { at: r.at.getTime(), source: 'auto' });
  for (const m of marks.rows) {
    if (m.marked && !played.has(m.song_id)) played.set(m.song_id, { at: m.marked_at.getTime(), source: 'host' });
    if (!m.marked) played.delete(m.song_id);
  }
  return played;
}

// Countdown positions: the Nth distinct track played in the window is #101-N.
async function positions(s) {
  const { rows } = await q(
    `SELECT played_at, artist, title, song_id FROM plays WHERE played_at BETWEEN $1 AND $2 ORDER BY played_at`,
    [new Date(s.start), new Date(s.end)],
  );
  const seen = new Set();
  const bySong = new Map();
  const timeline = [];
  for (const r of rows) {
    const key = r.song_id ? `id:${r.song_id}` : `${r.artist}|${r.title}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const pos = 101 - seen.size;
    if (r.song_id) bySong.set(r.song_id, pos);
    timeline.push({ at: r.played_at.getTime(), artist: r.artist, title: r.title, songId: r.song_id, pos: pos >= 1 ? pos : null });
  }
  return { bySong, timeline };
}

app.get('/api/games/:code', async (c) => {
  const code = c.req.param('code').toUpperCase();
  const playerId = c.req.query('player');
  const playerToken = c.req.query('token');
  const adminToken = c.req.query('admin');

  const g = await q('SELECT code, name, admin_token FROM games WHERE code=$1', [code]);
  if (!g.rowCount) return c.json({ error: 'Game not found' }, 404);
  const game = g.rows[0];
  const isAdmin = !!adminToken && safeEq(adminToken, game.admin_token);

  await maybePoll();
  const [s, players, played] = await Promise.all([
    getSettings(),
    q('SELECT id, name, token, board FROM players WHERE game_code=$1 ORDER BY created_at', [code]),
    playedForGame(code),
  ]);
  const { bySong, timeline } = await positions(s);
  const playedAt = new Map([...played].map(([id, v]) => [id, v.at]));

  let me = null;
  const list = players.rows.map((p) => {
    const mine = playerId === p.id && safeEq(playerToken, p.token);
    if (mine) me = p.id;
    const filled = p.board.filter(Boolean).length;
    const score = scoreBoard(p.board, playedAt);
    // Boards stay secret until the countdown starts, so nobody copies.
    const visible = mine || s.locked;
    return { id: p.id, name: p.name, filled, board: visible ? p.board : null, ...(s.locked ? score : {}) };
  });

  // Rank: earliest bingo first, then most hits, then best line.
  if (s.locked) {
    list.sort((a, b) =>
      (a.bingoAt ?? Infinity) - (b.bingoAt ?? Infinity) || b.hits - a.hits || b.best - a.best || a.name.localeCompare(b.name));
  }

  return c.json({
    game: { code: game.code, name: game.name },
    isAdmin,
    me,
    now: Date.now(),
    countdown: { start: s.start, end: s.end, locked: s.locked, lastPoll: s.lastPoll },
    players: list,
    played: [...played].map(([songId, v]) => ({ songId, at: v.at, source: v.source, pos: bySong.get(songId) ?? null })),
    timeline: timeline.slice(-150),
  });
});

app.put('/api/games/:code/players/:id', async (c) => {
  const code = c.req.param('code').toUpperCase();
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const s = await getSettings();
  if (s.locked) return c.json({ error: 'The countdown has started, boards are locked' }, 409);

  const board = body.board;
  if (!Array.isArray(board) || board.length !== 25 || !board.every((x) => Number.isInteger(x) && x >= 0))
    return c.json({ error: 'Board must be 25 song ids' }, 400);
  const ids = board.filter(Boolean);
  if (new Set(ids).size !== ids.length) return c.json({ error: 'Each song can only be on your board once' }, 400);
  if (ids.length) {
    const { rows } = await q('SELECT count(*)::int AS n FROM songs WHERE id = ANY($1)', [ids]);
    if (rows[0].n !== ids.length) return c.json({ error: 'Unknown song on board' }, 400);
  }
  const r = await q('UPDATE players SET board=$1 WHERE id=$2 AND game_code=$3 AND token=$4', [board, id, code, String(body.token ?? '')]);
  if (!r.rowCount) return c.json({ error: 'Not allowed' }, 403);
  return c.json({ ok: true });
});

// Host tools ------------------------------------------------------------------

async function checkHost(c, code) {
  const admin = c.req.header('x-admin-token');
  const g = await q('SELECT admin_token FROM games WHERE code=$1', [code]);
  return g.rowCount && admin && safeEq(admin, g.rows[0].admin_token);
}

// Manually tick (marked=true), untick (marked=false) or reset (marked=null) a song.
app.post('/api/games/:code/marks', async (c) => {
  const code = c.req.param('code').toUpperCase();
  if (!(await checkHost(c, code))) return c.json({ error: 'Only the host can do that' }, 403);
  const { songId, marked } = await c.req.json().catch(() => ({}));
  if (!Number.isInteger(songId)) return c.json({ error: 'songId required' }, 400);
  if (marked === null) await q('DELETE FROM marks WHERE game_code=$1 AND song_id=$2', [code, songId]);
  else
    await q(
      `INSERT INTO marks (game_code, song_id, marked) VALUES ($1,$2,$3)
       ON CONFLICT (game_code, song_id) DO UPDATE SET marked=EXCLUDED.marked, marked_at=now()`,
      [code, songId, !!marked],
    );
  return c.json({ ok: true });
});

app.delete('/api/games/:code/players/:id', async (c) => {
  const code = c.req.param('code').toUpperCase();
  if (!(await checkHost(c, code))) return c.json({ error: 'Only the host can do that' }, 403);
  await q('DELETE FROM players WHERE id=$1 AND game_code=$2', [c.req.param('id'), code]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------- polling ----

let songIndex = null;
async function getIndex() {
  if (!songIndex) {
    const { rows } = await q('SELECT id, title, artist, artists FROM songs');
    songIndex = buildIndex(rows);
  }
  return songIndex;
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// Fetch triple j plays in [start, end], newest first, stopping once we pass start.
async function fetchPlays(start, end) {
  const out = [];
  const to = day(Math.min(end, Date.now()) + 86400000);
  for (let offset = 0; offset < 2000; offset += 100) {
    const url = `${PLAYS_API}?station=triplej&order=desc&limit=100&offset=${offset}&from=${day(start)}&to=${to}`;
    const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`plays API ${res.status}`);
    const data = await res.json();
    const items = data.items || [];
    let passedStart = false;
    for (const it of items) {
      const t = Date.parse(it.played_time);
      if (t < start) { passedStart = true; continue; }
      if (t > end) continue;
      const rec = it.recording || {};
      out.push({
        at: t,
        title: rec.title || it.summary?.title || '',
        artist: it.summary?.artist || (rec.artists || []).map((a) => a.name).join(', '),
        artists: (rec.artists || []).map((a) => a.name),
      });
    }
    if (passedStart || items.length < 100) break;
  }
  return out;
}

async function poll({ force = false } = {}) {
  const s = await getSettings();
  const now = Date.now();
  if (!force && (now < s.start - 10 * 60000 || now > s.end + 60 * 60000)) {
    return { skipped: 'outside countdown window' };
  }
  const plays = await fetchPlays(s.start, s.end);
  const idx = await getIndex();
  let matched = 0;
  for (const p of plays) {
    const songId = matchPlay(idx, p);
    if (songId) matched++;
    await q(
      `INSERT INTO plays (played_at, artist, title, song_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (played_at) DO UPDATE SET song_id = COALESCE(plays.song_id, EXCLUDED.song_id)`,
      [new Date(p.at), p.artist.slice(0, 300), p.title.slice(0, 300), songId],
    );
  }
  const result = { fetched: plays.length, matched };
  await q(
    `INSERT INTO settings (key, value) VALUES ('last_poll', $1), ('last_poll_result', $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [new Date().toISOString(), JSON.stringify(result)],
  );
  return result;
}

// Poll at most every ~40s while the countdown is on, triggered by page views.
// The UPDATE ... RETURNING claims the slot so concurrent requests don't all poll.
async function maybePoll() {
  const s = await getSettings();
  const now = Date.now();
  if (now < s.start - 5 * 60000 || now > s.end + 60 * 60000) return;
  const claim = await q(
    `INSERT INTO settings (key, value) VALUES ('poll_claim', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
     WHERE settings.value::timestamptz < $1::timestamptz - interval '40 seconds'
     RETURNING key`,
    [new Date(now).toISOString()],
  );
  if (!claim.rowCount) return;
  try { await poll(); } catch (e) { console.error('lazy poll failed', e.message); }
}

// Called every minute by the Neon schedule trigger (via neon/poller.mjs),
// which authenticates with the shared ADMIN_SECRET.
app.post('/api/poll', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  try {
    const r = await poll();
    console.log('poll', JSON.stringify(r));
    return c.json(r);
  } catch (e) {
    console.error('poll failed', e);
    await q(
      `INSERT INTO settings (key, value) VALUES ('last_poll_result', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ error: String(e.message || e) })],
    );
    return c.json({ error: String(e.message || e) }, 502);
  }
});

// -------------------------------------------------------- site admin ----
// Protected by the ADMIN_SECRET environment variable (x-admin-secret header).

app.get('/api/admin/status', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const s = await getSettings();
  const counts = await q(`SELECT (SELECT count(*) FROM songs)::int AS songs, (SELECT count(*) FROM plays)::int AS plays,
    (SELECT count(*) FROM plays WHERE song_id IS NULL)::int AS unmatched, (SELECT count(*) FROM games)::int AS games,
    (SELECT count(*) FROM players)::int AS players`);
  return c.json({ ...s, ...counts.rows[0] });
});

app.post('/api/admin/poll', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  return c.json(await poll({ force: true }));
});

app.post('/api/admin/settings', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const body = await c.req.json().catch(() => ({}));
  for (const key of ['countdown_start', 'countdown_end']) {
    if (body[key] === undefined) continue;
    if (Number.isNaN(Date.parse(body[key]))) return c.json({ error: `bad ${key}` }, 400);
    await q(`INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [key, new Date(body[key]).toISOString()]);
  }
  return c.json(await getSettings());
});

// Clear recorded plays (e.g. after a rehearsal against a normal day's plays).
app.post('/api/admin/clear-plays', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  const r = await q('DELETE FROM plays');
  return c.json({ deleted: r.rowCount });
});

// Re-scrape the official voting list from the voting site.
app.post('/api/admin/sync-songs', async (c) => {
  if (!requireAdmin(c)) return c.json({ error: 'forbidden' }, 403);
  let list;
  const body = await c.req.json().catch(() => null);
  if (Array.isArray(body)) {
    list = body; // [{id,title,artist,artists,aus,spotify_id}]
  } else {
    const html = await (await fetch(VOTING_PAGE, { headers: { 'user-agent': UA } })).text();
    list = parseVotingPage(html);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const s of list) {
      await client.query(
        `INSERT INTO songs (id, title, artist, artists, aus, spotify_id) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, artist=EXCLUDED.artist, artists=EXCLUDED.artists,
           aus=EXCLUDED.aus, spotify_id=EXCLUDED.spotify_id`,
        [s.id, s.title, s.artist, s.artists || [], !!s.aus, s.spotify_id || null],
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  songIndex = null;
  return c.json({ songs: list.length });
});

export function parseVotingPage(html) {
  const marker = 'var officialList = ';
  const i = html.indexOf(marker);
  if (i < 0) throw new Error('officialList not found on voting page');
  // Find the end of the JSON object by bracket matching (strings aware).
  let depth = 0, inStr = false, esc = false, j = i + marker.length;
  for (; j < html.length; j++) {
    const ch = html[j];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') { depth--; if (depth === 0) { j++; break; } }
  }
  const obj = JSON.parse(html.slice(i + marker.length, j));
  return Object.values(obj)
    .filter((x) => x.is_active)
    .map((x) => ({
      id: x.id,
      title: x.title,
      artist: x.artist_name,
      artists: (x.artists || []).sort((a, b) => a.pivot.order - b.pivot.order).map((a) => a.title),
      aus: !!x.aus,
      spotify_id: x.spotify_track_id || null,
    }));
}

app.get('/api/health', (c) => c.json({ ok: true }));
app.notFound((c) => c.json({ error: 'not found' }, 404));
app.onError((e, c) => {
  console.error(e);
  return c.json({ error: 'Server error' }, 500);
});

export default app;
