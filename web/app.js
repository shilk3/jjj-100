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

// --------------------------------------------------------------- songs ----
let songs = null; // Map id -> {id,title,artist,aus,key}
let songArr = [];
async function loadSongs() {
  if (songs) return;
  const rows = await api('/songs');
  songArr = rows.map(([id, title, artist, aus]) => ({ id, title, artist, aus: !!aus, key: fold(title + ' ' + artist) }));
  songs = new Map(songArr.map((s) => [s.id, s]));
}

// --------------------------------------------------------------- state ----
const S = {
  code: null,
  data: null,       // game state from API
  board: null,      // my board while editing
  sel: null,        // selected cell index
  tab: 'board',
  q: '',
  filter: 'all',    // all | aus | mine-free
  hostQ: '',
  seenPlayed: new Set(),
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
      <p>Everyone picks 25 songs from the voting list for a 5×5 card. Songs tick off automatically as they're played in the countdown. The first person to complete a line wins.</p>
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
      <li>Everyone fills a 5×5 board from the official voting list. Boards stay hidden from each other until the countdown starts.</li>
      <li>Boards lock when the countdown starts. Songs tick off live as triple j plays them.</li>
      <li>First to get a full row, column or diagonal wins.</li>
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
    Object.assign(S, { code, data: null, board: null, sel: null, tab: 'board', seenPlayed: new Set(), q: '', hostQ: '' });
  }
  app.innerHTML = `<div class="wrap"><header class="top"><a class="brand" href="#/">HOTTEST 100 <span>BINGO</span></a></header><p class="muted">Loading…</p></div>`;
  try {
    await Promise.all([loadSongs(), refresh(true)]);
  } catch (err) {
    app.innerHTML = `<div class="wrap"><header class="top"><a class="brand" href="#/">HOTTEST 100 <span>BINGO</span></a></header><div class="card"><p>${esc(err.message)}</p><a href="#/">Back home</a></div></div>`;
    return;
  }
  // Joined via the home form? Join automatically.
  const pending = sessionStorage.getItem('pendingName');
  if (pending && !S.data.me && !S.data.countdown.locked) {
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
    try { await refresh(); render(); } catch {}
  }, live ? 15000 : 60000);
}

async function refresh(first = false) {
  const g = store.game(S.code) || {};
  const qs = new URLSearchParams();
  if (g.playerId) { qs.set('player', g.playerId); qs.set('token', g.playerToken); }
  if (g.adminToken) qs.set('admin', g.adminToken);
  const data = await api(`/games/${S.code}?${qs}`);
  S.skewMs = data.now - Date.now();
  const wasLocked = S.data?.countdown.locked;
  S.data = data;
  store.setGame(S.code, { name: data.game.name });
  const me = data.players.find((p) => p.id === data.me);
  // Keep local edits while editing; otherwise sync from server.
  if (me && (!S.board || data.countdown.locked)) S.board = me.board.slice();
  if (first) {
    S.seenPlayed = new Set(data.played.map((p) => p.songId));
    if (data.countdown.locked) S.tab = me ? 'board' : 'leaderboard';
  }
  if (!wasLocked && data.countdown.locked && !first) toast('The countdown has started! Boards are locked.');
  // Bingo celebration (once per game).
  if (me && me.bingoAt && !store.game(S.code)?.celebrated) {
    store.setGame(S.code, { celebrated: true });
    setTimeout(() => { confetti(); toast('BINGO! You got a line! 🎉'); }, 300);
  }
}

async function join(name) {
  try {
    const r = await api(`/games/${S.code}/players`, { method: 'POST', body: { name } });
    store.setGame(S.code, { playerId: r.playerId, playerToken: r.playerToken });
    S.board = null;
    await refresh();
    toast(`Welcome, ${name}! Now fill your board.`);
  } catch (err) { toast(err.message); }
}

function tickClock() {
  const el = $('#clock');
  if (!el || !S.data) return;
  const c = S.data.countdown;
  const now = Date.now() + S.skewMs;
  if (!c.locked && now >= c.start) { refresh().then(() => { render(); schedule(); }); return; }
  el.textContent = fmtLeft(c.start - now);
}

