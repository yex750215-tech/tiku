'use strict';
/**
 * 威学题库 — 智能表格分类与高保真渲染库 (4类表格精准分流)
 *
 * 自动判别 Word <w:tbl> 属于以下哪一类：
 *   1. mc_options       — 2×2 / 1×4 选择题选项网格表 -> 按单元格精准提取 A/B/C/D（图文公式零串位）
 *   2. marking_scheme   — 评分标准表 (Suggested solutions | Marks | Remarks) -> 只取解答列，彻底剥离 1M/1A/2A
 *   3. paired_questions — 左右双栏并排题表 (如 1. ... | 2. ...) -> 拆为独立题流，防止并题
 *   4. data_table       — 真数学数据表（频数表、坐标值表、配对表等）-> 使用前端同款 math-render.js + 无头 Chrome 2x 渲染为高清 PNG
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const {
  extractBalancedElements,
  parseParagraphTokens,
  splitTokensOnOptionMarkers,
  xmlDecode,
  decodePuaChars,
} = require('./ooxml.js');

const ROOT = path.resolve(__dirname, '../..');
const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

let _mathRenderer = null;
function getOfflineMathRenderer() {
  if (_mathRenderer) return _mathRenderer;
  const ctx = { window: {} };
  ctx.window = ctx;
  ctx.TikuApp = {
    utils: {
      escapeHtml: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/static/js/math-symbols.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/static/js/math-render.js'), 'utf8'), ctx);
  _mathRenderer = ctx.TikuApp.math;
  return _mathRenderer;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function tokensPlain(tokens) {
  return (tokens || []).map(t => {
    if (t.type === 'text') return t.text;
    if (t.type === 'latex') return `$${t.latex}$`;
    if (t.type === 'tab') return ' ';
    if (t.type === 'break') return '\n';
    return '';
  }).join('').replace(/\s+/g, ' ').trim();
}

/** Parse a <w:tbl> into structured rows and cells (preserving gridSpan, vMerge, borders, paragraphs) */
function parseWordTable(tblXml, ctx) {
  const rows = [];
  const trs = extractBalancedElements(tblXml, 'w:tr');
  for (const tr of trs) {
    const cells = [];
    const tcs = extractBalancedElements(tr.xml, 'w:tc');
    for (const tc of tcs) {
      const tcPr = extractBalancedElements(tc.xml, 'w:tcPr')[0]?.xml || '';
      const colspan = parseInt(tcPr.match(/<w:gridSpan\b[^>]*w:val="(\d+)"/)?.[1] || '1', 10);
      const vMergeTag = tcPr.match(/<w:vMerge\b[^>]*>/);
      const vMerge = vMergeTag ? (vMergeTag[0].includes('restart') ? 'restart' : 'continue') : null;
      const shdFill = tcPr.match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/)?.[1] || null;
      const hasNilBorders = /<w:tcBorders>[\s\S]*?<w:top[^>]*w:val="nil"/.test(tcPr);

      const ps = extractBalancedElements(tc.xml, 'w:p');
      const paras = ps.map(p => parseParagraphTokens(p.xml, ctx)).filter(toks => toks.length > 0);
      const flatTokens = [];
      for (let i = 0; i < paras.length; i++) {
        if (i > 0) flatTokens.push({ type: 'break' });
        flatTokens.push(...paras[i]);
      }
      cells.push({
        colspan,
        vMerge,
        shdFill: shdFill && shdFill.toUpperCase() !== 'FFFFFF' && shdFill.toUpperCase() !== 'AUTO' ? shdFill : null,
        hasNilBorders,
        paras,
        tokens: flatTokens,
        plain: tokensPlain(flatTokens),
      });
    }
    rows.push(cells);
  }
  const hasVisibleTableBorders = !/<w:tblBorders>[\s\S]*?<w:insideH[^>]*w:val="(?:none|nil)"[\s\S]*?<w:insideV[^>]*w:val="(?:none|nil)"/.test(tblXml);
  return { rows, hasVisibleTableBorders };
}

function isMarkTokenText(t) {
  const s = (t || '').trim();
  if (!s) return true;
  return /^(\d+[AM](\s*\+\s*\d+[AM])*|Marks?|Remarks?|Accept\b.*|or\s+equiv\.?|follow\s+through|f\.t\.|p\.p\.|r\.t\.|\(\d+\s*marks?\)|Total:?.*)$/i.test(s);
}

/**
 * Classify a parsed Word table into: 'mc_options' | 'marking_scheme' | 'paired_questions' | 'data_table'
 */
