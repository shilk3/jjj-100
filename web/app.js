// Hottest 100 Bingo frontend: a dependency-free single page app.
const API = (window.API_BASE || '') + '/api';
const app = document.getElementById('app');

// ------------------------------------------------------------ helpers ----
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, el = document) => el.querySelector(sel);
const fold = (s) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

async function copy(text, msg = 'Copied!') {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { prompt('Copy this:', text); }
}

function confetti() {
  const box = document.createElement('div');
  box.className = 'confetti';
  const colors = ['#ff5a36', '#ffb020', '#2bd4a4', '#7c6cff', '#f4f1ff'];
  for (let i = 0; i < 140; i++) {
    const p = document.createElement('i');
    p.style.left = Math.random() * 100 + 'vw';
    p.style.background = colors[i % colors.length];
    p.style.animationDuration = 2 + Math.random() * 2.5 + 's';
    p.style.animationDelay = Math.random() * 0.8 + 's';
    box.appendChild(p);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 6000);
}

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDate = (ms) => new Date(ms).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
function fmtLeft(ms) {
  if (ms <= 0) return 'now';
  const d = Math.floor(ms / 864e5), h = Math.floor(ms / 36e5) % 24, m = Math.floor(ms / 6e4) % 60, s = Math.floor(ms / 1e3) % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

// --------------------------------------------------------- local store ----
const STORE = 'h100bingo.v1';
const store = {
  load() { try { return JSON.parse(localStorage.getItem(STORE)) || { games: {} }; } catch { return { games: {} }; } },
  save(d) { localStorage.setItem(STORE, JSON.stringify(d)); },
  game(code) { return this.load().games[code] || null; },
  setGame(code, patch) { const d = this.load(); d.games[code] = { ...(d.games[code] || {}), ...patch }; this.save(d); },
};

// ------------------------------------------------------------- catalog ----
// Two sheets: songs (ids) and artists (normalised-name keys).
let songs = null; // Map id -> {id,title,artist,aus,key}
let songArr = [];
let artists = null; // Map key -> {key,name,songs,aus,search}
let artistArr = [];
async function loadCatalog() {
  if (songs) return;
  const [srows, arows] = await Promise.all([api('/songs'), api('/artists')]);
  songArr = srows.map(([id, title, artist, aus]) => ({ id, title, artist, aus: !!aus, search: fold(title + ' ' + artist) }));
  songs = new Map(songArr.map((s) => [s.id, s]));
  artistArr = arows.map(([key, name, n, aus]) => ({ key, name, songs: n, aus: !!aus, search: fold(name) }));
  artists = new Map(artistArr.map((a) => [a.key, a]));
}

const shortTitle = (t) => t.replace(/\s*\[triple j Like A Version.*?\]/i, ' (LAV)');
const SHEETS = {
  songs: {
    label: 'Songs', icon: '🎵', empty: 0, noun: 'song',
    items: () => songArr, get: (id) => songs.get(id), id: (s) => s.id,
    title: (s) => shortTitle(s.title), sub: (s) => s.artist,
  },
  artists: {
    label: 'Artists', icon: '🎤', empty: '', noun: 'artist',
    items: () => artistArr, get: (k) => artists.get(k), id: (a) => a.key,
    title: (a) => a.name, sub: (a) => `${a.songs} song${a.songs > 1 ? 's' : ''} on the list`,
  },
};

// --------------------------------------------------------------- state ----
const S = {
  code: null,
  data: null,       // game state from API
  boards: null,     // {songs: [...25], artists: [...25]} while editing
  sheet: 'songs',   // which sheet is showing
  sel: null,        // selected cell index
  tab: 'board',
  q: '',
  filter: 'all',    // all | aus | free
  hostQ: '',
  seenHits: new Set(),
  timer: null,
  clock: null,
  saveTimer: null,
  saveState: '',
  skewMs: 0,
};

// -------------------------------------------------------------- router ----
function route() {
  clearInterval(S.timer); clearInterval(S.clock);
  const h = location.hash.replace(/^#\/?/, '');
  const m = h.match(/^g\/([A-Za-z0-9]+)(?:\?(.*))?$/);
  if (m) {
    const code = m[1].toUpperCase();
    const params = new URLSearchParams(m[2] || '');
    if (params.get('p') && params.get('t')) {
      store.setGame(code, { playerId: params.get('p'), playerToken: params.get('t'), ...(params.get('a') ? { adminToken: params.get('a') } : {}) });
      history.replaceState(null, '', `#/g/${code}`);
    }
    openGame(code);
  } else {
    S.code = null;
    renderHome();
  }
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- home ----
function renderHome() {
  document.title = 'Hottest 100 Bingo';
  const mine = Object.entries(store.load().games);
  app.innerHTML = `
  <div class="wrap">
    <header class="top"><a class="brand" href="#/">HOTTEST 100 <span>BINGO</span></a></header>
    <section class="hero">
      <h1>Hottest 100 <span>Bingo</span></h1>
      <p>Fill two 5×5 cards from the voting list: one with 25 songs, one with 25 artists. They tick off automatically as triple j plays them in the countdown. First to complete a line on either card wins it.</p>
    </section>
    <div class="homegrid">
      <form class="card" id="create">
        <h2>Start a game</h2>
        <div class="field"><label for="gname">Game name</label><input class="input" id="gname" maxlength="60" placeholder="e.g. Backyard BBQ crew" /></div>
        <div class="field"><label for="pname">Your name</label><input class="input" id="pname" maxlength="40" required placeholder="Your name" /></div>
        <button class="btn" type="submit">Create game</button>
      </form>
      <form class="card" id="join">
        <h2>Join a game</h2>
        <div class="field"><label for="jcode">Game code</label><input class="input" id="jcode" maxlength="8" required placeholder="ABCDE" style="text-transform:uppercase;letter-spacing:3px" /></div>
        <div class="field"><label for="jname">Your name</label><input class="input" id="jname" maxlength="40" required placeholder="Your name" /></div>
        <button class="btn" type="submit">Join</button>
      </form>
    </div>
    ${mine.length ? `<div class="mygames"><div class="section-title">Your games</div>${mine.map(([code, g]) => `<a href="#/g/${esc(code)}">${esc(g.name || code)} · ${esc(code)}</a>`).join('')}</div>` : ''}
    <ol class="steps">
      <li>Create a game and send the invite link to your friends.</li>
      <li>Everyone fills a song card (25 different songs) and an artist card (25 different artists) from the official voting list. Cards stay hidden from each other until they're locked.</li>
      <li>Cards lock when the countdown starts, and tick off live as triple j plays songs. An artist square ticks when any song crediting them is played (features count).</li>
      <li>Late? You can still join during the countdown. Lock in your cards and anything played from then on counts.</li>
      <li>First to get a full row, column or diagonal wins. There's a winner for each card.</li>
    </ol>
    <p class="footer">An unofficial game for friends. Not affiliated with triple j or the ABC.</p>
  </div>`;

  $('#create').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    try {
      const r = await api('/games', { method: 'POST', body: { name: $('#gname').value, playerName: $('#pname').value } });
      store.setGame(r.code, { playerId: r.playerId, playerToken: r.playerToken, adminToken: r.adminToken, name: $('#gname').value || 'Hottest 100 Bingo' });
      location.hash = `#/g/${r.code}`;
    } catch (err) { toast(err.message); btn.disabled = false; }
  };
  $('#join').onsubmit = (e) => {
    e.preventDefault();
    const code = $('#jcode').value.trim().toUpperCase();
    sessionStorage.setItem('pendingName', $('#jname').value.trim());
    location.hash = `#/g/${code}`;
  };
}


// ---------------------------------------------------------------- game ----
async function openGame(code) {
  if (S.code !== code) {
    Object.assign(S, { code, data: null, boards: null, sel: null, tab: 'board', sheet: 'songs', seenHits: new Set(), q: '', hostQ: '' });
  }
  app.innerHTML = `<div class="wrap"><header class="top"><a class="brand" href="#/">HOTTEST 100 <span>BINGO</span></a></header><p class="muted">Loading…</p></div>`;
  try {
    await Promise.all([loadCatalog(), refresh(true)]);
  } catch (err) {
    app.innerHTML = `<div class="wrap"><header class="top"><a class="brand" href="#/">HOTTEST 100 <span>BINGO</span></a></header><div class="card"><p>${esc(err.message)}</p><a href="#/">Back home</a></div></div>`;
    return;
  }
  // Joined via the home form? Join automatically.
  const pending = sessionStorage.getItem('pendingName');
  if (pending && !S.data.me) {
    sessionStorage.removeItem('pendingName');
    await join(pending);
  }
  render();
  schedule();
  S.clock = setInterval(tickClock, 1000);
}

function schedule() {
  clearInterval(S.timer);
  const c = S.data?.countdown;
  const now = Date.now() + S.skewMs;
  const live = c && now > c.start - 15 * 60e3 && now < c.end + 2 * 3600e3;
  S.timer = setInterval(async () => {
    if (document.hidden) return;
    // Don't redraw under someone who is mid-search in the picker.
    const typing = document.activeElement?.id === 'q' || document.activeElement?.id === 'hq';
    try { await refresh(); if (!typing) render(); } catch {}
  }, live ? 15000 : 60000);
}

const myPlayer = () => S.data.players.find((p) => p.id === S.data.me);
const editable = () => { const me = myPlayer(); return !!me && me.lockedAt == null; };
const hitKey = (sheet, id) => `${sheet}:${id}`;

async function refresh(first = false) {
  const g = store.game(S.code) || {};
  const qs = new URLSearchParams();
  if (g.playerId) { qs.set('player', g.playerId); qs.set('token', g.playerToken); }
  if (g.adminToken) qs.set('admin', g.adminToken);
  const data = await api(`/games/${S.code}?${qs}`);
  S.skewMs = data.now - Date.now();
  const wasStarted = S.data?.countdown.started;
  S.data = data;
  store.setGame(S.code, { name: data.game.name });
  const me = myPlayer();
  // Keep local edits while editing; otherwise sync from the server.
  if (me && (!S.boards || me.lockedAt != null)) S.boards = { songs: me.songs.board.slice(), artists: me.artists.board.slice() };
  if (first) {
    for (const p of data.players) for (const sh of ['songs', 'artists'])
      (p[sh].cells || []).forEach((c, i) => c && S.seenHits.add(hitKey(sh, p[sh].board[i])));
  }
  if (!wasStarted && data.countdown.started && !first) toast('The countdown has started! Cards are locked.');
  // Bingo celebration, once per card.
  if (me) for (const sh of ['songs', 'artists']) {
    const flag = `celebrated_${sh}`;
    if (me[sh].bingoAt && !store.game(S.code)?.[flag]) {
      store.setGame(S.code, { [flag]: true });
      setTimeout(() => { confetti(); toast(`BINGO on your ${SHEETS[sh].noun} card! 🎉`); }, 300);
    }
  }
}

async function join(name) {
  try {
    const r = await api(`/games/${S.code}/players`, { method: 'POST', body: { name } });
    store.setGame(S.code, { playerId: r.playerId, playerToken: r.playerToken });
    S.boards = null;
    S.tab = 'board';
    await refresh();
    toast(S.data.countdown.started ? `Welcome, ${name}! Fill your cards, then lock them in.` : `Welcome, ${name}! Now fill your cards.`);
  } catch (err) { toast(err.message); }
}

async function lockIn() {
  const empty = ['songs', 'artists'].map((sh) => 25 - S.boards[sh].filter(Boolean).length);
  const msg = empty.some(Boolean)
    ? `You still have ${empty[0]} empty song square(s) and ${empty[1]} empty artist square(s). Empty squares can never tick.\n\nLock in anyway?`
    : 'Lock in your cards? You can\'t change them afterwards. Only songs played from now on count for you.';
  if (!confirm(msg)) return;
  await flushSave();
  const g = store.game(S.code);
  try {
    await api(`/games/${S.code}/players/${g.playerId}/lock`, { method: 'POST', body: { token: g.playerToken } });
    await refresh();
    render();
    toast('Locked in! Anything played from now on counts for you.');
  } catch (err) { toast(err.message); }
}

function tickClock() {
  const el = $('#clock');
  if (!el || !S.data) return;
  const c = S.data.countdown;
  const now = Date.now() + S.skewMs;
  if (!c.started && now >= c.start) { refresh().then(() => { render(); schedule(); }); return; }
  el.textContent = fmtLeft(c.start - now);
}

// Rank players on one card: earliest bingo, then most ticks, then best line.
function ranked(sheet) {
  return S.data.players
    .filter((p) => p.lockedAt != null)
    .sort((a, b) => (a[sheet].bingoAt ?? Infinity) - (b[sheet].bingoAt ?? Infinity) ||
      b[sheet].hits - a[sheet].hits || b[sheet].best - a[sheet].best || a.name.localeCompare(b.name));
}

// Rough countdown position someone locked in at, e.g. "from #63".
function lockPos(p) {
  if (!p.late || p.lockedAt == null) return null;
  const n = S.data.timeline.filter((t) => t.at < p.lockedAt).length;
  return Math.max(1, 100 - n);
}

function sheetSwitch(attr, current, counts) {
  return `<div class="seg">${Object.entries(SHEETS).map(([k, sh]) =>
    `<button class="${current === k ? 'on' : ''}" data-${attr}="${k}">${sh.icon} ${sh.label}${counts ? ` <span class="muted">${counts[k]}</span>` : ''}</button>`).join('')}</div>`;
}

function render() {
  if (!S.data) return;
  const d = S.data;
  const me = myPlayer();
  const started = d.countdown.started;
  document.title = `${d.game.name} · Hottest 100 Bingo`;
  const tabs = [['board', me ? 'My cards' : 'Join']];
  if (started) tabs.push(['leaderboard', 'Leaderboard'], ['played', 'Played']);
  else tabs.push(['players', `Players (${d.players.length})`]);
  if (d.isAdmin) tabs.push(['host', 'Host tools']);
  if (!tabs.some(([k]) => k === S.tab)) S.tab = tabs[0][0];

  const winners = started ? ['songs', 'artists'].map((sh) => [sh, ranked(sh).find((p) => p[sh].bingoAt)]).filter(([, p]) => p) : [];
  const late = me && started && me.lockedAt == null;

  app.innerHTML = `
  <div class="wrap">
    <header class="top">
      <a class="brand" href="#/">HOTTEST 100 <span>BINGO</span></a>
      <button class="btn ghost small" id="invite">Invite friends · ${esc(d.game.code)}</button>
    </header>
    <div class="gamehead">
      <h1>${esc(d.game.name)}</h1>
      <div class="sub">${started
        ? `Countdown started ${fmtDate(d.countdown.start)} · ${d.timeline.length} songs played so far${d.countdown.lastPoll ? ` · updated ${fmtTime(Date.parse(d.countdown.lastPoll))}` : ''}`
        : `Countdown starts ${fmtDate(d.countdown.start)}`}</div>
    </div>
    <div class="mt"></div>
    ${winners.length ? `<div class="banner win"><div>${winners.map(([sh, p]) => `<div><b>🏆 ${SHEETS[sh].label} BINGO: ${esc(p.name)}</b> at ${fmtTime(p[sh].bingoAt)}</div>`).join('')}</div></div>` : ''}
    ${!started ? `<div class="banner"><div>Cards lock in <b class="clock" id="clock">${fmtLeft(d.countdown.start - Date.now() - S.skewMs)}</b></div><div class="sub">Other players' cards stay hidden until then.</div></div>` : ''}
    ${late ? `<div class="banner late"><div><b>You're joining mid-countdown.</b> Fill both cards, then lock them in. Only songs played after you lock in will count for you.</div><button class="btn" id="lockin">Lock in my cards</button></div>` : ''}
    <nav class="tabs">${tabs.map(([k, l]) => `<button class="tab ${S.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</nav>
    <main id="view"></main>
    <p class="footer">An unofficial game for friends. Not affiliated with triple j or the ABC.<br/>Songs tick off from triple j's public "recently played" feed.</p>
  </div>`;

  $('#invite').onclick = () => copy(`${location.origin}/#/g/${d.game.code}`, 'Invite link copied, send it to your friends');
  if ($('#lockin')) $('#lockin').onclick = lockIn;
  app.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; render(); }));

  const view = $('#view');
  if (S.tab === 'board') me ? renderBoardTab(view) : renderJoin(view);
  else if (S.tab === 'players') renderPlayers(view);
  else if (S.tab === 'leaderboard') renderLeaderboard(view);
  else if (S.tab === 'played') renderPlayed(view);
  else if (S.tab === 'host') renderHost(view);

  // Hits rendered so far don't pop again.
  for (const p of d.players) for (const sh of ['songs', 'artists'])
    (p[sh].cells || []).forEach((c, i) => c && S.seenHits.add(hitKey(sh, p[sh].board[i])));
}

function renderJoin(view) {
  const started = S.data.countdown.started;
  view.innerHTML = `
    <form class="card" id="joinform" style="max-width:460px">
      <h2 style="margin-top:0">Join ${esc(S.data.game.name)}</h2>
      ${started ? `<p class="sub">The countdown has already started, but you can still play. Songs that have already been played won't count for you.</p>` : ''}
      <div class="field"><label for="jn">Your name</label><input class="input" id="jn" maxlength="40" required placeholder="Your name" /></div>
      <button class="btn">Join game</button>
      <p class="sub">Already joined on another device? Open your personal link from that device (under "My cards").</p>
    </form>`;
  $('#joinform').onsubmit = async (e) => { e.preventDefault(); await join($('#jn').value.trim()); render(); };
}

// --------------------------------------------------------- board view ----
// hit: {at, pos} for songs, {at, n} for artists, or null.
function cellHTML(sheet, id, i, { edit, hit, lineCells, mini }) {
  const sh = SHEETS[sheet];
  const item = id ? sh.get(id) : null;
  if (!item) return `<div class="cell empty ${edit ? 'edit' : ''} ${S.sel === i && edit ? 'sel' : ''}" data-cell="${i}">${edit ? '+' : ''}</div>`;
  const isNew = hit && !S.seenHits.has(hitKey(sheet, id));
  const cls = ['cell', sheet === 'artists' && 'artist', edit && 'edit', S.sel === i && edit && 'sel', hit && 'hit', lineCells?.has(i) && 'line', isNew && !mini && 'new'].filter(Boolean).join(' ');
  const tag = hit ? (sheet === 'songs' ? (hit.pos ? '#' + hit.pos : '✓') : hit.n > 1 ? `✓ ×${hit.n}` : '✓') : '';
  return `<div class="${cls}" data-cell="${i}" title="${esc(sh.title(item))}${sheet === 'songs' ? ` by ${esc(item.artist)}` : ''}${hit ? ` (first counted ${fmtTime(hit.at)})` : ''}">
    ${hit ? `<span class="pos">${tag}</span>` : ''}
    <div class="t">${esc(sh.title(item))}</div>
    ${sheet === 'songs' ? `<div class="a">${esc(item.artist)}</div>` : ''}
    ${edit ? `<button class="x" data-rm="${i}" aria-label="Remove">✕</button>` : ''}
  </div>`;
}

function boardHTML(sheet, board, opts = {}) {
  return `<div class="board">${board.map((id, i) => cellHTML(sheet, id, i, { ...opts, hit: opts.cells?.[i] })).join('')}</div>`;
}

function renderBoardTab(view) {
  const me = myPlayer();
  const counts = { songs: `${S.boards.songs.filter(Boolean).length}/25`, artists: `${S.boards.artists.filter(Boolean).length}/25` };
  if (!editable()) {
    const sheet = S.sheet;
    const p = me[sheet];
    const lineCells = new Set((p.lines || []).flatMap((l) => l.cells));
    const rank = ranked(sheet).findIndex((x) => x.id === me.id) + 1;
    const away = !p.bingoAt && p.best === 4 ? oneAway(me, sheet) : [];
    const from = lockPos(me);
    view.innerHTML = `
      ${sheetSwitch('sheet', sheet, { songs: `${me.songs.hits}/25`, artists: `${me.artists.hits}/25` })}
      <div class="boardlayout">
        <div>${boardHTML(sheet, S.boards[sheet], { cells: p.cells, lineCells })}</div>
        <div class="card">
          <div class="section-title" style="margin-top:0">Your ${SHEETS[sheet].noun} card</div>
          <p style="font-size:28px;margin:0;font-family:var(--display)">${p.bingoAt ? 'BINGO! 🎉' : `${p.hits}/25 ticked`}</p>
          <p class="muted">${p.bingoAt ? `Line completed at ${fmtTime(p.bingoAt)}. ` : ''}Best line: ${p.best}/5 · Rank ${rank || '-'} of ${ranked(sheet).length}
            ${from ? `<br/>You locked in at ${fmtTime(me.lockedAt)} (around #${from}); only plays from then count.` : ''}</p>
          ${away.length ? `<p><b>One away!</b> Watch out for:</p><ul>${away.map((id) => `<li>${esc(SHEETS[sheet].title(SHEETS[sheet].get(id)))}${sheet === 'songs' ? ` by ${esc(songs.get(id).artist)}` : ''}</li>`).join('')}</ul>` : ''}
          <div class="section-title">Latest plays</div>
          ${recentPlaysHTML(5)}
        </div>
      </div>`;
    bindSheetSwitch(view, 'sheet', (k) => { S.sheet = k; renderBoardTab(view); });
    return;
  }

  const sheet = S.sheet;
  const board = S.boards[sheet];
  const g = store.game(S.code);
  const personal = `${location.origin}/#/g/${S.code}?p=${g.playerId}&t=${g.playerToken}${g.adminToken ? `&a=${g.adminToken}` : ''}`;
  view.innerHTML = `
    ${sheetSwitch('sheet', sheet, counts)}
    <div class="boardlayout">
      <div>
        ${boardHTML(sheet, board, { edit: true })}
        <div class="boardtools">
          <button class="btn ghost small" id="random">🎲 Fill empty squares</button>
          <button class="btn ghost small" id="shuffle">🔀 Shuffle</button>
          <button class="btn danger small" id="clear">Clear</button>
          <span class="save" id="save">${counts[sheet]} · ${S.saveState || 'Saved'}</span>
        </div>
        <p class="sub">${sheet === 'songs'
          ? 'Pick 25 different songs.'
          : 'Pick 25 different artists. A square ticks when any song crediting that artist is played, features included.'}
          Tap a ${SHEETS[sheet].noun} to add it to the selected square, or the next empty one. Tap two squares to swap them. Tap a square to show its ✕ to remove it.
          Want to play on another device? <a href="#" id="mylink">Copy your personal link</a>.</p>
      </div>
      <div class="picker card">
        <input class="input" id="q" placeholder="Search ${SHEETS[sheet].items().length.toLocaleString()} ${SHEETS[sheet].noun}s${sheet === 'songs' ? ' or artists' : ''}…" value="${esc(S.q)}" autocomplete="off" />
        <div class="filters">
          ${[['all', 'All'], ['aus', '🇦🇺 Australian'], ['free', 'Not on my card']].map(([k, l]) => `<button class="chip ${S.filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}
        </div>
        <div class="songlist" id="songlist"></div>
        <div class="count" id="count"></div>
      </div>
    </div>`;

  renderPicker();
  bindSheetSwitch(view, 'sheet', (k) => { S.sheet = k; S.sel = null; S.q = ''; renderBoardTab(view); });
  $('#q').oninput = (e) => { S.q = e.target.value; renderPicker(); };
  view.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { S.filter = b.dataset.f; renderBoardTab(view); }));
  $('#mylink').onclick = (e) => { e.preventDefault(); copy(personal, 'Personal link copied. Keep it private, it lets anyone edit your cards.'); };

  view.querySelectorAll('[data-cell]').forEach((el) => (el.onclick = (e) => {
    if (e.target.closest('[data-rm]')) return;
    const i = +el.dataset.cell;
    const jump = S.sel === null && !board[i] && window.innerWidth <= 820;
    if (S.sel === null) S.sel = i;
    else if (S.sel === i) S.sel = null;
    else {
      [board[S.sel], board[i]] = [board[i], board[S.sel]];
      S.sel = null;
      saveBoards();
    }
    renderBoardTab(view);
    // On phones the list sits below the card: jump to it.
    if (jump) { $('.picker').scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#q').focus({ preventScroll: true }); }
  }));
  view.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => {
    board[+b.dataset.rm] = SHEETS[sheet].empty; S.sel = null; saveBoards(); renderBoardTab(view);
  }));
  $('#random').onclick = () => {
    const used = new Set(board);
    const pool = filteredItems('').filter((x) => !used.has(SHEETS[sheet].id(x)) && !alreadyPlayed(sheet, SHEETS[sheet].id(x)));
    for (let i = 0; i < 25; i++) {
      if (board[i] || !pool.length) continue;
      board[i] = SHEETS[sheet].id(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }
    saveBoards(); renderBoardTab(view);
  };
  $('#shuffle').onclick = () => {
    for (let i = 24; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [board[i], board[j]] = [board[j], board[i]]; }
    saveBoards(); renderBoardTab(view);
  };
  $('#clear').onclick = () => {
    if (confirm(`Clear your whole ${SHEETS[sheet].noun} card?`)) { S.boards[sheet] = Array(25).fill(SHEETS[sheet].empty); saveBoards(); renderBoardTab(view); }
  };
}

function bindSheetSwitch(view, attr, fn) {
  view.querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = () => fn(b.dataset[attr])));
}

// For late joiners: songs that have already been played can never tick, so
// they're greyed out. (Artists can still be played again, so they stay.)
const playedSong = (id) => S.data.played.find((p) => p.songId === id);
const alreadyPlayed = (sheet, id) => sheet === 'songs' && S.data.countdown.started && !!playedSong(id);

function filteredItems(q) {
  const sheet = S.sheet;
  const terms = fold(q).split(/\s+/).filter(Boolean);
  const onBoard = new Set(S.boards?.[sheet] || []);
  return SHEETS[sheet].items().filter((x) =>
    (S.filter !== 'aus' || x.aus) &&
    (S.filter !== 'free' || !onBoard.has(SHEETS[sheet].id(x))) &&
    terms.every((t) => x.search.includes(t)));
}

function renderPicker() {
  const list = $('#songlist');
  if (!list) return;
  const sheet = S.sheet;
  const sh = SHEETS[sheet];
  const res = filteredItems(S.q);
  const onBoard = new Set(S.boards[sheet]);
  const shown = res.slice(0, 300);
  const artistPlays = new Map(S.data.playedArtists.map((a) => [a.key, a.n]));
  list.innerHTML = shown.map((x) => {
    const id = sh.id(x);
    const used = onBoard.has(id);
    const gone = alreadyPlayed(sheet, id);
    const note = gone ? ` <span class="tag">· played ${playedSong(id).pos ? '#' + playedSong(id).pos : 'already'}</span>`
      : sheet === 'artists' && artistPlays.get(id) ? ` <span class="tag">· played ${artistPlays.get(id)}× so far</span>` : '';
    return `<button class="song ${used || gone ? 'used' : ''}" data-pick="${esc(id)}" ${gone ? 'disabled' : ''}>
      <div class="meta"><div class="t">${esc(sh.title(x))}</div><div class="a">${esc(sh.sub(x))} ${x.aus ? '<span class="tag">· AUS</span>' : ''}${note}</div></div>
      <span class="add">${used ? '✓' : gone ? '' : '+'}</span>
    </button>`;
  }).join('') || `<p class="muted" style="padding:12px">Nothing matches "${esc(S.q)}".</p>`;
  $('#count').textContent = res.length > shown.length ? `Showing ${shown.length} of ${res.length}, search to narrow down` : `${res.length} ${sh.noun}${res.length === 1 ? '' : 's'}`;
  list.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = () => addItem(sheet === 'songs' ? +b.dataset.pick : b.dataset.pick)));
}

function addItem(id) {
  const sheet = S.sheet;
  const board = S.boards[sheet];
  if (board.includes(id)) { toast(`That ${SHEETS[sheet].noun} is already on your card`); return; }
  const i = S.sel ?? board.indexOf(SHEETS[sheet].empty);
  if (i < 0) { toast('Card full. Select a square to replace it.'); return; }
  board[i] = id;
  S.sel = null;
  saveBoards();
  const scroll = $('#songlist')?.scrollTop;
  renderBoardTab($('#view'));
  if (scroll) $('#songlist').scrollTop = scroll;
  if (S.q) $('#q').focus();
}

let savePromise = null;
function saveBoards() {
  S.saveState = 'Saving…';
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(() => { savePromise = doSave(); }, 500);
  const el = $('#save');
  if (el) el.textContent = `${S.boards[S.sheet].filter(Boolean).length}/25 · Saving…`;
}
async function doSave() {
  const g = store.game(S.code);
  try {
    await api(`/games/${S.code}/players/${g.playerId}`, { method: 'PUT', body: { token: g.playerToken, board: S.boards.songs, artistBoard: S.boards.artists } });
    S.saveState = 'Saved';
    const me = myPlayer();
    if (me) for (const sh of ['songs', 'artists']) { me[sh].board = S.boards[sh].slice(); me[sh].filled = S.boards[sh].filter(Boolean).length; }
  } catch (err) {
    S.saveState = 'Not saved';
    toast(err.message);
  }
  const el = $('#save');
  if (el) el.textContent = `${S.boards[S.sheet].filter(Boolean).length}/25 · ${S.saveState}`;
}
async function flushSave() {
  if (S.saveState === 'Saving…') { clearTimeout(S.saveTimer); await doSave(); }
  else if (savePromise) await savePromise;
}

const LINES = (() => {
  const l = [];
  for (let r = 0; r < 5; r++) l.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
  for (let c = 0; c < 5; c++) l.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
  l.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
  return l;
})();

function oneAway(p, sheet) {
  const { board, cells } = p[sheet];
  const need = new Set();
  for (const l of LINES) {
    const missing = l.filter((i) => !cells[i]);
    if (missing.length === 1 && board[missing[0]]) need.add(board[missing[0]]);
  }
  return [...need];
}

function recentPlaysHTML(n) {
  const tl = S.data.timeline.slice(-n).reverse();
  if (!tl.length) return `<p class="muted">Nothing yet. Plays show up here within a minute or so of triple j playing them.</p>`;
  return `<ul class="tl">${tl.map(playItem).join('')}</ul>`;
}

// Who a play counts for: their card has it and they'd locked in by then.
function whoHas(t) {
  const counts = (p) => p.lockedAt != null && p.lockedAt <= t.at;
  const bySong = t.songId ? S.data.players.filter((p) => counts(p) && p.songs.board?.includes(t.songId)).map((p) => p.name) : [];
  const byArtist = S.data.players.filter((p) => counts(p) && t.artistKeys.some((k) => p.artists.board?.includes(k))).map((p) => p.name);
  return { bySong, byArtist };
}

function playItem(t) {
  const { bySong, byArtist } = whoHas(t);
  const bits = [];
  if (bySong.length) bits.push(`🎵 ${bySong.map(esc).join(', ')}`);
  if (byArtist.length) bits.push(`🎤 ${byArtist.map(esc).join(', ')}`);
  return `<li><span class="num">${t.pos ? '#' + t.pos : ''}</span>
    <div class="meta"><div><b>${esc(t.title)}</b> · ${esc(t.artist)}</div>
    ${bits.length ? `<div class="who">${bits.join(' · ')}</div>` : `<div class="off">${t.songId ? 'Not on anyone\'s cards' : 'Not on the voting list'}</div>`}</div>
    <span class="off">${fmtTime(t.at)}</span></li>`;
}

// ------------------------------------------------------- other views ----
function renderPlayers(view) {
  const d = S.data;
  view.innerHTML = `
    <div class="card">
      <div class="players">${d.players.map((p) => {
        const ready = p.songs.filled === 25 && p.artists.filled === 25;
        return `<span class="pchip ${ready ? 'ready' : ''}">${esc(p.name)} <span class="muted">${ready ? '✓ ready' : `🎵 ${p.songs.filled}/25 · 🎤 ${p.artists.filled}/25`}</span></span>`;
      }).join('')}</div>
      <p class="sub mt">Cards are revealed when the countdown starts. Invite more friends with the link above.</p>
    </div>`;
}

function renderLeaderboard(view) {
  const d = S.data;
  const sheet = S.sheet;
  const list = ranked(sheet);
  const picking = d.players.filter((p) => p.lockedAt == null);
  view.innerHTML = `
    ${sheetSwitch('lb', sheet)}
    <div class="card" style="overflow-x:auto">
      <table class="lb">
        <tr><th></th><th>Player</th><th>Ticked</th><th>Best line</th><th>Bingo</th></tr>
        ${list.map((p, i) => {
          const s = p[sheet];
          const from = lockPos(p);
          return `<tr>
          <td class="rank">${i + 1}</td>
          <td><b>${esc(p.name)}</b>${p.id === d.me ? ' <span class="muted">(you)</span>' : ''}${from ? `<div class="sub">joined late, from ~#${from}</div>` : ''}</td>
          <td><span class="bar"><i style="width:${(s.hits / 25) * 100}%"></i></span>${s.hits}</td>
          <td>${s.best}/5</td>
          <td class="${s.bingoAt ? 'bingo' : 'muted'}" style="white-space:nowrap">${s.bingoAt ? `BINGO ${fmtTime(s.bingoAt)}` : 'not yet'}</td>
        </tr>`;
        }).join('')}
      </table>
      ${picking.length ? `<p class="sub">Still picking their cards: ${picking.map((p) => esc(p.name)).join(', ')}</p>` : ''}
    </div>
    <div class="boards">
      ${list.map((p) => `<div class="card mini">
        <h3><span>${esc(p.name)}</span><span class="muted">${p[sheet].hits}/25</span></h3>
        ${boardHTML(sheet, p[sheet].board, { cells: p[sheet].cells, lineCells: new Set((p[sheet].lines || []).flatMap((l) => l.cells)), mini: true })}
      </div>`).join('')}
    </div>`;
  bindSheetSwitch(view, 'lb', (k) => { S.sheet = k; renderLeaderboard(view); });
}

function renderPlayed(view) {
  const tl = S.data.timeline.slice().reverse();
  view.innerHTML = `<div class="card">
    ${tl.length ? `<ul class="tl">${tl.map(playItem).join('')}</ul>` : `<p class="muted">Nothing played yet. Songs appear here live during the countdown.</p>`}
  </div>`;
}

function renderHost(view) {
  const d = S.data;
  const sheet = S.sheet;
  const sh = SHEETS[sheet];
  const ticked = sheet === 'songs'
    ? new Map(d.played.map((p) => [p.songId, p.source]))
    : new Map(d.playedArtists.map((a) => [a.key, a.source]));
  const terms = fold(S.hostQ).split(/\s+/).filter(Boolean);
  const res = terms.length ? sh.items().filter((x) => terms.every((t) => x.search.includes(t))).slice(0, 30) : [];
  view.innerHTML = `
    <div class="card">
      <div class="section-title" style="margin-top:0">Players</div>
      <div class="players">${d.players.map((p) => `<span class="pchip">${esc(p.name)} <span class="muted">🎵 ${p.songs.filled} · 🎤 ${p.artists.filled}${p.lockedAt == null && d.countdown.started ? ' · picking' : ''}</span>${p.id !== d.me ? `<button data-kick="${p.id}" title="Remove">✕</button>` : ''}</span>`).join('')}</div>

      <div class="section-title">Fix a tick manually</div>
      <p class="sub">Squares tick automatically from triple j's play feed. If it misses one or gets one wrong, search for it and tick or untick it here. This only affects your game.</p>
      ${sheetSwitch('hs', sheet)}
      <input class="input" id="hq" placeholder="Search for ${sheet === 'songs' ? 'a song' : 'an artist'}…" value="${esc(S.hostQ)}" autocomplete="off" />
      <div class="songlist mt" style="max-height:360px">${res.map((x) => {
        const id = sh.id(x);
        const src = ticked.get(id);
        return `<div class="song"><div class="meta"><div class="t">${esc(sh.title(x))}</div><div class="a">${esc(sh.sub(x))}${src ? ` · <span style="color:var(--hit)">ticked (${src === 'host' ? 'by you' : 'auto'})</span>` : ''}</div></div>
          ${src ? `<button class="btn small danger" data-mark="${esc(id)}" data-v="0">Untick</button>` : `<button class="btn small" data-mark="${esc(id)}" data-v="1">Tick</button>`}
          <button class="btn small ghost" data-mark="${esc(id)}" data-v="reset" title="Go back to automatic">Auto</button></div>`;
      }).join('') || `<p class="muted" style="padding:12px">${terms.length ? 'No matches' : 'Type to search'}</p>`}</div>

      <div class="section-title">Your host link</div>
      <p class="sub">This link carries your host powers. <a href="#" id="hostlink">Copy it</a> to use another device.</p>
    </div>`;
  const hq = $('#hq');
  hq.oninput = (e) => { S.hostQ = e.target.value; const pos = hq.selectionStart; renderHost(view); $('#hq').focus(); $('#hq').setSelectionRange(pos, pos); };
  bindSheetSwitch(view, 'hs', (k) => { S.sheet = k; renderHost(view); });
  const g = store.game(S.code);
  $('#hostlink').onclick = (e) => { e.preventDefault(); copy(`${location.origin}/#/g/${S.code}?p=${g.playerId}&t=${g.playerToken}&a=${g.adminToken}`, 'Host link copied'); };
  view.querySelectorAll('[data-kick]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Remove this player and their cards?')) return;
    try { await api(`/games/${S.code}/players/${b.dataset.kick}`, { method: 'DELETE', headers: { 'x-admin-token': g.adminToken } }); await refresh(); render(); }
    catch (err) { toast(err.message); }
  }));
  view.querySelectorAll('[data-mark]').forEach((b) => (b.onclick = async () => {
    const v = b.dataset.v;
    const target = sheet === 'songs' ? { songId: +b.dataset.mark } : { artistKey: b.dataset.mark };
    try {
      await api(`/games/${S.code}/marks`, { method: 'POST', headers: { 'x-admin-token': g.adminToken }, body: { ...target, marked: v === 'reset' ? null : v === '1' } });
      await refresh(); render();
    } catch (err) { toast(err.message); }
  }));
}

route();