function myPlayer() { return S.data.players.find((p) => p.id === S.data.me); }
function playedMap() { return new Map(S.data.played.map((p) => [p.songId, p])); }

function render() {
  if (!S.data) return;
  const d = S.data;
  const me = myPlayer();
  const locked = d.countdown.locked;
  document.title = `${d.game.name} · Hottest 100 Bingo`;
  const tabs = me ? [['board', 'My board']] : locked ? [] : [['board', 'Join']];
  if (locked) tabs.push(['leaderboard', 'Leaderboard'], ['played', 'Played']);
  else tabs.push(['players', `Players (${d.players.length})`]);
  if (d.isAdmin) tabs.push(['host', 'Host tools']);
  if (!tabs.some(([k]) => k === S.tab)) S.tab = tabs[0][0];

  const winners = locked ? d.players.filter((p) => p.bingoAt) : [];
  const first = winners[0];

  app.innerHTML = `
  <div class="wrap">
    <header class="top">
      <a class="brand" href="#/">HOTTEST 100 <span>BINGO</span></a>
      <button class="btn ghost small" id="invite">Invite friends · ${esc(d.game.code)}</button>
    </header>
    <div class="gamehead">
      <h1>${esc(d.game.name)}</h1>
      <div class="sub">${locked
        ? `Countdown started ${fmtDate(d.countdown.start)} · ${d.played.length} songs from the list played so far${d.countdown.lastPoll ? ` · updated ${fmtTime(Date.parse(d.countdown.lastPoll))}` : ''}`
        : `Countdown starts ${fmtDate(d.countdown.start)}`}</div>
    </div>
    <div class="mt"></div>
    ${first ? `<div class="banner win"><div><b>🏆 BINGO! ${esc(first.name)}</b> got the first line at ${fmtTime(first.bingoAt)}${winners.length > 1 ? ` · ${winners.length - 1} more since` : ''}</div></div>` : ''}
    ${!locked ? `<div class="banner"><div>Boards lock in <b class="clock" id="clock">${fmtLeft(d.countdown.start - Date.now() - S.skewMs)}</b></div><div class="sub">Other players' boards stay hidden until then.</div></div>` : ''}
    <nav class="tabs">${tabs.map(([k, l]) => `<button class="tab ${S.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</nav>
    <main id="view"></main>
    <p class="footer">An unofficial game for friends. Not affiliated with triple j or the ABC.<br/>Songs tick off from triple j's public "recently played" feed.</p>
  </div>`;

  $('#invite').onclick = () => copy(`${location.origin}/#/g/${d.game.code}`, 'Invite link copied, send it to your friends');
  app.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; render(); }));

  const view = $('#view');
  if (S.tab === 'board') me ? renderBoardTab(view) : renderJoin(view);
  else if (S.tab === 'players') renderPlayers(view);
  else if (S.tab === 'leaderboard') renderLeaderboard(view);
  else if (S.tab === 'played') renderPlayed(view);
  else if (S.tab === 'host') renderHost(view);

  // Mark newly played songs as seen (after the pop animation is rendered).
  for (const p of d.played) S.seenPlayed.add(p.songId);
}

function renderJoin(view) {
  if (S.data.countdown.locked) {
    view.innerHTML = `<div class="card">The countdown has started, so it's too late to join. Check out the <a href="#" data-go="leaderboard">leaderboard</a>.</div>`;
    view.querySelector('[data-go]').onclick = (e) => { e.preventDefault(); S.tab = 'leaderboard'; render(); };
    return;
  }
  view.innerHTML = `
    <form class="card" id="joinform" style="max-width:420px">
      <h2 style="margin-top:0">Join ${esc(S.data.game.name)}</h2>
      <div class="field"><label for="jn">Your name</label><input class="input" id="jn" maxlength="40" required placeholder="Your name" /></div>
      <button class="btn">Join game</button>
      <p class="sub">Already joined on another device? Open your personal link from that device (under "My board").</p>
    </form>`;
  $('#joinform').onsubmit = async (e) => { e.preventDefault(); await join($('#jn').value.trim()); render(); };
}

