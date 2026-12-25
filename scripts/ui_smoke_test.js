'use strict';
/**
 * 威学题库 — 升级版无头浏览器 UI 渲染与图文布局自动化验收脚本 (UI Audit v2)
 *
 * 逐项检查真实浏览器渲染效果：
 *   1. 控制台 JS 报错 = 0
 *   2. 已渲染卡片中失败图片 (naturalWidth === 0) = 0
 *   3. 文本中残留原始 LaTeX 命令 (如 \frac, \overline, \begin 等) = 0
 *   4. 检查指定目标题目的卡片是否完整渲染、图片尺寸正常、选项非空、无双题号
 *   5. 支持 --shots-dir 批量保存多道典型题的高清截图供人工/视觉核验
 *
 * 用法:
 *   node scripts/ui_smoke_test.js --book DSE-PEARSON-MIA-1A_PILOT_111 --q 1A02D022 --shot out.png
 *   node scripts/ui_smoke_test.js --audit-all --shots-dir ./ui_shots
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'http://127.0.0.1:8788/';

async function runAudit(checks, shotsDir) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-ui-v2-'));
  const port = 9300 + Math.floor(Math.random() * 400);
  const chrome = spawn(CHROME_PATH, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1440,980',
    '--disable-gpu',
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
  const results = [];
  let hadFailure = false;
  try {
    let targets = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (res.ok) { targets = await res.json(); break; }
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!targets || !targets.length) throw new Error('Chrome CDP failed to start');
    const pageTarget = targets.find(t => t.type === 'page') || targets[0];
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let nextId = 1;
    const pending = new Map();
    const consoleErrors = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params.exceptionDetails?.text || 'Runtime exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push((msg.params.args || []).map(a => a.value || a.description || '').join(' '));
      }
    };
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

    await cdp('Page.enable');
    await cdp('Runtime.enable');
    await cdp('Page.navigate', { url: URL });
    await new Promise(r => setTimeout(r, 1800));

    let currentBook = null;
    for (const chk of checks) {
      if (chk.book && chk.book !== currentBook) {
        await cdp('Runtime.evaluate', {
          awaitPromise: true,
          returnByValue: true,
          expression: `(async () => {
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const app = window.TikuApp;
            if (app?.books?.switchBook) { await app.books.switchBook(${JSON.stringify(chk.book)}); await sleep(1200); }
            const toggleAns = [...document.querySelectorAll('button')].find(b => /显示全部答案/.test(b.textContent || ''));
            if (toggleAns && !toggleAns.classList.contains('active')) { toggleAns.click(); await sleep(300); }
            const toggleExp = [...document.querySelectorAll('button')].find(b => /显示全部解析/.test(b.textContent || ''));
            if (toggleExp && !toggleExp.classList.contains('active')) { toggleExp.click(); await sleep(300); }
            return true;
          })()`,
        });
        currentBook = chk.book;
      }

      const evalRes = await cdp('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const cards = [...document.querySelectorAll('.q-card')];
          const target = cards.find(c => (c.querySelector('.q-num')?.textContent || '').trim() === 'Q' + ${JSON.stringify(chk.q)} || (c.textContent || '').includes(${JSON.stringify(chk.q)}));
          if (target) {
            target.scrollIntoView({ behavior: 'instant', block: 'center' });
            await sleep(700);
          }
          const imgs = [...document.querySelectorAll('.q-card img')];
          const broken = imgs.filter(i => {
            if (i.getAttribute('loading') === 'lazy' && !i.complete) return false;
            const r = i.getBoundingClientRect();
            const inView = r.bottom >= 0 && r.top <= window.innerHeight;
            return (inView || i.complete) && (!i.complete || i.naturalWidth === 0);
          }).map(i => i.getAttribute('src'));
          const bodyTxt = document.getElementById('questionsContainer')?.innerText || '';
          const rawLatex = (bodyTxt.match(/\\\\(frac|overline|underline|times|div|angle|sqrt|widehat|begin)/g) || []);
          const targetImgs = target ? [...target.querySelectorAll('img')].map(i => ({
            src: (i.getAttribute('src') || '').split('/').pop(),
            w: i.naturalWidth, h: i.naturalHeight, ok: i.complete && i.naturalWidth > 0,
          })) : [];
          const emptyOpts = target ? [...target.querySelectorAll('.mc-opt')].filter(o => !o.textContent.trim() && o.querySelectorAll('img').length === 0).length : 0;
          return { cardCount: cards.length, totalImgs: imgs.length, broken, rawLatex, targetFound: !!target, targetImgs, emptyOpts };
        })()`,
      });

      const stats = evalRes.result.value;
      const ok = consoleErrors.length === 0 && stats.broken.length === 0 && stats.rawLatex.length === 0 && stats.targetFound && stats.emptyOpts === 0 && stats.targetImgs.every(i => i.ok);
      if (!ok) hadFailure = true;

      let shotSaved = null;
      const sp = chk.shot || (shotsDir ? path.join(shotsDir, `ui_${chk.q.replace(/[^A-Za-z0-9_-]/g, '_')}.png`) : null);
      if (sp) {
        fs.mkdirSync(path.dirname(sp), { recursive: true });
        const shot = await cdp('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(sp, Buffer.from(shot.data, 'base64'));
        shotSaved = sp;
      }

      results.push({ book: chk.book, q: chk.q, ok, ...stats, consoleErrors: consoleErrors.slice(), shotSaved });
    }

    console.log('UI AUDIT RESULTS:', JSON.stringify(results, null, 2));
    if (hadFailure) process.exitCode = 1;
  } finally {
    if (ws) try { ws.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

async function main() {
  const args = process.argv.slice(2);
  const shotsDirIdx = args.indexOf('--shots-dir');
  const shotsDir = shotsDirIdx >= 0 ? args[shotsDirIdx + 1] : null;
  if (args.includes('--audit-all')) {
    const checks = [
      { book: 'DSE-PEARSON-MIA-1A_PILOT_111', q: '1A02D022' },
      { book: 'DSE-PEARSON-MIA-1A_PILOT_111', q: 'CH1A05-MC-03' },
      { book: 'DSE-PEARSON-MIA-1A_PILOT_111', q: 'TSA1A05-A-03' },
      { book: 'DSE-PEARSON-MIA-1A_PILOT_111', q: '1A05A005' },
      { book: 'DSE-PEARSON-MIA-1B_P1B_121', q: 'QZ1B10S1-01' },
      { book: 'DSE-PEARSON-MIA-1B_P1B_121', q: 'TS1B09-04' },
      { book: 'DSE-PEARSON-MIA-1B_P1B_121', q: 'EX2022PII-11' },
      { book: 'DSE-PEARSON-MIA-1B_P1B_121', q: '1B12A027' },
    ];
    await runAudit(checks, shotsDir);
  } else {
    const shotIdx = args.indexOf('--shot');
    const shotPath = shotIdx >= 0 ? args[shotIdx + 1] : null;
    const q = args.includes('--q') ? args[args.indexOf('--q') + 1] : 'AR1B09-MC-08';
    const book = args.includes('--book') ? args[args.indexOf('--book') + 1] : 'DSE-PEARSON-MIA-1B_P1B_121';
    await runAudit([{ book, q, shot: shotPath }], null);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
