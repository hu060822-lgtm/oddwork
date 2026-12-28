// 把歌詞對到語音辨識的結果，算出每句的開始和結束時間。
// 做法：歌詞和辨識結果都轉成同一種寫法（日文轉成平假名讀音），逐字做序列比對，
// 對到的字就有時間；一句裡對到的字不夠時，用前後句的時間依字數內插。
(function (root) {
  'use strict';

  // 片假名轉平假名、全形英數轉半形、去掉空白和標點
  function norm(s) {
    let out = '';
    for (const ch of String(s).normalize('NFKC').toLowerCase()) {
      const c = ch.codePointAt(0);
      if (c >= 0x30a1 && c <= 0x30f6) out += String.fromCodePoint(c - 0x60);
      else if (/[\p{L}\p{N}ー]/u.test(ch)) out += ch;
    }
    return out;
  }

  // 辨識結果的每一塊（word）展開成「一個字一個時間」
  function asrChars(chunks, reading) {
    const out = [];
    for (const c of chunks) {
      let [s, e0] = c.timestamp || [];
      if (s == null) continue;
      let e = e0 == null || e0 < s ? s + 0.3 : e0;
      const t = norm(reading ? reading(c.text) : c.text);
      const n = Array.from(t);
      // 一小段字卻拉得很長（通常是前奏被算進去），只相信它的結尾
      if (n.length && (e - s) / n.length > 0.6) s = Math.max(s, e - n.length * 0.3);
      n.forEach((ch, k) => out.push({ ch, t: s + (e - s) * k / Math.max(1, n.length), e: s + (e - s) * (k + 1) / Math.max(1, n.length) }));
    }
    return out;
  }

  // 半全域比對：辨識結果前後多出來的（前奏、口白）不扣分
  function alignSeq(a, b) {
    const n = a.length, m = b.length, W = m + 1;
    const MATCH = 3, MIS = -2, GAP_A = -2, GAP_B = -1;
    const H = new Int32Array((n + 1) * W), P = new Uint8Array((n + 1) * W);
    for (let i = 1; i <= n; i++) { H[i * W] = H[(i - 1) * W] + GAP_A; P[i * W] = 1; }
    for (let i = 1; i <= n; i++) {
      const ai = a[i - 1];
      for (let j = 1; j <= m; j++) {
        const d = H[(i - 1) * W + j - 1] + (ai === b[j - 1] ? MATCH : MIS);
        const u = H[(i - 1) * W + j] + GAP_A; // 歌詞這個字沒唱到（或沒辨識到）
        const l = H[i * W + j - 1] + GAP_B;   // 辨識多出來的字
        if (d >= u && d >= l) { H[i * W + j] = d; P[i * W + j] = 0; }
        else if (u >= l) { H[i * W + j] = u; P[i * W + j] = 1; }
        else { H[i * W + j] = l; P[i * W + j] = 2; }
      }
    }
    let j = 0, best = -Infinity;
    for (let k = 0; k <= m; k++) if (H[n * W + k] > best) { best = H[n * W + k]; j = k; }
    const pair = new Int32Array(n).fill(-1);
    let i = n;
    while (i > 0 && j > 0) {
      const p = P[i * W + j];
      if (p === 0) { if (a[i - 1] === b[j - 1]) pair[i - 1] = j - 1; i--; j--; }
      else if (p === 1) i--;
      else j--;
    }
    return pair;
  }

  /**
   * lines: 每句一個字串（和辨識同一種語言的那一行）
   * chunks: 辨識結果 [{ text, timestamp: [s, e] }]
   * opts.reading: 把文字轉成讀音的函式（日文用），沒有就直接比對
   * opts.duration: 音檔長度
   * 回傳 [{ s, e, conf }]，conf 是這句對到的字的比例（0 到 1）
   */
  function align(lines, chunks, opts) {
    opts = opts || {};
    const reading = opts.reading;
    const lyr = [], owner = [];
    const lens = lines.map((l, i) => {
      const t = Array.from(norm(reading ? reading(l) : l));
      t.forEach(ch => { lyr.push(ch); owner.push(i); });
      return t.length;
    });
    const asr = asrChars(chunks, reading);
    const pair = asr.length && lyr.length ? alignSeq(lyr, asr.map(x => x.ch)) : new Int32Array(lyr.length).fill(-1);

    // 每句收集對到的字：在句子裡的位置 → 時間
    const hits = lines.map(() => []);
    let pos = 0;
    lines.forEach((_, i) => {
      for (let k = 0; k < lens[i]; k++, pos++) if (pair[pos] >= 0) hits[i].push({ k, t: asr[pair[pos]].t, e: asr[pair[pos]].e });
    });

    // 去掉時間倒退的離群點，留下最長的遞增序列
    const all = [];
    hits.forEach((h, i) => h.forEach(x => all.push(Object.assign({ i }, x))));
    const keep = lis(all.map(x => x.t));
    const ok = new Set(keep);
    hits.forEach(h => h.length = 0);
    all.forEach((x, n) => { if (ok.has(n)) hits[x.i].push(x); });

    // 平均每個字唱多久，用來從對到的字往回推句首
    let rate = 0.25;
    const rates = [];
    hits.forEach((h, i) => { if (h.length >= 2) { const d = (h[h.length - 1].t - h[0].t) / Math.max(1, h[h.length - 1].k - h[0].k); if (d > 0.03 && d < 1.2) rates.push(d); } });
    if (rates.length) { rates.sort((a, b) => a - b); rate = rates[Math.floor(rates.length / 2)]; }

    const out = lines.map((_, i) => {
      const h = hits[i], n = Math.max(1, lens[i]);
      const conf = h.length / n;
      if (!h.length || conf < 0.15) return { s: null, e: null, conf };
      const f = h[0], l = h[h.length - 1];
      // 句首前面一大段都沒對到時，句首是推出來的，比較沒把握
      return {
        s: Math.max(0, f.t - f.k * rate),
        e: l.e + (n - 1 - l.k) * rate,
        conf: f.k > n * 0.4 ? Math.min(conf, 0.3) : conf,
        // 句子裡每個對到的字：唱到這個時間時，這句唱完了幾成（跑字用）
        pts: h.flatMap(x => [[x.t, x.k / n], [x.e, (x.k + 1) / n]])
      };
    });

    // Whisper 標的字時間通常比實際開口晚約 0.3 秒，句首往前修正
    const lead = opts.lead == null ? 0.3 : opts.lead;
    for (const o of out) if (o.s != null) { o.s = Math.max(0, o.s - lead); if (o.pts) o.pts = o.pts.map(([t, f]) => [t - lead, f]); }

    // 沒對到的句子：用前後有時間的句子依字數內插
    const dur = opts.duration || (asr.length ? asr[asr.length - 1].e + 2 : 0);
    for (let i = 0; i < out.length; i++) {
      if (out[i].s != null) continue;
      let a = i - 1; while (a >= 0 && out[a].s == null) a--;
      let b = i; while (b < out.length && out[b].s == null) b++;
      const from = a >= 0 ? out[a].e : (b < out.length ? Math.max(0, out[b].s - lens.slice(i, b).reduce((x, y) => x + y, 0) * rate) : 0);
      const to = b < out.length ? out[b].s : Math.min(dur, from + lens.slice(i, b).reduce((x, y) => x + y, 0) * rate);
      const total = lens.slice(i, b).reduce((x, y) => x + Math.max(1, y), 0) || 1;
      let t = from;
      const span = to - from;
      for (let k = i; k < b; k++) {
        const d = span * Math.max(1, lens[k]) / total;
        out[k] = { s: t, e: t + d, conf: out[k].conf, guessed: true };
        t += d;
      }
      i = b - 1;
    }

    // 保證時間往前走，結尾不超過下一句開頭
    for (let i = 0; i < out.length; i++) {
      if (i && out[i].s < out[i - 1].s + 0.2) out[i].s = out[i - 1].s + 0.2;
      if (out[i].e <= out[i].s) out[i].e = out[i].s + 0.5;
    }
    for (let i = 0; i < out.length - 1; i++) if (out[i].e > out[i + 1].s) out[i].e = out[i + 1].s;
    return out.map(x => ({ s: round(x.s), e: round(x.e), conf: Math.round(x.conf * 100) / 100, guessed: !!x.guessed, w: warp(x) }));
  }

  const round = t => Math.round(t * 100) / 100;

  // 跑字曲線：[[時間, 唱完幾成], …]，從 (開始, 0) 到 (結束, 1)，時間和進度都只往前
  function warp(x) {
    if (!x.pts || x.pts.length < 2 || x.guessed) return null;
    const out = [[x.s, 0]];
    for (const [t, f] of x.pts) {
      const last = out[out.length - 1];
      if (t > last[0] + 0.02 && t < x.e - 0.02 && f >= last[1]) out.push([t, Math.min(f, 1)]);
    }
    out.push([x.e, 1]);
    return out.length > 2 ? out.map(([t, f]) => [round(t), Math.round(f * 1000) / 1000]) : null;
  }

  // 依跑字曲線算某個時間點唱完幾成；沒有曲線就平均分配
  function progress(line, t) {
    const s = line.s, e = line.e;
    if (s == null || e == null || e <= s) return 0;
    if (t <= s) return 0;
    if (t >= e) return 1;
    const w = line.w;
    if (!w || w.length < 2 || w[0][0] !== s || w[w.length - 1][0] !== e) return (t - s) / (e - s);
    for (let i = 1; i < w.length; i++) {
      if (t <= w[i][0]) {
        const [t0, f0] = w[i - 1], [t1, f1] = w[i];
        return f0 + (f1 - f0) * (t - t0) / Math.max(1e-6, t1 - t0);
      }
    }
    return 1;
  }

  // 最長非遞減子序列，回傳索引
  function lis(a) {
    const tails = [], prev = new Int32Array(a.length).fill(-1), idx = [];
    for (let i = 0; i < a.length; i++) {
      let lo = 0, hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (a[idx[mid]] <= a[i]) lo = mid + 1; else hi = mid; }
      if (lo > 0) prev[i] = idx[lo - 1];
      idx[lo] = i; tails[lo] = a[i];
    }
    const out = [];
    for (let k = idx[tails.length - 1]; k >= 0 && tails.length; k = prev[k]) out.push(k);
    return out.reverse();
  }

  const api = { align, norm, progress };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Align = api;
})(typeof window !== 'undefined' ? window : globalThis);