// --------------------------------------------------------- board view ----
function cellHTML(id, i, { editable, played, lineCells, mini }) {
  const s = id ? songs.get(id) : null;
  if (!s) return `<div class="cell empty ${editable ? 'edit' : ''} ${S.sel === i && editable ? 'sel' : ''}" data-cell="${i}">${editable ? '+' : ''}</div>`;
  const p = played?.get(id);
  const isNew = p && !S.seenPlayed.has(id);
  const cls = ['cell', editable && 'edit', S.sel === i && editable && 'sel', p && 'hit', lineCells?.has(i) && 'line', isNew && !mini && 'new'].filter(Boolean).join(' ');
  return `<div class="${cls}" data-cell="${i}" title="${esc(s.title)} by ${esc(s.artist)}${p ? ` (played ${fmtTime(p.at)})` : ''}">
    ${p ? `<span class="pos">${p.pos ? '#' + p.pos : '✓'}</span>` : ''}
    <div class="t">${esc(s.title.replace(/\s*\[triple j Like A Version.*?\]/i, ' (LAV)'))}</div>
    <div class="a">${esc(s.artist)}</div>
    ${editable ? `<button class="x" data-rm="${i}" aria-label="Remove">✕</button>` : ''}
  </div>`;
}

function boardHTML(board, opts) {
  return `<div class="board">${board.map((id, i) => cellHTML(id, i, opts)).join('')}</div>`;
}

