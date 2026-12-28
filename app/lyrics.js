// 歌詞解析：純文字（每句多行、任意語言組合）與 LRC。
// 同時給瀏覽器（window.Lyrics）和 Node 測試（module.exports）用。
(function (root) {
  'use strict';

  const KANA = /[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9f]/;
  const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;
  const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
  const LATIN = /[a-z\u00c0-\u024f]/i;
  // 一個日文羅馬拼音單字：由音節組成，可含促音（tt、kk）和撥音 n
  const ROMA_WORD = /^(?:(?:ch|sh|ts|[kgsztdnhbpmrwfjv])?y?[aiueoâîûêôāīūēō]|n'?|([kgsztdpcbfhjmrsw])(?=\1)|t(?=ch)|-)+$/i;
  const EN_HINT = new Set(['the', 'and', 'is', 'are', 'was', 'my', 'your', 'with', 'for', 'that', 'this',
    'of', 'in', 'on', 'all', 'what', 'when', 'we', 'be', 'love', 'i\'m', 'it\'s', 'don\'t', 'can\'t', 'just', 'like', 'never']);

  const LANGS = {
    ja: '日文', ro: '羅馬拼音', zh: '中文', en: '英文', ko: '韓文', other: '其他'
  };

  function isRomaji(s) {
    const words = s.toLowerCase().replace(/[^a-z\u00c0-\u024f'\-\s]/g, ' ').split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    if (words.some(w => EN_HINT.has(w))) return false;
    const ok = words.filter(w => ROMA_WORD.test(w.replace(/'/g, ''))).length;
    return ok / words.length >= 0.85;
  }

  function langOf(s) {
    if (KANA.test(s)) return 'ja';
    if (HANGUL.test(s)) return 'ko';
    if (HAN.test(s)) return 'zh';
    if (LATIN.test(s)) return isRomaji(s) ? 'ro' : 'en';
    return 'other';
  }

  function majority(list) {
    const n = {};
    let best = null;
    for (const x of list) {
      n[x] = (n[x] || 0) + 1;
      if (best === null || n[x] > n[best]) best = x;
    }
    return { lang: best || 'other', count: best ? n[best] : 0 };
  }

  // 找出「每句幾行」：讓每個位置的語言最一致、又不會切斷空行分出的段落
  function guessPerLine(blocks) {
    const total = blocks.reduce((a, b) => a + b.length, 0);
    if (!total) return 1;
    let bestK = 1, bestScore = -1;
    for (let k = 1; k <= 4; k++) {
      let fit = 0;
      const pos = Array.from({ length: k }, () => []);
      for (const b of blocks) {
        if (b.length % k === 0) fit += b.length;
        b.forEach((l, i) => pos[i % k].push(l.lang));
      }
      let same = 0;
      for (const p of pos) same += majority(p).count;
      // k 個位置如果語言都一樣，就不算是多語對照
      const distinct = new Set(pos.map(p => majority(p).lang)).size;
      if (k > 1 && distinct < 2) continue;
      const score = (same / total) * (fit / total);
      if (score > bestScore + 0.04) { bestScore = score; bestK = k; }
    }
    return bestK;
  }

  function trackLangs(lines, k) {
    return Array.from({ length: k }, (_, p) =>
      majority(lines.map(l => l.texts[p]).filter(Boolean).map(langOf)).lang);
  }

  function parseText(text, opts) {
    opts = opts || {};
    const blocks = [];
    let cur = [];
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const s = raw.replace(/^\s*\d+\t/, '').trim();
      if (!s) { if (cur.length) blocks.push(cur); cur = []; continue; }
      cur.push({ s, lang: langOf(s) });
    }
    if (cur.length) blocks.push(cur);
    const k = opts.perLine >= 1 ? opts.perLine : guessPerLine(blocks);
    const lines = [];
    for (const b of blocks) {
      for (let i = 0; i < b.length; i += k) {
        const texts = [];
        for (let p = 0; p < k; p++) texts.push(b[i + p] ? b[i + p].s : '');
        lines.push({ texts, s: null, e: null });
      }
    }
    return { perLine: k, langs: trackLangs(lines, k), lines };
  }

  const TS = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

  function isLRC(text) {
    return (text.match(/^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/gm) || []).length >= 2;
  }

  function parseLRC(text) {
    const meta = {};
    const ent = [];
    let offset = 0;
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const m = raw.match(/^\s*\[(ti|ar|al|offset):(.*)\]\s*$/i);
      if (m) {
        const key = m[1].toLowerCase();
        if (key === 'offset') offset = (parseFloat(m[2]) || 0) / 1000;
        else meta[key] = m[2].trim();
        continue;
      }
      const times = [];
      TS.lastIndex = 0;
      let t, last = 0;
      while ((t = TS.exec(raw)) && t.index === last) {
        times.push(+t[1] * 60 + parseFloat(t[2].replace(':', '.')));
        last = TS.lastIndex;
      }
      if (!times.length) continue;
      // 去掉逐字時間標記 <mm:ss.xx>
      const body = raw.slice(last).replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();
      for (const x of times) ent.push({ t: Math.max(0, x - offset), s: body });
    }
    ent.sort((a, b) => a.t - b.t);
    const groups = [];
    for (const e of ent) {
      const g = groups[groups.length - 1];
      if (g && Math.abs(g.t - e.t) < 0.02) g.texts.push(e.s);
      else groups.push({ t: e.t, texts: [e.s] });
    }
    const lines = [];
    for (const g of groups) {
      const texts = g.texts.filter(Boolean);
      if (!texts.length) {
        // 空白行是上一句的結尾
        const prev = lines[lines.length - 1];
        if (prev && prev.e == null) prev.e = g.t;
        continue;
      }
      lines.push({ texts, s: g.t, e: null });
    }
    const k = Math.max(1, majority(lines.map(l => l.texts.length)).lang | 0);
    for (const l of lines) {
      while (l.texts.length < k) l.texts.push('');
      if (l.texts.length > k) l.texts = l.texts.slice(0, k - 1).concat(l.texts.slice(k - 1).join(' / '));
    }
    return { perLine: k, langs: trackLangs(lines, k), lines, title: meta.ti || '', artist: meta.ar || '' };
  }

  function parse(text, opts) {
    return isLRC(text) ? parseLRC(text) : parseText(text, opts);
  }

  function fmtLRC(t) {
    const cs = Math.round(t * 100);
    const m = Math.floor(cs / 6000), s = (cs % 6000) / 100;
    return '[' + String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0') + ']';
  }

  // 匯出 LRC：同一句的多種語言用相同時間各寫一行（多數播放器會當成雙語歌詞）
  function toLRC(song, trackIdx) {
    const out = [];
    if (song.title) out.push('[ti:' + song.title + ']');
    if (song.artist) out.push('[ar:' + song.artist + ']');
    const L = song.lines;
    L.forEach((l, i) => {
      if (l.s == null) return;
      const ts = fmtLRC(l.s);
      const idx = trackIdx == null ? l.texts.map((_, p) => p) : [trackIdx];
      for (const p of idx) if (l.texts[p]) out.push(ts + l.texts[p]);
      const nx = L.slice(i + 1).find(x => x.s != null);
      if (l.e != null && (!nx || nx.s - l.e > 0.3)) out.push(fmtLRC(l.e));
    });
    return out.join('\n') + '\n';
  }

  // 把一行字切成跑字的單位；w 是這個單位佔的拍數（0 表示不佔時間，例如空白和標點）
  const SMALL_KANA = /^[ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ゙゚]$/;
  const PUNCT = /^[\s\p{P}\p{S}]$/u;
  const MORA = /t(?=ch)|([bcdfghjkmprstvwz])(?=\1)|n(?![aiueoy])|(?:ch|sh|ts|[bcdfghjklmnprstvwz]y|[bcdfghjklmnprstvwyz])?[aiueo]|-|[^]/gi;

  function units(text, lang) {
    const out = [];
    if (!text) return out;
    if (lang === 'ro' || lang === 'en') {
      for (const part of text.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { out.push({ t: part, w: 0 }); continue; }
        if (lang === 'ro' && /[a-z]/i.test(part)) {
          // 合音：長音（ou、ei、aa…）、撥音 n、促音併進前一個音，例如 sou、hon、kat
          let prev = null;
          for (const m of part.match(MORA)) {
            const w = /[a-z-]/i.test(m) ? 1 : 0, p = prev ? prev.t.slice(-1).toLowerCase() : '', v = m.toLowerCase();
            const long = m === '-' || (/^[aiueo]$/.test(v) && (v === p || (p === 'o' && v === 'u') || (p === 'e' && v === 'i')));
            const tail = /^[bcdfghjkmnprstvwz]$/.test(v) && /[aiueo-]/.test(p);
            if (prev && !prev.end && (long || tail)) { prev.t += m; prev.w += w; if (tail) prev.end = true; continue; }
            prev = { t: m, w };
            out.push(prev);
          }
          out.forEach(u => delete u.end);
        } else {
          const v = (part.toLowerCase().match(/[aeiouy]+/g) || []).length;
          out.push({ t: part, w: /[a-z0-9\u00c0-\u024f]/i.test(part) ? Math.max(1, v - (/[^aeiou]e$/i.test(part) && v > 1 ? 1 : 0)) : 0 });
        }
      }
      return out;
    }
    for (const ch of Array.from(text)) {
      const prev = out[out.length - 1];
      if (lang === 'ja' && prev && prev.w && SMALL_KANA.test(ch)) { prev.t += ch; continue; }
      // 連續的英數字當成一個單位
      if (prev && prev.w && /[a-z0-9]/i.test(ch) && /[a-z0-9]$/i.test(prev.t)) { prev.t += ch; continue; }
      out.push({ t: ch, w: PUNCT.test(ch) ? 0 : 1 });
    }
    return out;
  }

  // 每個單位的填色比例：時間平均分給每一拍
  function fill(us, progress) {
    const all = us.reduce((a, u) => a + u.w, 0);
    if (!all) return us.map(() => (progress > 0 ? 1 : 0));
    let k = 0;
    const n = progress * all;
    return us.map(u => {
      if (!u.w) return n > k ? 1 : 0;
      const f = Math.min(1, Math.max(0, (n - k) / u.w));
      k += u.w;
      return f;
    });
  }

  const api = { LANGS, langOf, isRomaji, parse, parseText, parseLRC, isLRC, toLRC, units, fill, guessPerLine };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Lyrics = api;
})(typeof window !== 'undefined' ? window : globalThis);
