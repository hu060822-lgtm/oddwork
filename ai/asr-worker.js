// AI 自動對時間：在獨立的背景程序裡跑語音辨識（Whisper），不會卡住畫面。
// 主程序丟來 16kHz 單聲道音訊和歌詞，這裡回傳辨識結果和每句的時間。
'use strict';
const path = require('path');
const Align = require('../app/align.js');
const Japanese = require('./japanese.js');

let electronNet = null;
try { electronNet = require('electron').net; } catch (_) { /* 在一般 Node 裡跑（測試）時沒有 */ }

const post = msg => (process.parentPort ? process.parentPort.postMessage(msg) : process.send && process.send(msg));

const WINDOW = 30, STEP = 26; // 每次辨識 30 秒，前後重疊 4 秒

async function run(job) {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = job.cacheDir;
  env.allowLocalModels = false;
  if (electronNet) env.fetch = (url, init) => electronNet.fetch(url, init);

  // 下載模型（第一次）時回報進度
  const files = {};
  const asr = await pipeline('automatic-speech-recognition', job.model, {
    dtype: 'q8',
    progress_callback: p => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        let a = 0, b = 0;
        for (const [x, y] of Object.values(files)) { a += x; b += y; }
        post({ type: 'progress', stage: 'download', value: a / b, loaded: a, total: b });
      }
    }
  });

  const audio = new Float32Array(job.audio);
  const sr = 16000, total = audio.length / sr;
  const chunks = [];
  for (let start = 0; start < total; start += STEP) {
    post({ type: 'progress', stage: 'listen', value: Math.min(1, start / total) });
    const seg = audio.subarray(Math.floor(start * sr), Math.min(audio.length, Math.floor((start + WINDOW) * sr)));
    if (seg.length < sr * 0.5) break;
    const out = await asr(seg, { language: job.language, task: 'transcribe', return_timestamps: 'word' });
    // 重疊區只留一邊：前一段負責前 28 秒，這一段從第 2 秒之後開始算
    const lo = start === 0 ? -1 : (WINDOW - STEP) / 2, hi = start + STEP >= total ? Infinity : WINDOW - (WINDOW - STEP) / 2;
    for (const c of out.chunks || []) {
      const [s, e] = c.timestamp;
      if (s == null || s < lo || s >= hi) continue;
      chunks.push({ text: c.text, timestamp: [start + s, e == null ? null : start + e] });
    }
  }
  post({ type: 'progress', stage: 'align', value: 1 });
  return chunks;
}

// 把辨識結果對到歌詞
async function alignJob(job, chunks) {
  let reading = null;
  if (job.lang === 'ja') reading = await Japanese.readingFn(job.dicPath);
  else if (job.lang === 'ro') {
    const toKana = await Japanese.readingFn(job.dicPath);
    // 羅馬拼音的歌詞：把辨識結果也轉成羅馬拼音再比
    reading = s => (/[a-z]/i.test(s) && !/[\u3040-\u30ff\u3400-\u9fff]/.test(s) ? s : Japanese.kanaToRomaji(toKana(s)));
  }
  return Align.align(job.lines, chunks, { reading, duration: job.duration });
}

async function handle(job) {
  try {
    const chunks = job.chunks || await run(job);
    const times = await alignJob(job, chunks);
    post({ type: 'done', chunks, times });
  } catch (err) {
    post({ type: 'error', message: String(err && err.message || err) });
  }
}

if (process.parentPort) process.parentPort.on('message', e => handle(e.data));
else process.on('message', handle);

module.exports = { run, alignJob, WINDOW, STEP, _path: path };