function renderBoardTab(view) {
  const d = S.data;
  const me = myPlayer();
  const locked = d.countdown.locked;
  const played = playedMap();
  const g = store.game(S.code);
  const personal = `${location.origin}/#/g/${S.code}?p=${g.playerId}&t=${g.playerToken}${g.adminToken ? `&a=${g.adminToken}` : ''}`;

  if (locked) {
    const lineCells = new Set((me.lines || []).flatMap((l) => l.cells));
    const rank = d.players.findIndex((p) => p.id === me.id) + 1;
    view.innerHTML = `
      <div class="boardlayout">
        <div>${boardHTML(S.board, { editable: false, played, lineCells })}</div>
        <div class="card">
          <div class="section-title" style="margin-top:0">Your game</div>
          <p style="font-size:28px;margin:0;font-family:var(--display)">${me.bingoAt ? 'BINGO! 🎉' : `${me.hits}/25 ticked`}</p>
          <p class="muted">${me.bingoAt ? `Line completed at ${fmtTime(me.bingoAt)}. ` : ''}Best line: ${me.best}/5 · Rank ${rank} of ${d.players.length}</p>
          ${!me.bingoAt && me.best === 4 ? `<p><b>One away!</b> Watch out for:</p><ul>${oneAway(me).map((id) => `<li>${esc(songs.get(id)?.title)} by ${esc(songs.get(id)?.artist)}</li>`).join('')}</ul>` : ''}
          <div class="section-title">Latest plays</div>
          ${recentPlaysHTML(5)}
        </div>
      </div>`;
    return;
  }

  const filled = S.board.filter(Boolean).length;
  view.innerHTML = `
    <div class="boardlayout">
      <div>
        ${boardHTML(S.board, { editable: true })}
        <div class="boardtools">
          <button class="btn ghost small" id="random">🎲 Fill empty squares</button>
          <button class="btn ghost small" id="shuffle">🔀 Shuffle</button>
          <button class="btn danger small" id="clear">Clear</button>
          <span class="save" id="save">${filled}/25 · ${S.saveState || 'Saved'}</span>
        </div>
        <p class="sub">Tap a song to add it to the selected square, or the next empty one. Tap two squares to swap them. Tap a square to show its ✕ to remove it.
          Want to play on another device? <a href="#" id="mylink">Copy your personal link</a>.</p>
      </div>
      <div class="picker card">
        <input class="input" id="q" placeholder="Search ${songArr.length.toLocaleString()} songs or artists…" value="${esc(S.q)}" autocomplete="off" />
        <div class="filters">
          ${[['all', 'All'], ['aus', '🇦🇺 Australian'], ['free', 'Not on my board']].map(([k, l]) => `<button class="chip ${S.filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}
        </div>
        <div class="songlist" id="songlist"></div>
        <div class="count" id="count"></div>
      </div>
    </div>`;

  renderSongList();
  $('#q').oninput = (e) => { S.q = e.target.value; renderSongList(); };
  view.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { S.filter = b.dataset.f; renderBoardTab(view); }));
  $('#mylink').onclick = (e) => { e.preventDefault(); copy(personal, 'Personal link copied. Keep it private, it lets anyone edit your board.'); };

  view.querySelectorAll('[data-cell]').forEach((el) => (el.onclick = (e) => {
    if (e.target.closest('[data-rm]')) return;
    const i = +el.dataset.cell;
    const jump = S.sel === null && !S.board[i] && window.innerWidth <= 820;
    if (S.sel === null) S.sel = i;
    else if (S.sel === i) S.sel = null;
    else {
      [S.board[S.sel], S.board[i]] = [S.board[i], S.board[S.sel]];
      S.sel = null;
      saveBoard();
    }
    renderBoardTab(view);
    // On phones the song list sits below the board: jump to it.
    if (jump) { $('.picker').scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#q').focus({ preventScroll: true }); }
  }));
  view.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => {
    S.board[+b.dataset.rm] = 0; S.sel = null; saveBoard(); renderBoardTab(view);
  }));
  $('#random').onclick = () => {
    const used = new Set(S.board);
    const pool = filteredSongs('').filter((s) => !used.has(s.id));
    for (let i = 0; i < 25; i++) {
      if (S.board[i] || !pool.length) continue;
      S.board[i] = pool.splice(Math.floor(Math.random() * pool.length), 1)[0].id;
    }
    saveBoard(); renderBoardTab(view);
  };
  $('#shuffle').onclick = () => {
    for (let i = 24; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [S.board[i], S.board[j]] = [S.board[j], S.board[i]]; }
    saveBoard(); renderBoardTab(view);
  };
  $('#clear').onclick = () => { if (confirm('Clear your whole board?')) { S.board = Array(25).fill(0); saveBoard(); renderBoardTab(view); } };
}

function filteredSongs(q) {
  const terms = fold(q).split(/\s+/).filter(Boolean);
  const onBoard = new Set(S.board || []);
  return songArr.filter((s) =>
    (S.filter !== 'aus' || s.aus) &&
    (S.filter !== 'free' || !onBoard.has(s.id)) &&
    terms.every((t) => s.key.includes(t)));
}

function renderSongList() {
  const list = $('#songlist');
  if (!list) return;
  const res = filteredSongs(S.q);
  const onBoard = new Set(S.board);
  const shown = res.slice(0, 300);
  list.innerHTML = shown.map((s) => `
    <button class="song ${onBoard.has(s.id) ? 'used' : ''}" data-song="${s.id}">
      <div class="meta"><div class="t">${esc(s.title)}</div><div class="a">${esc(s.artist)} ${s.aus ? '<span class="tag">· AUS</span>' : ''}</div></div>
      <span class="add">${onBoard.has(s.id) ? '✓' : '+'}</span>
    </button>`).join('') || `<p class="muted" style="padding:12px">No songs match "${esc(S.q)}".</p>`;
  $('#count').textContent = res.length > shown.length ? `Showing ${shown.length} of ${res.length}, search to narrow down` : `${res.length} songs`;
  list.querySelectorAll('[data-song]').forEach((b) => (b.onclick = () => addSong(+b.dataset.song)));
}

function addSong(id) {
  if (S.board.includes(id)) { toast('That song is already on your board'); return; }
  let i = S.sel ?? S.board.indexOf(0);
  if (i < 0) { toast('Board full. Select a square to replace it.'); return; }
  S.board[i] = id;
  S.sel = null;
  saveBoard();
  const scroll = $('#songlist')?.scrollTop;
  renderBoardTab($('#view'));
  if (scroll) $('#songlist').scrollTop = scroll;
  if (S.q) $('#q').focus();
}

function saveBoard() {
  S.saveState = 'Saving…';
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(async () => {
    const g = store.game(S.code);
    try {
      await api(`/games/${S.code}/players/${g.playerId}`, { method: 'PUT', body: { token: g.playerToken, board: S.board } });
      S.saveState = 'Saved';
      const me = myPlayer();
      if (me) { me.board = S.board.slice(); me.filled = S.board.filter(Boolean).length; }
    } catch (err) {
      S.saveState = 'Not saved';
      toast(err.message);
    }
    const el = $('#save');
    if (el) el.textContent = `${S.board.filter(Boolean).length}/25 · ${S.saveState}`;
  }, 500);
  const el = $('#save');
  if (el) el.textContent = `${S.board.filter(Boolean).length}/25 · Saving…`;
}

function oneAway(p) {
  const played = playedMap();
  const LINES = [];
  for (let r = 0; r < 5; r++) LINES.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
  for (let c = 0; c < 5; c++) LINES.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
  LINES.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
  const need = new Set();
  for (const l of LINES) {
    const missing = l.filter((i) => !played.has(p.board[i]));
    if (missing.length === 1 && p.board[missing[0]]) need.add(p.board[missing[0]]);
  }
  return [...need];
}

function recentPlaysHTML(n) {
  const tl = S.data.timeline.slice(-n).reverse();
  if (!tl.length) return `<p class="muted">Nothing yet. Plays show up here within a minute or so of triple j playing them.</p>`;
  return `<ul class="tl">${tl.map(playItem).join('')}</ul>`;
}

function playItem(t) {
  const who = t.songId ? S.data.players.filter((p) => p.board?.includes(t.songId)).map((p) => p.name) : [];
  return `<li><span class="num">${t.pos ? '#' + t.pos : ''}</span>
    <div class="meta"><div><b>${esc(t.title)}</b> · ${esc(t.artist)}</div>
    ${t.songId ? (who.length ? `<div class="who">On ${who.length} board${who.length > 1 ? 's' : ''}: ${who.map(esc).join(', ')}</div>` : `<div class="off">Not on anyone's board</div>`) : `<div class="off">Not matched to the voting list</div>`}</div>
    <span class="off">${fmtTime(t.at)}</span></li>`;
}

// ------------------------------------------------------- other views ----
function renderPlayers(view) {
  const d = S.data;
  view.innerHTML = `
    <div class="card">
      <div class="players">${d.players.map((p) => `<span class="pchip ${p.filled === 25 ? 'ready' : ''}">${esc(p.name)} <span class="muted">${p.filled === 25 ? '✓ ready' : `${p.filled}/25`}</span></span>`).join('')}</div>
      <p class="sub mt">Boards are revealed when the countdown starts. Invite more friends with the link above.</p>
    </div>`;
}

function renderLeaderboard(view) {
  const d = S.data;
  const played = playedMap();
  view.innerHTML = `
    <div class="card" style="overflow-x:auto">
      <table class="lb">
        <tr><th></th><th>Player</th><th>Ticked</th><th>Best line</th><th>Bingo</th></tr>
        ${d.players.map((p, i) => `<tr>
          <td class="rank">${i + 1}</td>
          <td><b>${esc(p.name)}</b>${p.id === d.me ? ' <span class="muted">(you)</span>' : ''}</td>
          <td><span class="bar"><i style="width:${(p.hits / 25) * 100}%"></i></span>${p.hits}</td>
          <td>${p.best}/5</td>
          <td class="${p.bingoAt ? 'bingo' : 'muted'}" style="white-space:nowrap">${p.bingoAt ? `BINGO ${fmtTime(p.bingoAt)}` : 'not yet'}</td>
        </tr>`).join('')}
      </table>
    </div>
    <div class="boards">
      ${d.players.map((p) => `<div class="card mini">
        <h3><span>${esc(p.name)}</span><span class="muted">${p.hits}/25</span></h3>
        ${boardHTML(p.board, { editable: false, played, lineCells: new Set((p.lines || []).flatMap((l) => l.cells)), mini: true })}
      </div>`).join('')}
    </div>`;
}

function renderPlayed(view) {
  const tl = S.data.timeline.slice().reverse();
  view.innerHTML = `<div class="card">
    ${tl.length ? `<ul class="tl">${tl.map(playItem).join('')}</ul>` : `<p class="muted">Nothing played yet. Songs appear here live during the countdown.</p>`}
  </div>`;
}

function renderHost(view) {
  const d = S.data;
  const played = playedMap();
  const terms = fold(S.hostQ).split(/\s+/).filter(Boolean);
  const res = terms.length ? songArr.filter((s) => terms.every((t) => s.key.includes(t))).slice(0, 30) : [];
  view.innerHTML = `
    <div class="card">
      <div class="section-title" style="margin-top:0">Players</div>
      <div class="players">${d.players.map((p) => `<span class="pchip">${esc(p.name)} <span class="muted">${p.filled}/25</span>${p.id !== d.me ? `<button data-kick="${p.id}" title="Remove">✕</button>` : ''}</span>`).join('')}</div>

      <div class="section-title">Fix a song manually</div>
      <p class="sub">Songs tick off automatically from triple j's play feed. If it misses one or gets one wrong, search for the song and tick or untick it here. This only affects your game.</p>
      <input class="input" id="hq" placeholder="Search for a song…" value="${esc(S.hostQ)}" autocomplete="off" />
      <div class="songlist mt" style="max-height:360px">${res.map((s) => {
        const p = played.get(s.id);
        return `<div class="song"><div class="meta"><div class="t">${esc(s.title)}</div><div class="a">${esc(s.artist)}${p ? ` · <span style="color:var(--hit)">ticked (${p.source === 'host' ? 'by you' : 'auto'})</span>` : ''}</div></div>
          ${p ? `<button class="btn small danger" data-mark="${s.id}" data-v="0">Untick</button>` : `<button class="btn small" data-mark="${s.id}" data-v="1">Tick</button>`}
          <button class="btn small ghost" data-mark="${s.id}" data-v="reset" title="Go back to automatic">Auto</button></div>`;
      }).join('') || `<p class="muted" style="padding:12px">${terms.length ? 'No matches' : 'Type to search'}</p>`}</div>

      <div class="section-title">Your host link</div>
      <p class="sub">This link carries your host powers. <a href="#" id="hostlink">Copy it</a> to use another device.</p>
    </div>`;
  const hq = $('#hq');
  hq.oninput = (e) => { S.hostQ = e.target.value; const pos = hq.selectionStart; renderHost(view); $('#hq').focus(); $('#hq').setSelectionRange(pos, pos); };
  const g = store.game(S.code);
  $('#hostlink').onclick = (e) => { e.preventDefault(); copy(`${location.origin}/#/g/${S.code}?p=${g.playerId}&t=${g.playerToken}&a=${g.adminToken}`, 'Host link copied'); };
  view.querySelectorAll('[data-kick]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Remove this player and their board?')) return;
    try { await api(`/games/${S.code}/players/${b.dataset.kick}`, { method: 'DELETE', headers: { 'x-admin-token': g.adminToken } }); await refresh(); render(); }
    catch (err) { toast(err.message); }
  }));
  view.querySelectorAll('[data-mark]').forEach((b) => (b.onclick = async () => {
    const v = b.dataset.v;
    try {
      await api(`/games/${S.code}/marks`, { method: 'POST', headers: { 'x-admin-token': g.adminToken }, body: { songId: +b.dataset.mark, marked: v === 'reset' ? null : v === '1' } });
      await refresh(); render();
    } catch (err) { toast(err.message); }
  }));
}

route();
