// 日文處理：用 kuromoji 斷詞查讀音，再轉成羅馬拼音。
// 讀音拿來讓 AI 對時間（漢字和假名寫法不同也能對上），羅馬拼音拿來自動產生拼音行。
'use strict';
const path = require('path');

let tokenizerP = null;
function tokenizer(dicPath) {
  if (!tokenizerP) {
    const kuromoji = require('kuromoji');
    const dir = dicPath || path.join(path.dirname(require.resolve('kuromoji/package.json')), 'dict');
    tokenizerP = new Promise((ok, no) => kuromoji.builder({ dicPath: dir }).build((err, t) => (err ? no(err) : ok(t))));
  }
  return tokenizerP;
}

const kana = t => (t.reading && t.reading !== '*' ? t.reading : t.surface_form);

async function readingFn(dicPath) {
  const tk = await tokenizer(dicPath);
  return s => tk.tokenize(String(s)).map(kana).join('');
}

// 片假名或平假名 → 羅馬拼音（平文式，長音照假名寫：おう → ou、ー → 重複母音）
const BASE = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko', が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so', ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to', だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho', ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo', や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro', わ: 'wa', ゐ: 'i', ゑ: 'e', を: 'wo', ん: 'n', ゔ: 'vu',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o', ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa'
};
const YOON = { ゃ: 'a', ゅ: 'u', ょ: 'o' };
const SMALL_V = { ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o' };

function toHira(s) {
  return Array.from(String(s)).map(ch => {
    const c = ch.codePointAt(0);
    return c >= 0x30a1 && c <= 0x30f6 ? String.fromCodePoint(c - 0x60) : ch;
  }).join('');
}

function kanaToRomaji(s) {
  const a = Array.from(toHira(s));
  let out = '';
  for (let i = 0; i < a.length; i++) {
    const ch = a[i], nx = a[i + 1];
    if (ch === 'っ') {
      const r = nx && BASE[nx];
      out += r ? (r.startsWith('ch') ? 't' : r[0]) : 'っ'; // 句尾的促音先留著，等接上下一個詞再補
      continue;
    }
    if (ch === 'ー') { const v = out.match(/[aiueo](?!.*[aiueo])/); out += v ? v[0] : '-'; continue; }
    let r = BASE[ch];
    if (r === undefined) { out += ch; continue; }
    if (nx && YOON[nx] && /i$/.test(r) && r !== 'i') {
      // きゃ → kya、しゃ → sha、ちゃ → cha、じゃ → ja
      r = /^(sh|ch|j)i$/.test(r) ? r.slice(0, -1) + YOON[nx] : r.slice(0, -1) + 'y' + YOON[nx];
      i++;
    } else if (nx && SMALL_V[nx] && r !== 'a' && r.length > 1) {
      // ファ → fa、ティ → ti、ウェ → we
      r = r.replace(/[aiueo]$/, '') + SMALL_V[nx];
      if (r === 'tsa' || r === 'tse') r = r.replace('ts', 'ts');
      i++;
    }
    // ん 後面接母音或 y 時加 '，避免 kan'i 和 kani 混淆
    if (ch === 'ん' && nx && /^[あいうえおやゆよ]$/.test(nx)) r = "n'";
    out += r;
  }
  return out;
}

// 一行日文 → 羅馬拼音：一個詞一個空白，助動詞和接尾詞黏在前一個詞後面
async function romajiLines(lines, dicPath) {
  const tk = await tokenizer(dicPath);
  return lines.map(line => {
    const words = [];
    let prevPos = '';
    for (const t of tk.tokenize(String(line))) {
      const surf = t.surface_form;
      if (/^\s+$/.test(surf)) { words.push(''); continue; }
      if (/^[\p{P}\p{S}]+$/u.test(surf)) continue;
      if (/^[a-z0-9'’\-]+$/i.test(surf)) { words.push(surf); continue; }
      let r = kanaToRomaji(kana(t));
      if (t.pos === '助詞') r = surf === 'は' ? 'wa' : surf === 'へ' ? 'e' : surf === 'を' ? 'wo' : r;
      // 黏在前一個詞後面：動詞、形容詞後面的助動詞（食べ+ない）、接尾詞、補助動詞、て／で、って
      const glue = (t.pos === '助動詞' && /^(動詞|形容詞|助動詞)$/.test(prevPos)) || t.pos_detail_1 === '接尾' ||
        (t.pos === '動詞' && t.pos_detail_1 === '非自立') || /^っ|^ッ/.test(surf) ||
        (t.pos === '助詞' && t.pos_detail_1 === '接続助詞' && /^(て|で)$/.test(surf));
      prevPos = t.pos;
      if (glue && words.length && words[words.length - 1]) words[words.length - 1] += r;
      else words.push(r);
    }
    // 原文的空白（句中停頓）變成兩個空白
    return words.join(' ').replace(/っ(\s*)(ch|[bcdfghjkmprstwz])/g, (m, sp, c) => (c === 'ch' ? 't' : c) + sp + c).replace(/っ/g, '')
      .replace(/ {2,}/g, '  ').replace(/\s+$/, '').replace(/^\s+/, '');
  });
}

module.exports = { readingFn, kanaToRomaji, romajiLines, tokenizer, toHira };
