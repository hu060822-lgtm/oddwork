// 練唱機：歌單、歌詞與音檔、排時間、卡拉 OK 練唱
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const au = $('au');
  const Ly = window.Lyrics;

  // ---------- 儲存：歌曲和音檔都放在本機的 IndexedDB ----------
  let dbp;
  const db = () => dbp || (dbp = new Promise((ok, no) => {
    const q = indexedDB.open('singalong', 1);
    q.onupgradeneeded = () => {
      q.result.createObjectStore('songs', { keyPath: 'id' });
      q.result.createObjectStore('audio');
    };
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  }));
  async function idb(store, mode, fn) {
    const d = await db();
    return new Promise((ok, no) => {
      const t = d.transaction(store, mode);
      const r = fn(t.objectStore(store));
      t.oncomplete = () => ok(r && r.result);
      t.onerror = () => no(t.error);
    });
  }
  const allSongs = () => idb('songs', 'readonly', s => s.getAll());
  const putSong = song => idb('songs', 'readwrite', s => s.put(song));
  const getAudio = id => idb('audio', 'readonly', s => s.get(id));
  const putAudio = (id, blob) => idb('audio', 'readwrite', s => s.put(blob, id));
  async function deleteSong(id) {
    await idb('songs', 'readwrite', s => s.delete(id));
    await idb('audio', 'readwrite', s => s.delete(id));
  }

  // ---------- 狀態 ----------
  let song = null;        // 目前打開的歌
  let view = 'library';
  let audioURL = null;
  let hasAudio = false;
  let peaks = null;       // 波形：每秒 PPS 個峰值
  const PPS = 100;
  let saveTimer = 0;
  const prefs = Object.assign({ react: '0.1', size: 1 }, JSON.parse(localStorage.getItem('singalong-prefs') || '{}'));
  const savePrefs = () => localStorage.setItem('singalong-prefs', JSON.stringify(prefs));

  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toast.h);
    toast.h = setTimeout(() => t.classList.remove('on'), 2600);
  }
  function save(now) {
    if (!song) return;
    song.updated = Date.now();
    clearTimeout(saveTimer);
    const s = song;
    const run = () => putSong(s).catch(() => toast('存檔失敗，磁碟可能滿了。'));
    if (now) run(); else saveTimer = setTimeout(run, 300);
  }
  const fmt = (t, dec) => {
    if (t == null || !isFinite(t)) return '—';
    const m = Math.floor(t / 60), s = t - m * 60;
    return m + ':' + (dec ? s.toFixed(dec).padStart(3 + dec, '0') : String(Math.floor(s)).padStart(2, '0'));
  };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function newSongObj(title) {
    return {
      id: uid(), title: title || '未命名的歌', artist: '', src: '', perLine: 'auto',
      langs: [], main: 0, show: [], lines: [], audioName: '', created: Date.now(), updated: Date.now()
    };
  }
  function applyParsed(s, p, keepTimes) {
    const old = s.lines;
    s.perLine = s.perLine || 'auto';
    s.langs = p.langs.slice();
    s.lines = p.lines.map((l, i) => {
      const o = keepTimes && old[i];
      return { texts: l.texts, s: l.s != null ? l.s : (o ? o.s : null), e: l.e != null ? l.e : (o ? o.e : null) };
    });
    if (s.show.length !== s.langs.length) s.show = s.langs.map(() => true);
    if (s.main >= s.langs.length) s.main = 0;
    // 大字預設用羅馬拼音，沒有的話用日文，再沒有就用第一行
    if (!keepTimes) {
      const ro = s.langs.indexOf('ro'), ja = s.langs.indexOf('ja');
      s.main = ro >= 0 ? ro : ja >= 0 ? ja : 0;
    }
  }

  // ---------- 畫面切換 ----------
  function show(v) {
    if (v !== 'library' && !song) v = 'library';
    view = v;
    for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== 'v-' + v;
    $('tabs').hidden = !song || v === 'library';
    for (const b of $('tabs').children) b.setAttribute('aria-current', b.dataset.view === v ? 'page' : 'false');
    $('songName').textContent = song && v !== 'library' ? song.title + (song.artist ? ' — ' + song.artist : '') : '';
    $('exportMenu').hidden = true;
    if (v === 'library') { stopAudio(); renderLibrary(); }
    if (v === 'edit') renderEdit();
    if (v === 'time') { au.playbackRate = +$('tRate').value; renderTime(); }
    if (v === 'sing') { au.playbackRate = +$('sRate').value; renderSing(); }
    if (v === 'time' || v === 'sing') au.preservesPitch = true;
  }
  for (const b of $('tabs').children) b.onclick = () => show(b.dataset.view);
  $('home').onclick = () => { save(true); song = null; show('library'); };

  // ---------- 歌單 ----------
  async function renderLibrary() {
    const list = (await allSongs()).sort((a, b) => b.updated - a.updated);
    $('emptyLib').hidden = list.length > 0;
    $('songList').replaceChildren(...list.map(s => {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.className = 'open';
      const b = document.createElement('b');
      b.textContent = s.title || '未命名的歌';
      const info = document.createElement('span');
      const timed = s.lines.filter(l => l.s != null).length;
      info.textContent = [s.artist, s.lines.length + ' 句', timed === s.lines.length && timed ? '時間都排好了' : '排好 ' + timed + ' 句',
        s.audioName ? '音檔 ' + s.audioName : '還沒有音檔'].filter(Boolean).join('，');
      const meter = document.createElement('span');
      meter.className = 'meter';
      meter.title = '排好時間的比例';
      const fillBar = document.createElement('i');
      fillBar.style.width = (s.lines.length ? timed / s.lines.length * 100 : 0) + '%';
      meter.append(fillBar);
      open.append(meter, b, info);
      open.onclick = () => openSong(s.id);
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '刪除';
      del.onclick = async () => {
        if (!del.classList.contains('armed')) {
          del.classList.add('armed');
          del.textContent = '確定刪除「' + (s.title || '未命名') + '」';
          setTimeout(() => { del.classList.remove('armed'); del.textContent = '刪除'; }, 4000);
          return;
        }
        await deleteSong(s.id);
        toast('已刪除「' + s.title + '」');
        renderLibrary();
      };
      li.append(open, del);
      return li;
    }));
  }

  async function openSong(id, toView) {
    const list = await allSongs();
    song = list.find(s => s.id === id);
    if (!song) return renderLibrary();
    stopAudio();
    clearAudio();
    const blob = await getAudio(id).catch(() => null);
    if (blob) setAudioBlob(blob);
    const timed = song.lines.some(l => l.s != null);
    show(toView || (timed && hasAudio ? 'sing' : 'edit'));
  }

  $('newSong').onclick = async () => {
    song = newSongObj();
    await putSong(song);
    clearAudio();
    show('edit');
    $('fTitle').select();
  };
  $('importSong').onclick = () => $('fileImport').click();
  $('fileImport').onchange = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    let last = null;
    for (const f of files) last = await importLyricFile(f);
    if (files.length === 1 && last) openSong(last, 'edit'); else renderLibrary();
  };

  async function readText(file) {
    const buf = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (_) { /* 再試其他編碼 */ }
    const v = new Uint8Array(buf);
    if (v[0] === 0xff && v[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
    if (v[0] === 0xfe && v[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
    // 沒有 BOM 又不是 UTF-8：日文檔多半是 Shift_JIS，中文檔多半是 Big5
    const sj = new TextDecoder('shift_jis').decode(buf), b5 = new TextDecoder('big5').decode(buf);
    const bad = s => (s.match(/\ufffd/g) || []).length;
    return bad(sj) < bad(b5) ? sj : b5;
  }
  const baseName = n => n.replace(/\.[^.]+$/, '');

  // 匯入一個歌詞檔或歌曲檔，變成一首新歌；回傳歌的 id
  async function importLyricFile(file) {
    const text = await readText(file);
    let s;
    if (/\.json$/i.test(file.name)) {
      try {
        const j = JSON.parse(text);
        if (!Array.isArray(j.lines)) throw new Error('bad');
        s = Object.assign(newSongObj(), j, { id: uid(), audioName: '', created: Date.now(), updated: Date.now() });
      } catch (_) {
        toast('「' + file.name + '」不是練唱機的歌曲檔。');
        return null;
      }
    } else {
      const p = Ly.parse(text);
      if (!p.lines.length) { toast('「' + file.name + '」裡找不到歌詞。'); return null; }
      s = newSongObj(p.title || baseName(file.name));
      s.artist = p.artist || '';
      s.src = text;
      applyParsed(s, p, false);
    }
    await putSong(s);
    toast('已匯入「' + s.title + '」，共 ' + s.lines.length + ' 句');
    return s.id;
  }

  // ---------- 音檔 ----------
  function clearAudio() {
    if (audioURL) URL.revokeObjectURL(audioURL);
    audioURL = null;
    hasAudio = false;
    peaks = null;
    au.removeAttribute('src');
    au.load();
  }
  function setAudioBlob(blob) {
    clearAudio();
    audioURL = URL.createObjectURL(blob);
    au.src = audioURL;
    hasAudio = true;
    buildPeaks(blob);
  }
  async function buildPeaks(blob) {
    const mine = blob;
    buildPeaks.cur = mine;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
      ctx.close();
      if (buildPeaks.cur !== mine) return;
      const ch = buf.getChannelData(0), step = Math.max(1, Math.floor(buf.sampleRate / PPS));
      const out = new Float32Array(Math.ceil(ch.length / step));
      for (let i = 0; i < out.length; i++) {
        let m = 0;
        const end = Math.min(ch.length, (i + 1) * step);
        for (let j = i * step; j < end; j += 4) { const v = Math.abs(ch[j]); if (v > m) m = v; }
        out[i] = m;
      }
      let max = 0;
      for (const v of out) if (v > max) max = v;
      if (max > 0) for (let i = 0; i < out.length; i++) out[i] /= max;
      peaks = out;
    } catch (_) {
      peaks = null; // 解不開就不畫波形，播放不受影響
    }
  }
  function stopAudio() { au.pause(); }
  async function loadAudioFile(file) {
    if (!song) return;
    setAudioBlob(file);
    song.audioName = file.name;
    save(true);
    try { await putAudio(song.id, file); } catch (_) { toast('音檔太大或磁碟空間不夠，沒辦法記住它，下次要重新選。'); }
    toast('已載入音檔「' + file.name + '」');
    if (view === 'edit') { renderAudioInfo(); renderNext(); }
  }
  au.addEventListener('error', () => { if (hasAudio) toast('這個音檔打不開，請換成 MP3、M4A 或 WAV 再試。'); });
  au.addEventListener('loadedmetadata', () => { if (view === 'edit') renderAudioInfo(); });
  const dur = () => (isFinite(au.duration) ? au.duration : 0);
  async function play() {
    if (!hasAudio) { toast('先在「歌詞與音檔」選一個音檔。'); return false; }
    try { await au.play(); return true; } catch (_) { toast('音檔沒辦法播放。'); return false; }
  }

  // ---------- 歌詞與音檔 ----------
  let draft = null; // 還沒套用的解析結果
  function renderAudioInfo() {
    $('audioInfo').textContent = song.audioName
      ? (hasAudio ? song.audioName + (dur() ? '（' + fmt(dur()) + '）' : '') : song.audioName + '（找不到檔案，請重新選擇）')
      : '還沒有音檔。MP3、M4A、WAV、OGG、FLAC 都可以，也可以拖進視窗。';
  }
  function renderEdit() {
    $('fTitle').value = song.title;
    $('fArtist').value = song.artist;
    if (document.activeElement !== $('fLyrics')) $('fLyrics').value = song.src;
    $('fPerLine').value = String(song.perLine || 'auto');
    renderAudioInfo();
    draft = null;
    renderPreview();
    renderNext();
    $('makeRomaji').hidden = !window.singalong || song.langs.indexOf('ja') < 0;
    $('makeRomaji').textContent = song.langs.indexOf('ro') >= 0 ? '用日文重新產生羅馬拼音' : '從日文自動產生羅馬拼音';
  }
  function parseDraft() {
    const pl = $('fPerLine').value;
    return Ly.parse($('fLyrics').value, { perLine: pl === 'auto' ? 0 : +pl });
  }
  function renderPreview() {
    const useDraft = draft !== null;
    const langs = useDraft ? draft.langs : song.langs;
    const lines = useDraft ? draft.lines : song.lines;
    $('previewNote').textContent = !lines.length ? '貼上歌詞後，這裡會顯示每一句怎麼被分開。'
      : (useDraft ? '還沒套用。' : '') + '共 ' + lines.length + ' 句，每句 ' + langs.length + ' 行。認錯語言的話，可以在下面改。';
    $('trackHeads').replaceChildren(...langs.map((lg, p) => {
      const d = document.createElement('label');
      d.className = 'track-head';
      d.append('第 ' + (p + 1) + ' 行');
      const sel = document.createElement('select');
      for (const [k, v] of Object.entries(Ly.LANGS)) sel.add(new Option(v, k, false, k === lg));
      sel.onchange = () => {
        langs[p] = sel.value;
        if (!useDraft) save();
        renderPreview();
      };
      d.append(sel);
      return d;
    }));
    const max = 300;
    $('preview').replaceChildren(...lines.slice(0, max).map(l => {
      const li = document.createElement('li');
      l.texts.forEach((t, p) => {
        const d = document.createElement('div');
        d.textContent = t || '（這行是空的）';
        if (!t) d.className = 'missing';
        d.title = Ly.LANGS[langs[p]] || '';
        li.append(d);
      });
      return li;
    }));
  }
  // 「下一步」提示：缺什麼就說什麼，都好了就一鍵往下走
  function renderNext() {
    if (!song) return;
    const box = $('nextStep'), timed = song.lines.some(l => l.s != null);
    let text = '', label = '', go = null;
    if (!song.lines.length && !hasAudio) { text = '先貼上歌詞（或開啟歌詞檔），再選一個音檔。'; }
    else if (!song.lines.length) { text = '音檔好了。接著貼上歌詞，按「套用歌詞」。'; }
    else if (!hasAudio) { label = '選擇音檔'; text = '歌詞好了。接著選這首歌的音檔。'; go = () => $('fileAudio').click(); }
    else if (!timed) {
      if (window.singalong) { label = '讓 AI 自動對時間'; text = '歌詞和音檔都好了。'; go = () => { show('time'); aiRun(); }; }
      else { label = '去排時間'; text = '歌詞和音檔都好了。'; go = () => show('time'); }
    } else { label = '去練唱'; text = '時間排好了。'; go = () => show('sing'); }
    box.hidden = !text;
    $('nextText').textContent = text;
    $('nextBtn').hidden = !go;
    $('nextBtn').textContent = label;
    $('nextBtn').onclick = go;
  }
  let previewTimer = 0;
  $('fLyrics').oninput = () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { draft = parseDraft(); renderPreview(); }, 250);
    $('applyNote').textContent = '改完記得按「套用歌詞」。';
  };
  $('fPerLine').onchange = () => { draft = parseDraft(); renderPreview(); };
  $('fTitle').oninput = () => { song.title = $('fTitle').value.trim() || '未命名的歌'; $('songName').textContent = song.title; save(); };
  $('fArtist').oninput = () => { song.artist = $('fArtist').value.trim(); save(); };
  $('applyLyrics').onclick = () => {
    const p = parseDraft();
    if (!p.lines.length) { toast('找不到歌詞，請先貼上或開啟歌詞檔。'); return; }
    const before = song.lines.length, hadTimes = song.lines.some(l => l.s != null);
    const langs = draft && draft.langs.length === p.langs.length ? draft.langs : p.langs;
    p.langs = langs;
    song.src = $('fLyrics').value;
    song.perLine = $('fPerLine').value === 'auto' ? 'auto' : +$('fPerLine').value;
    if (song.langs.length !== p.langs.length) song.show = [];
    applyParsed(song, p, hadTimes);
    save(true);
    draft = null;
    $('applyNote').textContent = '';
    renderPreview();
    renderNext();
    let msg = '已套用，共 ' + song.lines.length + ' 句。';
    if (hadTimes && before !== song.lines.length) msg += '句數從 ' + before + ' 變成 ' + song.lines.length + '，原本的時間照順序保留，請到「排時間」檢查。';
    toast(msg);
  };
  $('pickLyrics').onclick = () => $('fileLyrics').click();
  $('fileLyrics').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) loadLyricsIntoEditor(await readText(f), f.name);
  };
  function loadLyricsIntoEditor(text, name) {
    $('fLyrics').value = text;
    if (song.title === '未命名的歌' && name) { song.title = baseName(name); $('fTitle').value = song.title; save(); }
    draft = parseDraft();
    renderPreview();
    $('applyNote').textContent = '確認預覽沒問題後，按「套用歌詞」。';
  }
  $('pickAudio').onclick = () => $('fileAudio').click();
  $('fileAudio').onchange = e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) loadAudioFile(f);
  };

  // ---------- 排時間 ----------
  let tapIdx = 0;
  const history = [];
  const L = () => song.lines;
  // 一句的結尾：自己標的結尾，否則下一句的開頭，否則歌的結尾
  function endOf(i) {
    const l = L()[i];
    if (!l || l.s == null) return null;
    if (l.e != null) return l.e;
    for (let j = i + 1; j < L().length; j++) if (L()[j].s != null) return L()[j].s > l.s ? L()[j].s : null;
    return dur() || null;
  }
  function playingIndex(t) {
    let f = -1;
    L().forEach((l, i) => { if (l.s != null && l.s <= t + 0.02 && (f < 0 || l.s >= L()[f].s)) f = i; });
    return f;
  }
  function renderTime() {
    if (tapIdx > L().length) tapIdx = L().length;
    $('tReact').value = prefs.react;
    const sub = song.main === 0 ? 1 : 0;
    $('timeList').replaceChildren(...L().map((l, i) => {
      const li = document.createElement('li');
      li.dataset.i = i;
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = i + 1;
      const txt = document.createElement('span');
      txt.className = 'txt';
      const b = document.createElement('b');
      b.textContent = l.texts[song.main] || l.texts.find(Boolean) || '';
      txt.append(b);
      if (l.texts[sub]) { const sm = document.createElement('small'); sm.textContent = l.texts[sub]; txt.append(sm); }
      const tm = k => {
        const d = document.createElement('span');
        d.className = 'tm';
        const mk = (label, delta) => {
          const x = document.createElement('button');
          x.textContent = label;
          x.title = (k === 's' ? '開始' : '結束') + (delta > 0 ? '往後' : '往前') + ' 0.1 秒';
          x.onclick = ev => { ev.stopPropagation(); nudge(i, k, delta); };
          return x;
        };
        const v = document.createElement('span');
        v.textContent = (k === 's' ? '開始 ' : '結束 ') + (l[k] == null ? '—' : fmt(l[k], 2));
        if (l[k] == null) v.className = 'unset';
        d.append(mk('−', -0.1), v, mk('＋', 0.1));
        return d;
      };
      const clr = document.createElement('button');
      clr.className = 'clr';
      clr.textContent = '清除';
      clr.title = '清除這句的時間';
      clr.onclick = ev => { ev.stopPropagation(); l.s = null; l.e = null; l.check = false; l.w = null; save(); renderTime(); };
      li.append(num, txt, tm('s'), tm('e'), clr);
      if (l.check) { li.classList.add('check'); li.title = 'AI 對這句比較沒把握，請聽一次確認'; }
      li.onclick = () => {
        tapIdx = i;
        if (l.s != null) au.currentTime = Math.max(0, l.s - 1);
        else {
          const prev = L().slice(0, i).reverse().find(x => x.s != null);
          if (prev) au.currentTime = Math.max(0, prev.s);
        }
        markRows();
      };
      return li;
    }));
    markRows();
    renderAi();
  }
  function markRows() {
    const p = playingIndex(au.currentTime);
    const playing = p >= 0 && au.currentTime < (endOf(p) || 0) ? p : -1;
    for (const li of $('timeList').children) {
      const i = +li.dataset.i;
      li.classList.toggle('next', i === tapIdx);
      li.classList.toggle('playing', i === playing);
    }
    const nx = L()[tapIdx];
    $('tapHint').textContent = !L().length ? '先在「歌詞與音檔」貼上歌詞並套用。'
      : !hasAudio ? '先在「歌詞與音檔」選一個音檔。'
      : nx ? '下一次按空白鍵，會標成第 ' + (tapIdx + 1) + ' 句的開始：' + (nx.texts[song.main] || nx.texts.find(Boolean))
      : '全部標完了。可以按 Enter 標最後一句的結尾，或到「練唱」試試看。';
    markRows.last = p;
  }
  function scrollToRow(i) {
    const li = $('timeList').children[i];
    if (li) li.scrollIntoView({ block: 'nearest' });
  }
  async function tap() {
    if (!hasAudio || !L().length) return markRows();
    if (au.paused) { await play(); return; }
    const l = L()[tapIdx];
    if (!l) return;
    const t = Math.max(0, Math.round((au.currentTime - +prefs.react * au.playbackRate) * 100) / 100);
    const prev = L()[tapIdx - 1];
    history.push({ i: tapIdx, s: l.s, e: l.e, pe: prev ? prev.e : null });
    if (prev && prev.e != null && prev.e > t) prev.e = null;
    l.s = t;
    l.check = false;
    l.w = null;
    if (l.e != null && l.e <= t) l.e = null;
    tapIdx++;
    save();
    renderTime();
    scrollToRow(tapIdx);
  }
  function tapEnd() {
    const i = tapIdx - 1, l = L()[i];
    if (!l || l.s == null) return toast('先標這句的開始。');
    const t = Math.max(0, Math.round((au.currentTime - +prefs.react * au.playbackRate) * 100) / 100);
    if (t <= l.s) return toast('結尾要在開始之後。');
    history.push({ i, s: l.s, e: l.e, end: true, pe: null });
    l.e = t;
    l.w = null;
    save();
    renderTime();
  }
  function undo() {
    const h = history.pop();
    if (!h) return toast('沒有可以復原的。');
    const l = L()[h.i];
    const was = h.end ? l.e : l.s;
    l.s = h.s;
    l.e = h.e;
    if (!h.end) {
      const prev = L()[h.i - 1];
      if (prev && h.pe != null) prev.e = h.pe;
      tapIdx = h.i;
    }
    if (was != null) au.currentTime = Math.max(0, was - 3);
    save();
    renderTime();
  }
  function nudge(i, k, d) {
    const l = L()[i];
    if (l[k] == null) return toast('這句還沒有' + (k === 's' ? '開始' : '結束') + '時間。');
    const v = Math.max(0, Math.round((l[k] + d) * 100) / 100);
    if (k === 's' && l.e != null && v >= l.e) return toast('開始要在結束之前。');
    if (k === 'e' && v <= l.s) return toast('結束要在開始之後。');
    l[k] = v;
    l.check = false;
    l.w = null;
    save();
    renderTime();
  }
  function shiftAll(d) {
    for (const l of L()) {
      if (l.s != null) l.s = Math.max(0, Math.round((l.s + d) * 100) / 100);
      if (l.e != null) l.e = Math.max(0, Math.round((l.e + d) * 100) / 100);
      if (l.w) l.w = l.w.map(([t, f]) => [Math.round((t + d) * 100) / 100, f]);
    }
    save();
    renderTime();
    toast('所有時間' + (d > 0 ? '往後' : '往前') + ' ' + Math.abs(d) + ' 秒');
  }
  $('tap').onclick = tap;
  $('tapEnd').onclick = tapEnd;
  $('tapUndo').onclick = undo;
  $('tPlay').onclick = () => (au.paused ? play() : au.pause());
  $('tRate').onchange = () => { au.playbackRate = +$('tRate').value; };
  $('tReact').onchange = () => { prefs.react = $('tReact').value; savePrefs(); };
  $('shiftMinus').onclick = () => shiftAll(-0.1);
  $('shiftPlus').onclick = () => shiftAll(0.1);

  // 波形
  function sizeCanvas(c) {
    const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return { w, h, dpr };
  }
  function drawWaveAll() {
    const c = $('waveAll'), { w, h, dpr } = sizeCanvas(c), g = c.getContext('2d'), D = dur();
    g.clearRect(0, 0, w, h);
    if (!D) return;
    g.fillStyle = '#c9c3e0';
    if (peaks) {
      const per = peaks.length / w;
      for (let x = 0; x < w; x++) {
        let m = 0;
        for (let j = Math.floor(x * per); j < Math.floor((x + 1) * per); j++) if (peaks[j] > m) m = peaks[j];
        const bh = Math.max(1, m * h * 0.9);
        g.fillRect(x, (h - bh) / 2, 1, bh);
      }
    }
    g.fillStyle = '#f2387c';
    for (const l of L()) if (l.s != null) g.fillRect(Math.round(l.s / D * w), 0, Math.max(1, dpr), h * 0.3);
    g.fillStyle = '#221c47';
    g.fillRect(Math.round(au.currentTime / D * w), 0, 2 * dpr, h);
  }
  const ZOOM = 10; // 放大波形顯示幾秒
  function zoomRange() { const t = au.currentTime; const a = Math.max(0, t - ZOOM * 0.4); return [a, a + ZOOM]; }
  function drawWaveZoom() {
    const c = $('waveZoom'), { w, h, dpr } = sizeCanvas(c), g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    if (!dur()) return;
    const [a, b] = zoomRange(), X = t => (t - a) / (b - a) * w;
    if (peaks) {
      g.fillStyle = '#c9c3e0';
      for (let x = 0; x < w; x++) {
        const t0 = a + x / w * (b - a), t1 = a + (x + 1) / w * (b - a);
        let m = 0;
        for (let j = Math.floor(t0 * PPS); j <= Math.floor(t1 * PPS); j++) if (peaks[j] > m) m = peaks[j];
        const bh = Math.max(1, m * h * 0.85);
        g.fillRect(x, (h - bh) / 2, 1, bh);
      }
    }
    g.font = (12 * dpr) + 'px sans-serif';
    L().forEach((l, i) => {
      if (l.s != null && l.s >= a - 1 && l.s <= b) {
        const x = X(l.s);
        g.fillStyle = i === drag.i && drag.k === 's' ? '#221c47' : '#f2387c';
        g.fillRect(x - dpr, 0, 2 * dpr, h);
        g.fillText(String(i + 1), x + 4 * dpr, 14 * dpr);
      }
      if (l.e != null && l.e >= a && l.e <= b) {
        const x = X(l.e);
        g.fillStyle = i === drag.i && drag.k === 'e' ? '#221c47' : '#3d4bff';
        for (let y = 0; y < h; y += 8 * dpr) g.fillRect(x - dpr / 2, y, 1.5 * dpr, 4 * dpr);
        g.fillText(String(i + 1) + ' 完', x + 4 * dpr, h - 6 * dpr);
      }
    });
    g.fillStyle = '#221c47';
    g.fillRect(X(au.currentTime) - dpr, 0, 2 * dpr, h);
    for (let s = Math.ceil(a); s <= b; s++) {
      g.fillStyle = '#6e6890';
      g.fillRect(X(s), h - 4 * dpr, 1, 4 * dpr);
    }
  }
  $('waveAll').addEventListener('pointerdown', e => {
    const r = e.currentTarget.getBoundingClientRect();
    if (dur()) au.currentTime = (e.clientX - r.left) / r.width * dur();
  });
  // 放大波形：拖動開始線（粉紅）或結束線（藍色虛線）微調，點空白處跳到那裡
  const drag = { i: -1, k: null, range: null };
  $('waveZoom').addEventListener('pointerdown', e => {
    if (!dur()) return;
    const c = e.currentTarget, r = c.getBoundingClientRect(), range = zoomRange();
    const t = range[0] + (e.clientX - r.left) / r.width * ZOOM, tol = 8 / r.width * ZOOM;
    let best = null;
    L().forEach((l, i) => {
      for (const k of ['s', 'e']) if (l[k] != null && Math.abs(l[k] - t) < tol && (!best || Math.abs(l[k] - t) < best.d)) best = { i, k, d: Math.abs(l[k] - t) };
    });
    if (!best) { au.currentTime = Math.max(0, t); return; }
    Object.assign(drag, { i: best.i, k: best.k, range });
    c.setPointerCapture(e.pointerId);
  });
  $('waveZoom').addEventListener('pointermove', e => {
    if (drag.i < 0) return;
    const r = e.currentTarget.getBoundingClientRect(), l = L()[drag.i];
    let t = Math.max(0, drag.range[0] + (e.clientX - r.left) / r.width * ZOOM);
    if (drag.k === 's' && l.e != null) t = Math.min(t, l.e - 0.05);
    if (drag.k === 'e') t = Math.max(t, l.s + 0.05);
    l[drag.k] = Math.round(t * 100) / 100;
  });
  const endDrag = () => { if (drag.i >= 0) { L()[drag.i].check = false; L()[drag.i].w = null; drag.i = -1; save(); renderTime(); } };
  $('waveZoom').addEventListener('pointerup', endDrag);
  $('waveZoom').addEventListener('pointercancel', endDrag);


  // ---------- AI 自動對時間 ----------
  const bridge = window.singalong || null;
  const ASR_LANG = { ja: 'japanese', ro: 'japanese', zh: 'chinese', en: 'english', ko: 'korean' };
  let aiBusy = false, aiBefore = null;
  // 選哪一行給 AI 對：日文最好（AI 聽到的就是日文），其次中文、英文、韓文、羅馬拼音
  function aiTrack() {
    for (const lg of ['ja', 'zh', 'en', 'ko', 'ro']) { const p = song.langs.indexOf(lg); if (p >= 0) return p; }
    return -1;
  }
  // 把音檔解碼成 AI 要的 16kHz 單聲道
  async function audio16k() {
    const blob = await getAudio(song.id);
    if (!blob) throw new Error('找不到音檔，請在「歌詞與音檔」重新選擇。');
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    ctx.close();
    const off = new OfflineAudioContext(1, Math.ceil(buf.duration * 16000), 16000);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start();
    const out = await off.startRendering();
    return { data: out.getChannelData(0), duration: buf.duration };
  }
  function aiShow(stage, value) {
    $('aiBar').hidden = false;
    $('aiBar').firstChild.style.width = Math.round(value * 100) + '%';
    $('aiNote').textContent = stage;
  }
  function renderAi() {
    const ok = !!bridge;
    $('aiRun').disabled = !ok || aiBusy || !hasAudio || !L().length;
    $('aiModel').disabled = aiBusy;
    $('aiStop').hidden = !aiBusy;
    if (aiBusy || !L().some(l => l.s != null)) $('aiGoSing').hidden = true;
    $('aiUndo').hidden = aiBusy || !aiBefore;
    if (!ok) $('aiNote').textContent = 'AI 自動對時間只能在 Windows 版的練唱機裡用。';
    else if (!aiBusy && (!hasAudio || !L().length)) $('aiNote').textContent = '先在「歌詞與音檔」選好音檔、套用歌詞，AI 才能幫你對時間。';
  }
  async function aiRun() {
    if (!bridge || aiBusy) return renderAi();
    if (!hasAudio || !L().length) return renderAi();
    const p = aiTrack();
    if (p < 0) return toast('歌詞裡找不到 AI 能對的語言。');
    const lang = song.langs[p], model = $('aiModel').value;
    aiBusy = true;
    renderAi();
    au.pause();
    const off = bridge.onAiProgress(m => {
      if (m.stage === 'download') aiShow('第一次使用，正在下載 AI 模型：' + Math.round(m.loaded / 1048576) + ' / ' + Math.round(m.total / 1048576) + ' MB', m.value * 0.3);
      else if (m.stage === 'listen') aiShow('AI 正在聽歌：' + Math.round(m.value * 100) + '%', 0.3 + m.value * 0.68);
      else if (m.stage === 'align') aiShow('正在把歌詞對上去…', 0.99);
    });
    try {
      aiShow('正在讀取音檔…', 0.02);
      const lines = L().map(l => l.texts[p] || '');
      const cached = song.asr && song.asr.model === model && song.asr.lang === ASR_LANG[lang] ? song.asr.chunks : null;
      let job;
      if (cached) job = { chunks: cached, lines, lang, duration: dur() };
      else {
        const a = await audio16k();
        job = { audio: a.data.buffer, model, language: ASR_LANG[lang], lines, lang, duration: a.duration };
      }
      const res = await bridge.aiTime(job);
      aiBefore = L().map(l => ({ s: l.s, e: l.e, check: l.check, w: l.w || null }));
      song.asr = { model, lang: ASR_LANG[lang], chunks: res.chunks };
      let unsure = 0;
      res.times.forEach((t, i) => {
        const l = L()[i];
        l.s = t.s; l.e = t.e; l.w = t.w || null;
        l.check = t.guessed || t.conf < 0.35;
        if (l.check) unsure++;
      });
      tapIdx = L().length;
      save(true);
      $('aiGoSing').hidden = false;
      aiShow(unsure ? 'AI 對好了。' + unsure + ' 句比較沒把握，標成粉紅色「請確認」，聽一次再微調。' : 'AI 對好了，每句都有對到。建議還是從頭聽一次。', 1);
      toast('AI 對好了 ' + L().length + ' 句' + (unsure ? '，' + unsure + ' 句請確認' : ''));
    } catch (err) {
      const msg = String(err && err.message || err).replace(/^Error invoking remote method 'ai:time': (Error: )?/, '');
      $('aiBar').hidden = true;
      $('aiNote').textContent = msg === '已停止' ? '已停止。' : 'AI 沒有對成功：' + msg + '。如果是第一次使用，請確認電腦有連上網路（要下載模型）。';
    } finally {
      off();
      aiBusy = false;
      if (view === 'time') renderTime();
      renderAi();
    }
  }
  $('aiRun').onclick = aiRun;
  $('aiGoSing').onclick = () => show('sing');
  $('aiStop').onclick = () => bridge && bridge.aiCancel();
  $('aiUndo').onclick = () => {
    if (!aiBefore) return;
    aiBefore.forEach((b, i) => { if (L()[i]) Object.assign(L()[i], b); });
    aiBefore = null;
    save(true);
    renderTime();
    renderAi();
    $('aiNote').textContent = '已還原成 AI 對之前的時間。';
  };

  // 從日文自動產生羅馬拼音：已經有拼音行就換掉，沒有就加在日文下面
  async function makeRomaji() {
    const ja = song.langs.indexOf('ja');
    if (!bridge || ja < 0) return;
    $('makeRomaji').disabled = true;
    try {
      const ro = await bridge.romaji(song.lines.map(l => l.texts[ja] || ''));
      let rp = song.langs.indexOf('ro');
      if (rp < 0) {
        rp = ja + 1;
        song.langs.splice(rp, 0, 'ro');
        song.show.splice(rp, 0, true);
        song.lines.forEach(l => l.texts.splice(rp, 0, ''));
        if (song.main >= rp) song.main++;
      }
      song.lines.forEach((l, i) => { l.texts[rp] = ro[i] || ''; });
      song.main = rp;
      song.perLine = song.langs.length;
      song.src = song.lines.map(l => l.texts.join('\n')).join('\n\n') + '\n';
      built = new Map();
      builtSig = '';
      save(true);
      renderEdit();
      toast('羅馬拼音產生好了，' + song.lines.length + ' 句。有唸錯的地方可以直接在歌詞裡改，改完按「套用歌詞」。');
    } catch (err) {
      toast('羅馬拼音沒有產生成功：' + (err && err.message || err));
    } finally {
      $('makeRomaji').disabled = false;
    }
  }
  $('makeRomaji').onclick = makeRomaji;

  // ---------- 練唱 ----------
  let built = new Map(), builtSig = '', focus = -2, loopIdx = -1;
  function trackOrder() {
    const o = song.langs.map((_, p) => p).filter(p => song.show[p] !== false && p !== song.main);
    return song.show[song.main] === false ? o : [song.main, ...o];
  }
  function lineEl(i) {
    if (built.has(i)) return built.get(i);
    const l = L()[i], d = document.createElement('div');
    d.className = 'ly';
    d.dataset.i = i;
    for (const p of trackOrder()) {
      if (!l.texts[p]) continue;
      const tr = document.createElement('div');
      const main = p === song.main, latin = song.langs[p] === 'ro' || song.langs[p] === 'en';
      tr.className = 'tr ' + (main ? 'main' : 'sub') + (latin ? ' latin' : '');
      tr.lang = { ja: 'ja', ro: 'ja-Latn', zh: 'zh-Hant', en: 'en', ko: 'ko' }[song.langs[p]] || '';
      const us = Ly.units(l.texts[p], song.langs[p]);
      tr._units = us;
      for (const u of us) {
        const s = document.createElement('span');
        if (main && u.w) {
          // 大字那行：每個音節做成一個音符方塊
          s.className = 'nt';
          const inner = document.createElement('span');
          inner.textContent = u.t;
          s.append(inner);
        } else if (main && /^\s+$/.test(u.t)) {
          s.className = 'gap';
          s.textContent = ' ';
        } else {
          s.textContent = u.t;
          if (u.w) s.className = 'u'; else if (main) s.className = 'pun';
        }
        tr.append(s);
      }
      d.append(tr);
    }
    const bar = document.createElement('div');
    bar.className = 'bar';
    d.append(bar);
    d.onclick = () => jumpTo(i);
    built.set(i, d);
    return d;
  }
  function renderSing() {
    document.documentElement.style.setProperty('--size', prefs.size);
    const sig = JSON.stringify([song.id, song.main, song.show, song.langs, song.lines.map(l => l.texts)]);
    if (sig !== builtSig) { built = new Map(); builtSig = sig; focus = -2; }
    const sel = $('sMain');
    sel.replaceChildren(...song.langs.map((lg, p) => new Option((Ly.LANGS[lg] || lg) + (song.langs.filter(x => x === lg).length > 1 ? ' ' + (p + 1) : ''), p, false, p === song.main)));
    $('sTracks').replaceChildren(...song.langs.map((lg, p) => {
      const lab = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = song.show[p] !== false;
      cb.onchange = () => { song.show[p] = cb.checked; save(); renderSing(); };
      lab.append(cb, Ly.LANGS[lg] || lg);
      lab.title = '顯示或遮住' + (Ly.LANGS[lg] || '') + '（遮住可以測試自己背起來沒）';
      return lab;
    }));
    const timed = L().some(l => l.s != null);
    $('untimed').hidden = timed;
    $('goAi').hidden = !bridge;
    $('sLoop').setAttribute('aria-pressed', loopIdx >= 0);
    updateStage(true);
  }
  function layoutStage(f) {
    const box = $('lines'), want = [];
    const idx = [f - 1, f, f + 1, f + 2], cls = ['prev', 'cur', 'next', 'next2'];
    idx.forEach((i, k) => {
      if (k === 0 && i < 0) {
        // 第一句前面沒有上一句：放一個看不見的佔位，讓目前這句一樣待在同一個高度
        if (!layoutStage.ghost) { const g = document.createElement('div'); g.className = 'ly prev ghost'; g.innerHTML = '<div class="tr main">　</div>'; layoutStage.ghost = g; }
        want.push(layoutStage.ghost);
        return;
      }
      if (i < 0 || i >= L().length) return;
      const el = lineEl(i);
      el.className = 'ly ' + cls[k];
      if (k === 1 && focus !== -2 && f !== focus) { void el.offsetWidth; el.classList.add('enter'); }
      for (const tr of el.children) for (const s of tr.children) s.style.removeProperty('--p');
      el.style.removeProperty('--pg');
      want.push(el);
    });
    box.replaceChildren(...want);
  }
  function setProgress(i, prog) {
    const el = built.get(i);
    if (!el) return;
    for (const tr of el.children) {
      if (!tr._units) continue;
      const f = Ly.fill(tr._units, prog), sp = tr.children;
      for (let k = 0; k < sp.length; k++) sp[k].style.setProperty('--p', f[k]);
    }
  }
  function nextTimed(after) {
    for (let j = after + 1; j < L().length; j++) if (L()[j].s != null) return j;
    return -1;
  }
  function updateStage(force) {
    if (!song || !L().length) { $('lines').replaceChildren(); return; }
    const t = au.currentTime, p = playingIndex(t), e = p >= 0 ? endOf(p) : null;
    const active = p >= 0 && e != null && t < e;
    let f = active ? p : nextTimed(p);
    if (f < 0) f = p >= 0 ? p : 0;
    if (force || f !== focus) { layoutStage(f); focus = f; }
    const l = L()[f];
    // 有 AI 抓到的逐字時間就照它跑字，否則把時間平均分給每個字
    const prog = active && l.s != null ? (l.w && l.e != null ? Align.progress(l, t) : (t - l.s) / (e - l.s)) : (p === f && !active ? 1 : 0);
    setProgress(f, prog);
    // 下一句底下的線跟著這句的進度填滿，填滿時就換它開唱
    const nx = built.get(f + 1);
    if (nx) nx.style.setProperty('--pg', Math.min(1, Math.max(0, prog)));
    // 間奏倒數
    const cd = $('countdown');
    const left = !active && l && l.s != null && l.s > t ? (l.s - t) / (au.playbackRate || 1) : 0;
    cd.hidden = !(left > 0.3 && left < 30 && (!au.paused || left > 0));
    if (!cd.hidden) {
      cd.lastChild.textContent = Math.ceil(left) + ' 秒後開始';
      [...cd.querySelectorAll('i')].forEach((d, k) => d.classList.toggle('on', left <= 3 - k));
    }
    if (left > 30 || !l || l.s == null) cd.hidden = true;
  }
  function jumpTo(i) {
    const l = L()[i];
    if (!l || l.s == null) return;
    au.currentTime = Math.max(0, l.s - 1);
    if (loopIdx >= 0) loopIdx = i;
    updateStage(true);
  }
  function stepLine(d) {
    const t = au.currentTime, p = playingIndex(t);
    const base = focus >= 0 ? focus : Math.max(0, p);
    let j = base + d;
    while (j >= 0 && j < L().length && L()[j].s == null) j += d;
    if (j >= 0 && j < L().length) jumpTo(j);
  }
  $('sPlay').onclick = () => (au.paused ? play() : au.pause());
  $('sPrev').onclick = () => stepLine(-1);
  $('sNext').onclick = () => stepLine(1);
  $('sLoop').onclick = () => {
    loopIdx = loopIdx >= 0 ? -1 : Math.max(0, focus);
    $('sLoop').setAttribute('aria-pressed', loopIdx >= 0);
    if (loopIdx >= 0) toast('會一直重複第 ' + (loopIdx + 1) + ' 句');
  };
  $('sRate').onchange = () => { au.playbackRate = +$('sRate').value; };
  $('sMain').onchange = () => { song.main = +$('sMain').value; song.show[song.main] = true; save(); renderSing(); };
  const setSize = d => { prefs.size = Math.min(2, Math.max(0.6, Math.round((prefs.size + d) * 10) / 10)); savePrefs(); document.documentElement.style.setProperty('--size', prefs.size); };
  $('sSmaller').onclick = () => setSize(-0.1);
  $('sBigger').onclick = () => setSize(0.1);
  $('sFull').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('v-sing').requestFullscreen().catch(() => {}));
  $('goTime').onclick = () => show('time');
  $('goAi').onclick = () => { show('time'); aiRun(); };
  $('seek').oninput = () => { if (dur()) au.currentTime = $('seek').value / 1000 * dur(); };

  // 匯出
  $('sExport').onclick = e => {
    const m = $('exportMenu'), r = e.currentTarget.getBoundingClientRect();
    m.hidden = !m.hidden;
    m.style.right = (innerWidth - r.right) + 'px';
    m.style.bottom = (innerHeight - r.top + 6) + 'px';
  };
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name.replace(/[\\/:*?"<>|]/g, '_');
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  for (const b of document.querySelectorAll('[data-export]')) b.onclick = () => {
    $('exportMenu').hidden = true;
    const k = b.dataset.export, name = song.title || 'song';
    if (k === 'json') {
      const { id, audioName, created, updated, ...rest } = song;
      download(name + '.singalong.json', JSON.stringify(Object.assign({ format: 'singalong', version: 1 }, rest), null, 1), 'application/json');
    } else download(name + '.lrc', Ly.toLRC(song, k === 'lrc-main' ? song.main : null), 'text/plain');
  };
  document.addEventListener('pointerdown', e => {
    if (!$('exportMenu').hidden && !e.target.closest('#exportMenu,#sExport')) $('exportMenu').hidden = true;
  });


  // ---------- 練唱畫面的效果：鋼琴捲軸和頻譜 ----------
  const ROLL_PAST = 2, ROLL_AHEAD = 7, ROWS = 7, BLACK = [1, 3, 6, 8, 10];
  // 每句在捲軸上的高度：由歌詞算出來的假音高，只是讓畫面像在編輯器裡的旋律
  function pitchRow(i) {
    const txt = L()[i].texts[song.main] || '';
    let h = 0;
    for (const ch of txt) h = (h * 31 + ch.codePointAt(0)) % 997;
    return (i * 2 + h) % (ROWS - 1);
  }
  function drawRoll() {
    const c = $('roll'), { w, h, dpr } = sizeCanvas(c), g = c.getContext('2d');
    const keyW = 46 * dpr, rowH = h / ROWS, t = au.currentTime, a = t - ROLL_PAST, b = t + ROLL_AHEAD;
    const X = x => keyW + (x - a) / (b - a) * (w - keyW);
    g.clearRect(0, 0, w, h);
    for (let r = 0; r < ROWS; r++) {
      const y = r * rowH, black = BLACK.includes((ROWS - 1 - r + 4) % 12);
      g.fillStyle = black ? '#f1eff8' : '#ffffff';
      g.fillRect(keyW, y, w - keyW, rowH);
      g.fillStyle = '#ffffff';
      g.fillRect(0, y, keyW, rowH);
      if (black) { g.fillStyle = '#221c47'; g.fillRect(0, y + 2 * dpr, keyW * 0.6, rowH - 4 * dpr); }
      g.fillStyle = '#e4e1ef';
      g.fillRect(keyW, y + rowH - 1, w - keyW, 1);
    }
    for (let s = Math.ceil(a * 2) / 2; s <= b; s += 0.5) {
      g.fillStyle = Number.isInteger(s / 2) ? '#d3cfe4' : '#ebe9f3';
      g.fillRect(Math.round(X(s)), 0, 1, h);
    }
    g.font = '600 ' + Math.round(rowH * 0.58) + 'px "Yu Gothic UI","Microsoft JhengHei UI",sans-serif';
    g.textBaseline = 'middle';
    L().forEach((l, i) => {
      if (l.s == null) return;
      const e = endOf(i);
      if (e == null || e < a || l.s > b) return;
      const x0 = Math.max(keyW, X(l.s)), x1 = X(e), y = (ROWS - 1 - pitchRow(i)) * rowH + 2, bh = rowH - 4;
      if (x1 <= x0) return;
      const sung = t >= e ? 1 : t <= l.s ? 0 : (t - l.s) / (e - l.s), sx = X(l.s) + (X(e) - X(l.s)) * sung;
      g.fillStyle = '#f2387c';
      g.fillRect(x0, y, x1 - x0, bh);
      if (sx > x0) { g.fillStyle = '#221c47'; g.fillRect(x0, y, Math.min(sx, x1) - x0, bh); }
      g.fillStyle = '#ffffff';
      g.fillRect(x0, y, 2 * dpr, bh);
      g.save();
      g.beginPath(); g.rect(x0, y, x1 - x0, bh); g.clip();
      g.fillStyle = '#ffffff';
      g.fillText(l.texts[song.main] || l.texts.find(Boolean) || '', x0 + 5 * dpr, y + bh / 2);
      g.restore();
    });
    const px = X(t);
    g.fillStyle = '#3d4bff';
    g.fillRect(px - dpr, 0, 2 * dpr, h);
  }
  // 音量線：跟鋼琴捲軸同一條時間軸，唱過的部分是深靛藍，還沒到的是粉紅
  function drawLane() {
    const c = $('lane'), { w, h, dpr } = sizeCanvas(c), g = c.getContext('2d');
    const keyW = 46 * dpr, t = au.currentTime, a = t - ROLL_PAST, b = t + ROLL_AHEAD;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#f6f5fa';
    g.fillRect(0, 0, keyW, h);
    g.fillStyle = '#6e6890';
    g.font = (11 * dpr) + 'px "Yu Gothic UI","Microsoft JhengHei UI",sans-serif';
    g.textBaseline = 'middle';
    g.fillText('音量', 9 * dpr, h / 2);
    if (!peaks) return;
    const px = keyW + ROLL_PAST / (b - a) * (w - keyW);
    const level = x => {
      const tt = a + (x - keyW) / (w - keyW) * (b - a), j = Math.floor(tt * PPS);
      if (j < 0 || j >= peaks.length) return 0;
      let m = 0;
      for (let k = Math.max(0, j - 3); k <= Math.min(peaks.length - 1, j + 3); k++) m = Math.max(m, peaks[k]);
      return m;
    };
    const path = (x0, x1) => {
      g.beginPath();
      g.moveTo(x0, h);
      for (let x = x0; x <= x1; x += 2 * dpr) g.lineTo(x, h - 4 * dpr - level(x) * (h - 10 * dpr));
      g.lineTo(x1, h);
      g.closePath();
    };
    path(keyW, px); g.fillStyle = '#221c47'; g.fill();
    path(px, w); g.fillStyle = '#ffe0eb'; g.fill();
    g.strokeStyle = '#f2387c'; g.lineWidth = 1.5 * dpr;
    g.beginPath();
    for (let x = px; x <= w; x += 2 * dpr) { const y = h - 4 * dpr - level(x) * (h - 10 * dpr); x === px ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.stroke();
    g.fillStyle = '#3d4bff';
    g.fillRect(px - dpr, 0, 2 * dpr, h);
  }
  // ---------- 每一格畫面更新 ----------
  function frame() {
    requestAnimationFrame(frame);
    if (!song) return;
    const t = au.currentTime;
    if (loopIdx >= 0 && !au.paused) {
      const l = L()[loopIdx], e = endOf(loopIdx);
      if (l && l.s != null && e != null && t >= e) au.currentTime = Math.max(0, l.s - 1);
    }
    const playLabel = au.paused ? '播放' : '暫停';
    if (view === 'time') {
      $('tPlay').textContent = playLabel;
      $('tClock').textContent = fmt(t, 1) + ' / ' + fmt(dur());
      drawWaveAll();
      drawWaveZoom();
      if (playingIndex(t) !== markRows.last) markRows();
    } else if (view === 'sing') {
      $('sPlay').textContent = playLabel;
      $('sClock').textContent = fmt(t) + ' / ' + fmt(dur());
      if (document.activeElement !== $('seek')) $('seek').value = dur() ? Math.round(t / dur() * 1000) : 0;
      updateStage(false);
      drawRoll();
      drawLane();
    }
  }
  requestAnimationFrame(frame);
  au.addEventListener('seeked', () => { if (view === 'time') markRows(); });

  // ---------- 鍵盤 ----------
  addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('input[type=text],textarea,select')) return;
    const k = e.key;
    if (view === 'time') {
      if (k === ' ') { e.preventDefault(); if (!e.repeat) tap(); }
      else if (k === 'Enter') { e.preventDefault(); tapEnd(); }
      else if (k === 'Backspace') { e.preventDefault(); undo(); }
      else if (k.toLowerCase() === 'p') au.paused ? play() : au.pause();
      else if (k === 'ArrowLeft') { e.preventDefault(); au.currentTime = Math.max(0, au.currentTime - 2); }
      else if (k === 'ArrowRight') { e.preventDefault(); au.currentTime = Math.min(dur(), au.currentTime + 2); }
      else if (k === 'ArrowUp') { e.preventDefault(); tapIdx = Math.max(0, tapIdx - 1); markRows(); scrollToRow(tapIdx); }
      else if (k === 'ArrowDown') { e.preventDefault(); tapIdx = Math.min(L().length, tapIdx + 1); markRows(); scrollToRow(tapIdx); }
    } else if (view === 'sing') {
      if (k === ' ') { e.preventDefault(); au.paused ? play() : au.pause(); }
      else if (k === 'ArrowLeft') { e.preventDefault(); stepLine(-1); }
      else if (k === 'ArrowRight') { e.preventDefault(); stepLine(1); }
      else if (k.toLowerCase() === 'l') $('sLoop').click();
      else if (k.toLowerCase() === 'f') $('sFull').click();
      else if (k === '+' || k === '=') setSize(0.1);
      else if (k === '-') setSize(-0.1);
    }
  });

  // ---------- 拖放檔案 ----------
  let dragDepth = 0;
  addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; document.body.classList.add('drag'); } });
  addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('drag'); } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', async e => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('drag');
    const files = [...e.dataTransfer.files];
    const isAudio = f => /^audio\//.test(f.type) || /\.(mp3|m4a|wav|ogg|flac|aac|opus)$/i.test(f.name);
    const audio = files.find(isAudio), texts = files.filter(f => !isAudio(f));
    if (!song) {
      // 在歌單：每個歌詞檔變成一首歌；只有音檔的話就用它開一首新歌
      let last = null;
      for (const f of texts) last = await importLyricFile(f);
      if (!last && audio) {
        song = newSongObj(baseName(audio.name));
        await putSong(song);
        clearAudio();
        await loadAudioFile(audio);
        return show('edit');
      }
      if (last && audio && texts.length === 1) {
        await openSong(last, 'edit');
        await loadAudioFile(audio);
        return;
      }
      return renderLibrary();
    }
    if (audio) await loadAudioFile(audio);
    if (texts[0]) {
      if (view !== 'edit') show('edit');
      loadLyricsIntoEditor(await readText(texts[0]), texts[0].name);
    }
  });

  addEventListener('beforeunload', () => save(true));
  addEventListener('resize', () => { if (view === 'sing') updateStage(true); });

  // ---------- 自動更新 ----------
  if (bridge && bridge.onUpdate) {
    const showUpdate = m => {
      if (!m) return;
      const bar = $('updateBar');
      if (m.state === 'downloading') { bar.hidden = false; $('updateText').textContent = '正在下載新版 ' + (m.version || '') + (m.percent ? '（' + Math.round(m.percent) + '%）' : '') + '，下載好會提醒你。'; $('updateBtn').hidden = true; }
      else if (m.state === 'ready') { bar.hidden = false; $('updateText').textContent = '新版 ' + m.version + ' 下載好了。關掉程式時會自動更新，也可以現在就更新。'; $('updateBtn').hidden = false; }
      else if (m.state === 'portable') { bar.hidden = false; $('updateText').textContent = '有新版 ' + m.version + '。免安裝版沒辦法自動更新，改用安裝版（SingAlong-Setup）之後就會自動更新。'; $('updateBtn').hidden = true; }
    };
    bridge.onUpdate(showUpdate);
    bridge.updateState().then(showUpdate).catch(() => {});
    $('updateBtn').onclick = () => { save(true); bridge.installUpdate(); };
    bridge.version().then(v => { $('appVersion').textContent = '練唱機 ' + v; }).catch(() => {});
  }

  // 測試用
  window.__app = { get song() { return song; }, show, openSong, get view() { return view; } };
  show('library');
})();