function classifyWordTable(parsedTbl) {
  const { rows } = parsedTbl;
  if (!rows.length) return { kind: 'empty' };
  const allCellsCheck = rows.flat();
  const hasAnyContent = allCellsCheck.some(c => c.plain.length > 0 || c.tokens.some(t => t.type === 'image' || t.type === 'latex'));
  if (!hasAnyContent) return { kind: 'empty' };

  // 1. Check Marking Scheme table (header has "Marks" / "Suggested solutions" / "Remarks", OR last column is pure 1M/1A)
  const row0Txt = rows[0].map(c => c.plain).join(' | ');
  if (/Suggested\s+solutions/i.test(row0Txt) || (/\bMarks\b/i.test(row0Txt) && /\bRemarks\b/i.test(row0Txt))) {
    const solCols = [];
    rows[0].forEach((c, idx) => {
      if (!/^(Marks?|Remarks?)$/i.test(c.plain.trim())) solCols.push(idx);
    });
    return { kind: 'marking_scheme', solCols: solCols.length ? solCols : [0], skipHeader: true };
  }
  if (rows.length >= 2 && rows[0].length >= 2 && rows[0].length <= 4) {
    const lastColIdx = rows[0].length - 1;
    const nonEmptyLast = rows.map(r => r[lastColIdx]?.plain || '').filter(Boolean);
    if (nonEmptyLast.length >= 2 && nonEmptyLast.every(t => /^\d+[AM](\s*\+\s*\d+[AM])*$/i.test(t))) {
      return { kind: 'marking_scheme', solCols: [0], skipHeader: false };
    }
  }

  // 2. Check MC Option Grid Table (1-4 rows, cells start with A./B./C./D. or ○ A./B./C./D.)
  const allCells = rows.flat();
  const optMap = new Map();
  let nonEmptyCellCount = 0;
  for (const c of allCells) {
    if (!c.plain && !c.tokens.some(t => t.type === 'image' || t.type === 'latex')) continue;
    nonEmptyCellCount++;
    const sp = splitTokensOnOptionMarkers(c.tokens);
    if (sp && sp.options.length > 0 && tokensPlain(sp.prefixTokens) === '') {
      for (const o of sp.options) {
        if (!optMap.has(o.letter)) optMap.set(o.letter, o.tokens);
      }
    }
  }
  if (optMap.has('A') && optMap.has('B') && optMap.has('C') && optMap.has('D') && nonEmptyCellCount <= 8) {
    return {
      kind: 'mc_options',
      options: ['A', 'B', 'C', 'D'].map(letter => ({ letter, tokens: optMap.get(letter) || [] })),
    };
  }

  // 3. Check Paired 2-Column Side-by-Side Question Layout Table (e.g. "4. ..." | "5. ...")
  if (rows.length >= 1 && rows.every(r => r.length === 2 || r.length === 3)) {
    let numberedCells = 0;
    const colItems = [];
    for (const r of rows) {
      for (const c of r) {
        if (/^\d{1,2}\.(?!\d)\s*/.test(c.plain)) numberedCells++;
        if (c.plain || c.tokens.some(t => t.type === 'image' || t.type === 'latex')) {
          colItems.push(c);
        }
      }
    }
    if (numberedCells >= 2 && !parsedTbl.hasVisibleTableBorders) {
      return { kind: 'paired_questions', cells: colItems };
    }
  }

  // 3b. Check Borderless 2-Column Side-by-Side Text + Figure Layout Table -> authentic figure-right!
  if (!parsedTbl.hasVisibleTableBorders && rows.length >= 1 && rows.every(r => r.length === 2)) {
    const c0HasText = rows.some(r => r[0].plain.length >= 12);
    const c1HasImgOnly = rows.every(r => r[1].tokens.some(t => t.type === 'image') && r[1].plain.replace(/\s+/g, '').length <= 16);
    if (c0HasText && c1HasImgOnly) {
      return { kind: 'text_figure_right', rows };
    }
  }

  // 4. Default: Data / Math Content Table -> render as crisp 2x PNG!
  return { kind: 'data_table' };
}

