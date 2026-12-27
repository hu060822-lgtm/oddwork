const test = require('node:test');
const assert = require('node:assert');
const L = require('../app/lyrics.js');

test('language detection', () => {
  assert.equal(L.langOf('朝の駅で　君を待つ'), 'ja');
  assert.equal(L.langOf('在早晨的車站　等著你'), 'zh');
  assert.equal(L.langOf('asa no eki de    kimi wo matsu'), 'ro');
  assert.equal(L.langOf('mou ichido utatte miyou'), 'ro');
  assert.equal(L.langOf('I will wait for you at the station'), 'en');
  assert.equal(L.langOf('Never gonna stop'), 'en');
  assert.equal(L.langOf('사랑해'), 'ko');
});

const JRZ = `朝の駅で　君を待つ
asa no eki de    kimi wo matsu
在早晨的車站　等著你

風が少し　冷たいね
kaze ga sukoshi    tsumetai ne
風有一點　冷呢


もう一度　歌ってみよう
mou ichido    utatte miyou
再一次　唱唱看吧`;

test('three lines per phrase, blank separated', () => {
  const r = L.parse(JRZ);
  assert.equal(r.perLine, 3);
  assert.deepEqual(r.langs, ['ja', 'ro', 'zh']);
  assert.equal(r.lines.length, 3);
  assert.equal(r.lines[2].texts[1], 'mou ichido    utatte miyou');
});

test('three lines per phrase with no blank lines', () => {
  const r = L.parse(JRZ.replace(/\n\n+/g, '\n'));
  assert.equal(r.perLine, 3);
  assert.equal(r.lines.length, 3);
});

test('english + chinese pairs', () => {
  const r = L.parse('I will wait for you\n我會等你\nUnder the city lights\n在城市燈光下\n');
  assert.equal(r.perLine, 2);
  assert.deepEqual(r.langs, ['en', 'zh']);
});

test('chinese only, one line per phrase even with stanza blanks', () => {
  const r = L.parse('第一句歌詞\n第二句歌詞\n\n第三句歌詞\n第四句歌詞\n');
  assert.equal(r.perLine, 1);
  assert.equal(r.lines.length, 4);
});

test('forced lines per phrase', () => {
  const r = L.parse('a\nb\nc\nd', { perLine: 2 });
  assert.equal(r.lines.length, 2);
});

test('LRC with bilingual lines and end marks', () => {
  const r = L.parseLRC('[ti:Test]\n[ar:Me]\n[00:01.00]君を待つ\n[00:01.00]等著你\n[00:03.50]\n[00:05.20]風が冷たい\n[00:05.20]風很冷\n');
  assert.equal(r.title, 'Test');
  assert.equal(r.perLine, 2);
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].s, 1);
  assert.equal(r.lines[0].e, 3.5);
  assert.equal(r.lines[1].s, 5.2);
  assert.deepEqual(r.langs, ['ja', 'zh']);
});

test('LRC round trip', () => {
  const song = { title: 'T', lines: [{ texts: ['君を待つ', '等著你'], s: 1, e: 3.5 }, { texts: ['風', '風'], s: 5.2, e: null }] };
  const back = L.parseLRC(L.toLRC(song));
  assert.equal(back.lines.length, 2);
  assert.equal(back.lines[0].e, 3.5);
  assert.equal(back.lines[1].s, 5.2);
});

test('units and fill', () => {
  assert.deepEqual(L.units('きょう', 'ja').map(u => u.t), ['きょ', 'う']);
  assert.deepEqual(L.units('utatte', 'ro').map(u => u.t), ['u', 'tat', 'te']);
  assert.deepEqual(L.units('mou ichido', 'ro').filter(u => u.w).map(u => u.t), ['mou', 'i', 'chi', 'do']);
  assert.deepEqual(L.units('hontou', 'ro').map(u => [u.t, u.w]), [['hon', 2], ['tou', 2]]);
  const us = L.units('ab cd', 'en');
  assert.equal(us.length, 3);
  const f = L.fill(L.units('一二三四', 'zh'), 0.5);
  assert.deepEqual(f, [1, 1, 0, 0]);
});
