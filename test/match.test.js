import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, matchPlay, norm, scoreBoard } from '../lib/match.js';

const songs = [
  { id: 1, title: 'Security [triple j Like A Version 2026]', artist: 'Joey Valence & Brae', artists: ['Joey Valence', 'Brae'] },
  { id: 2, title: 'Flower In A Hurricane [Ft. Tame Impala, SZA & King Gizzard & The Lizard Wizard]', artist: 'Justice', artists: ['Justice'] },
  { id: 3, title: 'Man I Need [triple j Like A Version 2026]', artist: 'sombr', artists: ['sombr'] },
  { id: 4, title: 'Not Many - Ganay Biralunbar', artist: '3% & Fred Leone', artists: ['3%', 'Fred Leone'] },
  { id: 5, title: 'I think i’m addicted', artist: 'oskar med k & Haley Joelle', artists: ['oskar med k', 'Haley Joelle'] },
  { id: 6, title: 'Fame Is A Gun', artist: 'Rebecca Black', artists: ['Rebecca Black'] },
];
const idx = buildIndex(songs);

test('normalises punctuation, case, accents and features', () => {
  assert.equal(norm('Café (feat. Someone)'), 'cafe');
  assert.equal(norm('Not Many – Ganay Biralunbar'), norm('Not Many - Ganay Biralunbar'));
});

test('matches real-world spelling differences', () => {
  assert.equal(matchPlay(idx, { title: 'Security', artist: 'Joey Valence & Brae' }), 1);
  assert.equal(matchPlay(idx, { title: 'Flower In A Hurricane', artist: 'Justice' }), 2);
  assert.equal(matchPlay(idx, { title: 'Not Many – Ganay Biralunbar', artist: '3% & Fred Leone' }), 4);
  assert.equal(matchPlay(idx, { title: "i think i'm addicted", artist: 'oskar med k & Haley Joelle' }), 5);
  assert.equal(matchPlay(idx, { title: 'Fame is a Gun', artist: 'Rebecca Black' }), 6);
});

test('does not match same title by a different artist', () => {
  assert.equal(matchPlay(idx, { title: 'Man I Need', artist: 'Olivia Dean' }), null);
  assert.equal(matchPlay(idx, { title: 'Sunlight', artist: 'Bag Raiders' }), null);
});

test('scores lines and finds the earliest bingo', () => {
  const board = Array.from({ length: 25 }, (_, i) => i + 100);
  const played = new Map();
  [100, 101, 102, 103].forEach((id, i) => played.set(id, 1000 + i));
  let s = scoreBoard(board, played);
  assert.equal(s.best, 4);
  assert.equal(s.bingoAt, null);
  played.set(104, 5000); // completes top row at t=5000
  [100, 106, 112, 118].forEach((id) => played.set(id, 10)); // diagonal needs 124
  s = scoreBoard(board, played);
  assert.equal(s.bingoAt, 5000);
  played.set(124, 2000); // diagonal now completes at 2000, earlier than the row
  s = scoreBoard(board, played);
  assert.equal(s.bingoAt, 2000);
  assert.equal(s.lines.length, 2);
});

test('empty squares never count', () => {
  const s = scoreBoard(Array(25).fill(0), new Map([[0, 1]]));
  assert.equal(s.hits, 0);
  assert.equal(s.bingoAt, null);
});

import { artistList, playArtistKeys } from '../lib/match.js';

test('artist list: features count, triple j is not an artist, Aussie flag follows the lead artist', () => {
  const list = artistList([
    { id: 1, artists: ['Justice', 'Tame Impala', 'SZA'], aus: false },
    { id: 2, artists: ['Tame Impala', 'triple j'], aus: true },
    { id: 3, artists: ['Spacey Jane'], aus: true },
  ]);
  const by = Object.fromEntries(list.map((a) => [a.key, a]));
  assert.equal(by['tame impala'].songs, 2);
  assert.equal(by['tame impala'].aus, true);
  assert.equal(by.sza.aus, false);
  assert.equal(by['triple j'], undefined);
});

test('artist keys for a play: voting-list credits when matched, else the play credit', () => {
  const songArtists = new Map([[2, ['Justice', 'Tame Impala', 'SZA']]]);
  assert.deepEqual(playArtistKeys({ songId: 2, artist: 'Justice' }, songArtists).sort(), ['justice', 'sza', 'tame impala']);
  const keys = playArtistKeys({ songId: null, artist: 'Becca Hatch' }, songArtists);
  assert.ok(keys.includes('becca hatch'));
  const multi = playArtistKeys({ songId: null, artist: 'Angus & Julia Stone' }, songArtists);
  assert.ok(multi.includes('angus and julia stone'));
});
