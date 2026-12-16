// Matching triple j "plays" against the Hottest 100 voting list.
//
// The plays API and the voting site spell things slightly differently
// ("feat." vs "&", brackets, capitalisation, accents), so both sides are
// normalised before comparing.

export function norm(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents
    .toLowerCase()
    .replace(/\s*[([].*?(feat|ft|with|prod|remix|edit|version|live)\b.*?[)\]]/g, ' ')
    .replace(/\b(feat|ft|featuring)\b\.?.*$/, ' ') // trailing "feat. X"
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Split an artist credit like "A, B & C feat. D x E" into individual names.
export function splitArtists(s) {
  return String(s ?? '')
    .split(/\s*(?:,|&|\band\b|\bx\b|\bvs\.?|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b)\s*/i)
    .map(norm)
    .filter(Boolean);
}

function artistOverlap(a, b) {
  for (const x of a) for (const y of b) {
    if (x === y) return true;
    if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return true;
  }
  return false;
}

// songs: [{id, title, artist, artists[]}]
export function buildIndex(songs) {
  const byTitle = new Map();
  const entries = songs.map((s) => {
    const e = {
      id: s.id,
      title: norm(s.title),
      artists: [...new Set([...(s.artists || []).map(norm), ...splitArtists(s.artist)])].filter(Boolean),
    };
    if (!byTitle.has(e.title)) byTitle.set(e.title, []);
    byTitle.get(e.title).push(e);
    return e;
  });
  return { byTitle, entries };
}

// play: {title, artist, artists?[]} -> song id or null
export function matchPlay(index, play) {
  const title = norm(play.title);
  if (!title) return null;
  const artists = [...new Set([...(play.artists || []).map(norm), ...splitArtists(play.artist)])].filter(Boolean);

  // 1. Exact normalised title + an artist in common.
  const exact = index.byTitle.get(title) || [];
  const hit = exact.find((e) => artistOverlap(e.artists, artists));
  if (hit) return hit.id;

  // 2. One title contains the other (e.g. subtitles), + artist in common.
  if (title.length >= 3) {
    const loose = index.entries.filter(
      (e) => (e.title.includes(title) || title.includes(e.title)) && e.title.length >= 3 && artistOverlap(e.artists, artists),
    );
    if (loose.length === 1) return loose[0].id;
  }
  return null;
}

// Win checking ---------------------------------------------------------------

export const LINES = (() => {
  const lines = [];
  for (let r = 0; r < 5; r++) lines.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
  for (let c = 0; c < 5; c++) lines.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
  lines.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
  return lines;
})();

// board: 25 song ids. playedAt: Map(songId -> Date ms).
// Returns {hits, best, bingoAt, lines}: the time a line was first completed.
export function scoreBoard(board, playedAt) {
  let hits = 0;
  for (const id of board) if (id && playedAt.has(id)) hits++;
  let best = 0;
  let bingoAt = null;
  const lines = [];
  for (const line of LINES) {
    const times = line.map((i) => (board[i] ? playedAt.get(board[i]) : undefined));
    const n = times.filter((t) => t !== undefined).length;
    best = Math.max(best, n);
    if (n === 5) {
      const done = Math.max(...times);
      lines.push({ cells: line, at: done });
      if (bingoAt === null || done < bingoAt) bingoAt = done;
    }
  }
  return { hits, best, bingoAt, lines };
}

// Artists ---------------------------------------------------------------------

// Credits on the voting list that aren't real artists to pick.
const NOT_ARTISTS = new Set(['triple j']);
export const artistKey = (name) => norm(name);
const isArtist = (k) => k && !NOT_ARTISTS.has(k);

// Distinct credited artists across the voting list: [{key, name, songs, aus}].
export function artistList(songs) {
  const by = new Map();
  for (const s of songs) {
    (s.artists || []).forEach((name, i) => {
      const key = artistKey(name);
      if (!isArtist(key)) return;
      const a = by.get(key) || { key, name, songs: 0, aus: false };
      a.songs++;
      a.aus ||= !!s.aus && i === 0; // the song's Aussie flag is about its lead artist
      by.set(key, a);
    });
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

// Artist keys credited on a play. Matched songs use the voting list's credits
// (which include features); unmatched plays fall back to the play's own credit.
export function playArtistKeys(play, songArtists) {
  const keys = new Set();
  const credited = play.songId ? songArtists.get(play.songId) : null;
  if (credited) for (const n of credited) keys.add(artistKey(n));
  else {
    keys.add(artistKey(play.artist));
    for (const k of splitArtists(play.artist)) keys.add(k);
  }
  return [...keys].filter(isArtist);
}