/** Build standalone self-contained HTML for rendering a data table cleanly via Chrome CDP */
function buildDataTableHtml(parsedTbl, absRootDir) {
  const math = getOfflineMathRenderer();
  const mathCss = fs.readFileSync(path.join(ROOT, 'web/static/css/math.css'), 'utf8');

  // Compute rowspans for vMerge cells
  const grid = parsedTbl.rows.map(r => r.map(c => ({ ...c, rowspan: 1, hidden: false })));
  for (let r = 0; r < grid.length; r++) {
    let colPos = 0;
    for (let c = 0; c < grid[r].length; c++) {
      const cell = grid[r][c];
      cell._col = colPos;
      if (cell.vMerge === 'continue' && r > 0) {
        // Find matching cell above with same _col
        for (let pr = r - 1; pr >= 0; pr--) {
          const up = grid[pr].find(x => x._col === colPos && !x.hidden);
          if (up) { up.rowspan++; cell.hidden = true; break; }
        }
      }
      colPos += cell.colspan;
    }
  }

  const renderCellHtml = (cell) => {
    return cell.paras.map(para => {
      const parts = para.map(tok => {
        if (tok.type === 'text') {
          let h = escapeHtml(decodePuaChars(tok.text));
          const m = tok.marks || [];
          if (m.includes('underline')) h = `<u>${h}</u>`;
          if (m.includes('em')) h = `<em>${h}</em>`;
          if (m.includes('strong')) h = `<strong>${h}</strong>`;
          return h;
        }
        if (tok.type === 'latex') return math.renderLatexExpr(tok.latex);
        if (tok.type === 'tab') return '&emsp;';
        if (tok.type === 'break') return '<br/>';
        if (tok.type === 'image' && tok.src) {
          const abs = path.isAbsolute(tok.src) ? tok.src : path.join(absRootDir, tok.src);
          if (fs.existsSync(abs)) {
            const ext = path.extname(abs).toLowerCase();
            const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : 'image/png';
            const b64 = fs.readFileSync(abs).toString('base64');
            return `<img src="data:${mime};base64,${b64}" style="max-height:110px;vertical-align:middle;margin:2px;"/>`;
          }
        }
        return '';
      }).join('');
      return `<div class="cell-p">${parts || '&nbsp;'}</div>`;
    }).join('') || '&nbsp;';
  };

  const rowsHtml = grid.map((r, ri) => {
    const tds = r.filter(c => !c.hidden).map(c => {
      const attrs = [];
      if (c.colspan > 1) attrs.push(`colspan="${c.colspan}"`);
      if (c.rowspan > 1) attrs.push(`rowspan="${c.rowspan}"`);
      const bg = c.shdFill ? `background:#${c.shdFill};` : (ri === 0 ? 'background:#f8fafc;font-weight:600;' : '');
      const style = bg ? ` style="${bg}"` : '';
      return `<td ${attrs.join(' ')}${style}>${renderCellHtml(c)}</td>`;
    }).join('');
    return `<tr>${tds}</tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
${mathCss}
* { box-sizing: border-box; }
body { margin: 0; padding: 12px; background: #fff; font-family: "Times New Roman", "Cambria Math", Georgia, serif; font-size: 16px; color: #111827; display: inline-block; }
#wrap { display: inline-block; padding: 2px; background: #fff; }
table { border-collapse: collapse; border: 1.5px solid #334155; }
td { border: 1px solid #64748b; padding: 6px 12px; text-align: center; vertical-align: middle; line-height: 1.45; min-width: 44px; }
.cell-p { margin: 2px 0; }
</style></head>
<body><div id="wrap"><table><tbody>${rowsHtml}</tbody></table></div></body></html>`;
}

/** Render a batch of { html, pngPath } table jobs using a single headless Chrome CDP session */
async function renderTablesBatch(tableJobs) {
  if (!tableJobs.length) return 0;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-tbl-cdp-'));
  const port = 19200 + Math.floor(Math.random() * 500);
  const chrome = spawn(CHROME_PATH, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let ws;
  let rendered = 0;
  try {
    let target;
    for (let i = 0; i < 50; i++) {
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
    if (!target) throw new Error('Chrome CDP not ready for table rendering');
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
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 2, mobile: false });
    for (const job of tableJobs) {
      fs.mkdirSync(path.dirname(job.pngPath), { recursive: true });
      const tmpHtml = path.join(userDataDir, 'tbl.html');
      fs.writeFileSync(tmpHtml, job.html, 'utf8');
      await cdp('Page.navigate', { url: 'file:///' + tmpHtml.replace(/\\/g, '/') });
      await new Promise(r => setTimeout(r, 40));
      const rectRes = await cdp('Runtime.evaluate', {
        expression: `(() => {
          const r = document.getElementById('wrap').getBoundingClientRect();
          return { x: Math.max(0, Math.floor(r.left)), y: Math.max(0, Math.floor(r.top)), width: Math.min(1260, Math.max(24, Math.ceil(r.width) + 2)), height: Math.min(1380, Math.max(24, Math.ceil(r.height) + 2)) };
        })()`,
        returnByValue: true,
      });
      const clip = rectRes.result.value;
      const shot = await cdp('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
      fs.writeFileSync(job.pngPath, Buffer.from(shot.data, 'base64'));
      rendered++;
    }
    return rendered;
  } finally {
    if (ws) try { ws.close(); } catch {}
    try { chrome.kill(); } catch {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = {
  parseWordTable,
  classifyWordTable,
  buildDataTableHtml,
  renderTablesBatch,
  isMarkTokenText,
};
