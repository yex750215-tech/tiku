'use strict';
/**
 * 威学题库 v4 — 实机双栏原卷对比视觉审计引擎 (visual_diff_audit.js)
 *
 * 将「LEFT: 原卷 Word PDF 真实裁剪图」与「RIGHT: 实时 Chrome 渲染网页题卡截图」
 * 自动拼接为一张高清并排对比图，彻底告别“盲审 JSON”！
 *
 * 用法:
 *   node scripts/visual_diff_audit.js --book 1B --qs AR1B11-L1-01,AR1B11-L1-03,AR1B11-L2-25,AR1B11-MC-01 --out scratch/visual_diff
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { batchCropPngs, batchStitchComparisons } = require('./lib/spatial_engine.js');

const ROOT = path.resolve(__dirname, '..');
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = path.join(ROOT, 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）');
const DEFAULT_CACHE = 'C:/Users/张俊加/.dsh/agy-accounts/acc_1797245287227_sjx7x/.gemini/antigravity-cli/brain/42cfbc76-7db5-4d80-8632-bdd39764bcaa/scratch/spatial_cache';

const BOOK_ID_MAP = {
  '1A': 'DSE-PEARSON-MIA-1A_PILOT_111',
  '1B': 'DSE-PEARSON-MIA-1B_P1B_121',
  '2A': 'DSE-PEARSON-MIA-2A_P2A_131',
  '2B': 'DSE-PEARSON-MIA-2B_P2B_141',
  '3A': 'DSE-PEARSON-MIA-3A_P3A_151',
  '3B': 'DSE-PEARSON-MIA-3B_P3B_161',
};

async function captureWebCards(targets, outDir, serverUrl = 'http://127.0.0.1:8788') {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-vdiff-'));
  const port = 19400 + Math.floor(Math.random() * 400);
  const chrome = spawn(CHROME_PATH, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1440,1100',
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
  const saved = [];
  try {
    let target;
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 150));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (res.ok) {
          const list = await res.json();
          target = list.find(t => t.type === 'page');
          if (target?.webSocketDebuggerUrl) break;
        }
      } catch {}
    }
    if (!target) throw new Error('Chrome CDP not ready');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let msgId = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
      }
    };
    const cdp = (method, params = {}) => new Promise((res, rej) => {
      const id = ++msgId;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: `${serverUrl}/` });
    for (let i = 0; i < 80; i++) {
      await new Promise(r => setTimeout(r, 150));
      const r = await cdp('Runtime.evaluate', {
        expression: `!!(window.TikuApp?.books?.switchBook && window.TikuApp?.state?.booksManifest?.books?.length)`,
        returnByValue: true,
      });
      if (r.result?.value) break;
    }

    // Group targets by book so each book loads only once
    const byBook = new Map();
    for (const t of targets) {
      if (!byBook.has(t.bookCode)) byBook.set(t.bookCode, []);
      byBook.get(t.bookCode).push(t);
    }

    for (const [bookCode, list] of byBook.entries()) {
      const bookId = BOOK_ID_MAP[bookCode];
      await cdp('Runtime.evaluate', {
        expression: `(async () => {
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          if (window.TikuApp.state.currentBookId !== ${JSON.stringify(bookId)}) {
            await window.TikuApp.books.switchBook(${JSON.stringify(bookId)});
            await sleep(400);
          }
          // Wait until cards render for the switched book
          for (let i = 0; i < 40; i++) {
            if (window.TikuApp.state.currentBookId === ${JSON.stringify(bookId)} && document.querySelectorAll('.q-card').length > 0) break;
            await sleep(150);
          }
          await sleep(250);
          return document.querySelectorAll('.q-card').length;
        })()`,
        awaitPromise: true,
        returnByValue: true,
      });

      for (const t of list) {
        const cardRes = await cdp('Runtime.evaluate', {
          expression: `(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const el = Array.from(document.querySelectorAll('.q-card')).find(c => {
              const n = c.querySelector('.q-num');
              return n && n.textContent.trim() === 'Q${t.qNum}';
            });
            if (!el) return { found: false };
            el.scrollIntoView({ behavior: 'instant', block: 'center' });
            const imgs = Array.from(el.querySelectorAll('img'));
            imgs.forEach(im => { im.loading = 'eager'; });
            await Promise.all(imgs.map(im => im.complete ? Promise.resolve() : new Promise(res => {
              im.onload = res; im.onerror = res; setTimeout(res, 3000);
            })));
            await Promise.all(imgs.map(im => im.decode ? im.decode().catch(() => {}) : Promise.resolve()));
            await sleep(150);
            // Re-center after images finish expanding card height; temporarily hide fixed topbar so it never slices tall cards
            const tb = document.querySelector('.topbar');
            const prevTbVis = tb ? tb.style.visibility : '';
            if (tb) tb.style.visibility = 'hidden';
            el.scrollIntoView({ behavior: 'instant', block: 'center' });
            await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const r = el.getBoundingClientRect();
            const docX = Math.max(0, Math.floor(r.left + window.scrollX));
            const docY = Math.max(0, Math.floor(r.top + window.scrollY));
            const clipW = Math.min(1440, Math.ceil(r.width));
            const clipH = Math.ceil(r.height);
            return {
              found: true,
              prevTbVis,
              clip: { x: docX, y: docY, width: clipW, height: clipH, scale: 1 },
              nImgs: imgs.length,
              nBroken: imgs.filter(im => !im.complete || im.naturalWidth === 0).length,
              hasFigRight: !!el.querySelector('.q-layout-fig-right'),
            };
          })()`,
          awaitPromise: true,
          returnByValue: true,
        });
        const info = cardRes.result?.value;
        if (!info?.found) {
          saved.push({ ...t, ok: false, reason: 'card-not-found' });
          console.log(`  [MISS] ${bookCode} ${t.qNum}: card-not-found`);
          continue;
        }
        const shot = await cdp('Page.captureScreenshot', {
          format: 'png',
          clip: info.clip,
          captureBeyondViewport: true,
        });
        await cdp('Runtime.evaluate', {
          expression: `(() => { const tb = document.querySelector('.topbar'); if (tb) tb.style.visibility = ${JSON.stringify(info.prevTbVis || '')}; })()`,
        });
        const cardPath = path.join(outDir, `card_${t.qNum}.png`);
        fs.writeFileSync(cardPath, Buffer.from(shot.data, 'base64'));
        const sz = fs.statSync(cardPath).size;
        saved.push({ ...t, ok: true, cardPath, nImgs: info.nImgs, nBroken: info.nBroken, hasFigRight: info.hasFigRight, clip: info.clip, bytes: sz });
        console.log(`  [OK] ${bookCode} ${t.qNum.padEnd(16)} clip=${info.clip.width}x${info.clip.height} imgs=${info.nImgs} broken=${info.nBroken} figRight=${info.hasFigRight} bytes=${sz}`);
      }
    }
    return saved;
  } finally {
    if (ws) try { ws.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
  const book = (getArg('--book') || '1B').toUpperCase();
  const qsArg = getArg('--qs');
  const outDir = getArg('--out') || path.join(ROOT, '../visual_diff');
  const cacheDir = getArg('--cache') || path.join(DEFAULT_CACHE, book);
  if (!qsArg) {
    console.error('Usage: node scripts/visual_diff_audit.js --book <1A|1B> --qs Q1,Q2,... --out <dir>');
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const wanted = new Set(qsArg.split(',').map(s => s.trim()));
  const ds = JSON.parse(fs.readFileSync(path.join(BASE, `Book_${book}`, 'questions.json'), 'utf8'));
  const targets = [];
  for (const s of ds.sections) {
    for (const q of s.questions) {
      if (wanted.has(q.num)) {
        targets.push({ bookCode: book, qNum: q.num, layout: q.layout || null });
      }
    }
  }
  console.log(`Capturing ${targets.length} live rendered cards from http://127.0.0.1:8788 ...`);
  const shots = await captureWebCards(targets, outDir);

  // If layout has sourceDoc + sourcePage + cropNorm and page PNG exists in cache, stitch side-by-side!
  const crops = [];
  const stitchPairs = [];
  for (const s of shots) {
    if (!s.ok || !s.layout?.sourceDoc || !s.layout?.sourcePage) continue;
    const base = s.layout.sourceDoc.replace(/\.docx$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_');
    const pagePng = path.join(cacheDir, `pages_${base}`, `page_${String(s.layout.sourcePage).padStart(2, '0')}.png`);
    if (!fs.existsSync(pagePng)) continue;
    const cn = s.layout.cropNorm || { x: 0.04, y: 0.06, w: 0.92, h: 0.88 };
    const srcCropPath = path.join(outDir, `src_${s.qNum}.png`);
    // Infer PNG pixel dimensions quickly from header
    const hdr = fs.readFileSync(pagePng).subarray(0, 24);
    const pw = hdr.readUInt32BE(16), ph = hdr.readUInt32BE(20);
    crops.push({
      srcPath: pagePng, dstPath: srcCropPath,
      x: Math.round(cn.x * pw), y: Math.round(cn.y * ph),
      w: Math.round(cn.w * pw), h: Math.round(cn.h * ph),
      pad: 12, autoTrim: true,
    });
    stitchPairs.push({
      leftPath: srcCropPath, rightPath: s.cardPath,
      dstPath: path.join(outDir, `diff_${s.qNum}.png`),
      label: `${s.qNum} (${s.layout.sourceDoc} p.${s.layout.sourcePage})`,
    });
  }
  if (crops.length) batchCropPngs(crops);
  if (stitchPairs.length) batchStitchComparisons(stitchPairs);
  console.log(`Captured ${shots.filter(x => x.ok).length}/${targets.length} cards, stitched ${stitchPairs.length} side-by-side diffs -> ${outDir}`);
}

main().catch(err => { console.error(err); process.exit(1); });
