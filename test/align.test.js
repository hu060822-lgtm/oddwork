const test = require('node:test');
const assert = require('node:assert');
const { align } = require('../app/align.js');

test('aligns lines to recognised words, skipping intro noise', () => {
  const lines = ['朝の駅で君を待つ', '風が少し冷たいね', 'もう一度歌ってみよう'];
  const chunks = [
    { text: '拍手', timestamp: [0, 3] },
    { text: '朝の駅で', timestamp: [10, 11.5] }, { text: '君を待つ', timestamp: [11.6, 13] },
    { text: '風が少し', timestamp: [15, 16.4] }, { text: '冷たいね', timestamp: [16.5, 18] },
    { text: 'もう一度', timestamp: [21, 22] }, { text: '歌ってみよう', timestamp: [22.1, 24] }
  ];
  const r = align(lines, chunks, { duration: 30, lead: 0 });
  assert.ok(Math.abs(r[0].s - 10) < 0.3, 'line 1 ' + r[0].s);
  assert.ok(Math.abs(r[1].s - 15) < 0.3, 'line 2 ' + r[1].s);
  assert.ok(Math.abs(r[2].s - 21) < 0.3, 'line 3 ' + r[2].s);
  assert.ok(r.every(x => x.conf > 0.8));
});

test('fills a line the recogniser missed by interpolation and flags it', () => {
  const lines = ['あいうえお', 'かきくけこ', 'さしすせそ'];
  const chunks = [{ text: 'あいうえお', timestamp: [5, 7] }, { text: 'さしすせそ', timestamp: [15, 17] }];
  const r = align(lines, chunks, { duration: 20 });
  assert.ok(r[1].guessed);
  assert.ok(r[1].s >= 7 && r[1].s < 15);
  assert.ok(r[0].s < r[1].s && r[1].s < r[2].s);
});

test('uses a reading function so kanji and kana match', () => {
  const read = s => s.replace('怪獣', 'かいじゅう');
  const r = align(['怪獣になりたい'], [{ text: 'かいじゅうになりたい', timestamp: [3, 5] }], { reading: read, duration: 10, lead: 0 });
  assert.ok(r[0].conf > 0.9 && Math.abs(r[0].s - 3) < 0.2);
});

test('word timings make a warp curve for highlighting', () => {
  const { progress } = require('../app/align.js');
  const lines = ['あいうえおかきくけこ'];
  const chunks = [{ text: 'あいうえお', timestamp: [1, 2] }, { text: 'かきくけこ', timestamp: [6, 7] }];
  const r = align(lines, chunks, { duration: 10, lead: 0 });
  assert.ok(r[0].w && r[0].w.length > 2);
  const line = { s: r[0].s, e: r[0].e, w: r[0].w };
  // 前半五個字在 1～2 秒唱完，所以 3 秒時應該已經過半，平均分配的話只有三成左右
  assert.ok(progress(line, 3) >= 0.45, String(progress(line, 3)));
  assert.equal(progress({ s: 0, e: 10 }, 5), 0.5);
});
