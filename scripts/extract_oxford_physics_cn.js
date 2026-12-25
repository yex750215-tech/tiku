'use strict';
/**
 * 威学题库 — 牛津《物理与生活》【教师资源 中文版】全书抽取引擎 (100% 离线)
 *
 * 将源目录全部 10 册 (1, 2, 3A, 3B, 4, 5, E1–E4) 作为【一本书】入库本地题库：
 *   - 試題庫 (Question Bank, 169 files, 3,847 题: MC / SQ / LQ / RQ)
 *   - 基礎練習 (Foundation Exercise, 60 份题卷 + 60 份答案)
 *   - 進階練習 (Advanced Exercise, 60 份题卷 + 60 份答案)
 *   - 文字作答訓練 (Writing Practice, 44 份自含答案)
 *
 * 严格遵循 文档/题库平台MCP规范/：
 *   - 学科 subject_id = 32 (DSE / 物理)
 *   - 题型 single_choice (type_id=7) / short_answer (type_id=9)
 *   - 难度标签 (group 18): easy=431, avg=432, dif=433
 *   - 物理题型标签 (group 9): mc=490, sq=491, lq=492, rq=493
 *   - business_title_map: [] (按业务要求留空)
 *   - 单小问 short_answer 题干放入 data.content，解答放入 item_list[0].answer
 *   - 所有 .wmf/.emf -> 高清白底 PNG；.wdp -> WPF PNG；所有图片 MD5 去重
 *   - 每节题目从 1 开始写 seq / seq_label ("第1题", ...)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const {
  openDocx,
  iterTopLevelBlocks,
  parseParagraphTokens,
  extractBalancedElements,
  stripBalancedTag,
  xmlDecode,
  md5Prefix,
} = require('./lib/ooxml.js');
const { parseWordTable } = require('./lib/table_handler.js');
const { batchWmfToPng, renderVectorGraphicsFromDocx } = require('./lib/vector_renderer.js');
const { syncAllBooksInTaxonomy } = require('./lib/taxonomy_sync.js');

const ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(ROOT, '题目/DSE/物理/牛津 物理与生活【教师资源 中文版】');
const BOOK_DIR_REL = 'MCP题库数据/DSE物理/牛津物理与生活_中文版（Physics_at_Work_Chinese）';
const OUT_DIR = path.join(ROOT, BOOK_DIR_REL);
const IMG_DIR = path.join(OUT_DIR, 'images');
const OUT_JSON = path.join(OUT_DIR, 'questions.json');

const BOOK_NAME = '牛津 物理与生活【教师资源 中文版】';
const BOOK_CODE = 'DSE-OXFORD-PAW-CN';
const TAX_SUBJECT_ID = 3;   // Local taxonomy.json DSE物理
const MCP_SUBJECT_ID = 32;  // Authoritative MCP DSE/物理
const TAX_BOOK_ID = 31;
const TAX_EDITION_ID = 311;

const BOOK_ORDER = ['1', '2', '3A', '3B', '4', '5', 'E1', 'E2', 'E3', 'E4'];
const BOOK_LABELS = {
  '1': '第1冊 熱和氣體',
  '2': '第2冊 力學',
  '3A': '第3A冊 光學',
  '3B': '第3B冊 波動',
  '4': '第4冊 電和磁',
  '5': '第5冊 放射現象和核能',
  'E1': '選修1 天文學和航天科學',
  'E2': '選修2 原子世界',
  'E3': '選修3 能量和能源的使用',
  'E4': '選修4 醫學物理學',
};

const QB_TYPE_LABELS = {
  MC: '試題庫 · 多項選擇題',
  SQ: '試題庫 · 短題目',
  LQ: '試題庫 · 長題目',
  RQ: '試題庫 · 閱讀理解題',
};

const DIFF_TAG_MAP = { easy: 431, avg: 432, dif: 433 };
const PHY_TYPE_TAG_MAP = { mc: 490, sq: 491, lq: 492, rq: 493 };

const CHAPTER_TITLES = {
  '1': { '01': '第1課 温度與温度計', '02': '第2課 內能、熱與熱傳遞', '03': '第3課 温度變化與熱容量', '04': '第4課 物態的改變', '05': '第5課 氣體' },
  '2': { '01': '第1課 運動', '02': '第2課 直線運動', '03': '第3課 力與運動 (I)', '04': '第4課 力與運動 (II)', '05': '第5課 力矩', '06': '第6課 功、能量和功率', '07': '第7課 動量', '08': '第8課 拋體運動', '09': '第9課 勻速圓周運動', '10': '第10課 引力' },
  '3A': { '01': '第1課 光的反射', '02': '第2課 光的折射', '03': '第3課 透鏡' },
  '3B': { '04': '第4課 波的本質', '05': '第5課 波的現象和駐波', '06': '第6課 光的波動本質與電磁波', '07': '第7課 聲音' },
  '4': { '01': '第1課 靜電學', '02': '第2課 電流、電壓與電阻', '03': '第3課 實際電路', '04': '第4課 家居電學', '05': '第5課 磁場', '06': '第6課 磁場產生的力', '07': '第7課 電磁感應', '08': '第8課 變壓器及輸電' },
  '5': { '01': '第1課 輻射與放射現象', '02': '第2課 原子結構與放射衰變', '03': '第3課 核能' },
  'E1': { '01': '第1課 天文學簡論', '02': '第2課 天體在重力下的運動', '03': '第3課 恆星和宇宙' },
  'E2': { '01': '第1課 光的粒子本質', '02': '第2課 邁向現代原子模型', '03': '第3課 窺探納米世界' },
  'E3': { '01': '第1課 家居用電', '02': '第2課 照明', '03': '第3課 建築和運輸業的能源效益', '04': '第4課 能源與能源消耗' },
  'E4': { '01': '第1課 人類視覺和光纖內窺鏡學', '02': '第2課 人類聽覺和超聲波掃描', '03': '第3課 致電離輻射醫學影像學' },
};

// --- Key generator ---
let _keySeq = 0;
function mkKey(prefix = 'k') { return `${prefix}_${++_keySeq}`; }

// --- Global image & conversion queue (deduplicated by MD5) ---
const savedAssets = new Map();     // hashKey -> webSrc
const wmfJobs = new Map();         // outPngPath -> { srcPath, pngPath, widthPt }
const wdpJobs = new Map();         // outPngPath -> { srcPath, pngPath }
const tmpMediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-phy-media-'));

let _vecCount = 0;
const vectorTasksByDoc = new Map(); // docxPath -> [{ gXml, outPng }]

function saveAsset(buf, ext, widthPt = 160, docxPath = '') {
  if (!buf || buf.length < 16) return null;
  const e = ext.toLowerCase();
  const hash = md5Prefix(buf, 14);
  if (e === '.png' || e === '.jpg' || e === '.jpeg' || e === '.gif' || e === '.webp') {
    const outExt = e === '.jpeg' ? '.jpg' : e;
    const fname = `phy_${hash}${outExt}`;
    const outPath = path.join(IMG_DIR, fname);
    const webSrc = `${BOOK_DIR_REL}/images/${fname}`;
    if (!savedAssets.has(fname)) {
      fs.writeFileSync(outPath, buf);
      savedAssets.set(fname, webSrc);
    }
    return webSrc;
  }
  if (e === '.wmf' || e === '.emf') {
    const fname = `phy_${hash}.png`;
    const outPath = path.join(IMG_DIR, fname);
    const webSrc = `${BOOK_DIR_REL}/images/${fname}`;
    if (!savedAssets.has(fname)) {
      if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 16) {
        const tmpSrc = path.join(tmpMediaDir, `raw_${hash}${e}`);
        fs.writeFileSync(tmpSrc, buf);
        wmfJobs.set(outPath, { srcPath: tmpSrc, pngPath: outPath, wmfPath: tmpSrc, widthPt: Math.max(24, Math.min(600, widthPt || 120)) });
      }
      savedAssets.set(fname, webSrc);
    }
    return webSrc;
  }
  if (e === '.wdp') {
    const fname = `phy_${hash}.png`;
    const outPath = path.join(IMG_DIR, fname);
    const webSrc = `${BOOK_DIR_REL}/images/${fname}`;
    if (!savedAssets.has(fname)) {
      if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 16) {
        const tmpSrc = path.join(tmpMediaDir, `raw_${hash}.wdp`);
        fs.writeFileSync(tmpSrc, buf);
        wdpJobs.set(outPath, { srcPath: tmpSrc, pngPath: outPath });
      }
      savedAssets.set(fname, webSrc);
    }
    return webSrc;
  }
  return null;
}

function makeDocCtx(doc, sourceTag) {
  const readMedia = (target) => {
    const norm = target.replace(/\\/g, '/').replace(/^\/+/, '');
    const key = norm.startsWith('word/') ? norm : `word/${norm}`;
    return doc.read(key);
  };
  return {
    docx: doc,
    sourceTag,
    onRasterImage(target, widthPt) {
      const buf = readMedia(target);
      if (!buf) return null;
      return saveAsset(buf, path.extname(target), widthPt, doc.filePath);
    },
    onWmfFallback(target, widthPt) {
      const buf = readMedia(target);
      if (!buf) return null;
      return saveAsset(buf, path.extname(target), widthPt, doc.filePath);
    },
    onVectorDiagram(gXml) {
      const hash = md5Prefix(Buffer.from(gXml, 'utf8'), 12);
      const fname = `phy_vec_${hash}.png`;
      const outPath = path.join(IMG_DIR, fname);
      const webSrc = `${BOOK_DIR_REL}/images/${fname}`;
      if (!savedAssets.has(fname)) {
        if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 16) {
          if (!vectorTasksByDoc.has(doc.filePath)) vectorTasksByDoc.set(doc.filePath, []);
          vectorTasksByDoc.get(doc.filePath).push({ gXml, outPng: outPath });
          _vecCount++;
        }
        savedAssets.set(fname, webSrc);
      }
      return { webSrc, outPath };
    },
  };
}

// Convert .wmf/.emf -> .png with clean transparent/white background and crisp sizing
function runBatchWmfConvert() {
  const jobs = [...wmfJobs.values()].filter(j => !fs.existsSync(j.pngPath));
  if (jobs.length === 0) return { ok: 0, fail: 0 };
  console.log(`Converting ${jobs.length} unique WMF/EMF assets to PNG...`);
  let totalOk = 0, totalFail = 0;
  const CHUNK = 400;
  for (let i = 0; i < jobs.length; i += CHUNK) {
    const slice = jobs.slice(i, i + CHUNK).map(j => ({
      srcPath: j.srcPath,
      wmfPath: j.srcPath,
      pngPath: j.pngPath,
      widthPt: j.widthPt,
    }));
    const manifestPath = path.join(tmpMediaDir, `wmf_manifest_${i}.json`);
    fs.writeFileSync(manifestPath, JSON.stringify(slice), 'utf8');
    const ps = `\uFEFF$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
$jobs = Get-Content -LiteralPath $env:TIKU_WMF_MANIFEST -Raw -Encoding UTF8 | ConvertFrom-Json
$ok = 0; $fail = 0
foreach ($j in $jobs) {
  try {
    $img = [System.Drawing.Image]::FromFile($j.srcPath)
    $nw = [double]$img.Width; $nh = [double]$img.Height
    if ($nw -le 0 -or $nh -le 0) { $img.Dispose(); $fail++; continue }
    $scale = 2.0
    $ptW = [double]$j.widthPt
    if ($ptW -gt 8 -and $ptW -lt 700) {
      $targetW = [int][Math]::Round($ptW * 2.2)
    } else {
      $targetW = [int][Math]::Round([Math]::Min(1200, [Math]::Max(40, $nw * $scale)))
    }
    if ($targetW -lt 24) { $targetW = 24 }
    if ($targetW -gt 1400) { $targetW = 1400 }
    $targetH = [int][Math]::Round($targetW * ($nh / $nw))
    if ($targetH -lt 16) { $targetH = 16 }
    if ($targetH -gt 1400) { $targetH = 1400; $targetW = [int][Math]::Round($targetH * ($nw / $nh)) }
    if ($targetW -lt 16) { $targetW = 16 }
    $bmp = New-Object System.Drawing.Bitmap($targetW, $targetH)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::White)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.DrawImage($img, 0, 0, $targetW, $targetH)
    $bmp.Save($j.pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
    $ok++
  } catch { $fail++ }
}
Write-Output "$ok,$fail"
`;
    const psPath = path.join(tmpMediaDir, `wmf_chunk_${i}.ps1`);
    fs.writeFileSync(psPath, ps, 'utf8');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: 300000,
      env: { ...process.env, TIKU_WMF_MANIFEST: manifestPath },
    }).trim();
    const [ok, fail] = out.split(',').map(n => parseInt(n, 10) || 0);
    totalOk += ok; totalFail += fail;
    if ((i + CHUNK) < jobs.length) {
      console.log(`  WMF/EMF progress: ${Math.min(i + CHUNK, jobs.length)}/${jobs.length} (ok=${totalOk}, fail=${totalFail})`);
    }
  }
  console.log(`WMF/EMF done: ok=${totalOk}, fail=${totalFail}`);
  return { ok: totalOk, fail: totalFail };
}

function runBatchWdpConvert() {
  const jobs = [...wdpJobs.values()].filter(j => !fs.existsSync(j.pngPath));
  if (jobs.length === 0) return { ok: 0, fail: 0 };
  console.log(`Converting ${jobs.length} WDP assets to PNG via WPF BitmapDecoder...`);
  const manifestPath = path.join(tmpMediaDir, 'wdp_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(jobs), 'utf8');
  const ps = `\uFEFF$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
$jobs = Get-Content -LiteralPath $env:TIKU_WDP_MANIFEST -Raw -Encoding UTF8 | ConvertFrom-Json
$ok = 0; $fail = 0
foreach ($j in $jobs) {
  try {
    $uri = New-Object System.Uri($j.srcPath)
    $dec = [System.Windows.Media.Imaging.BitmapDecoder]::Create($uri, [System.Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat, [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
    $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
    $enc.Frames.Add($dec.Frames[0])
    $fs = [System.IO.File]::Open($j.pngPath, [System.IO.FileMode]::Create)
    $enc.Save($fs)
    $fs.Close()
    $ok++
  } catch { $fail++ }
}
Write-Output "$ok,$fail"
`;
  const psPath = path.join(tmpMediaDir, 'wdp_batch.ps1');
  fs.writeFileSync(psPath, ps, 'utf8');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, TIKU_WDP_MANIFEST: manifestPath },
  }).trim();
  const [ok, fail] = out.split(',').map(n => parseInt(n, 10) || 0);
  console.log(`WDP done: ok=${ok}, fail=${fail}`);
  return { ok, fail };
}

// --- Convert tokens array -> PortableText blocks (splits block images cleanly!) ---
function tokensToBlocks(tokens, opts = {}) {
  const blocks = [];
  let children = [];

  const flushText = () => {
    // Trim leading/trailing pure whitespace spans
    while (children.length && children[0]._type === 'span' && !children[0].text.trim()) children.shift();
    while (children.length && children[children.length - 1]._type === 'span' && !children[children.length - 1].text.trim()) children.pop();
    if (!children.length) return;
    if (children[0]._type === 'span') children[0].text = children[0].text.replace(/^\s+/, '');
    if (children[children.length - 1]._type === 'span') children[children.length - 1].text = children[children.length - 1].text.replace(/\s+$/, '');
    const hasMeaningful = children.some(c => c._type !== 'span' || c.text.length > 0);
    if (hasMeaningful) {
      blocks.push({ _type: 'block', _key: mkKey('b'), style: 'normal', markDefs: [], children });
    }
    children = [];
  };

  for (const tk of tokens) {
    if (!tk) continue;
    if (tk.type === 'text') {
      const txt = String(tk.text || '').replace(/\u00a0/g, ' ');
      if (!txt) continue;
      // Avoid merging adjacent identical spans with same marks
      const marks = Array.isArray(tk.marks) ? tk.marks : [];
      const prev = children[children.length - 1];
      if (prev && prev._type === 'span' && JSON.stringify(prev.marks) === JSON.stringify(marks)) {
        prev.text += txt;
      } else {
        children.push({ _type: 'span', _key: mkKey('s'), text: txt, marks });
      }
    } else if (tk.type === 'tab') {
      const prev = children[children.length - 1];
      if (prev && prev._type === 'span' && prev.marks.length === 0) {
        if (!prev.text.endsWith('  ')) prev.text += '  ';
      } else {
        children.push({ _type: 'span', _key: mkKey('s'), text: ' ', marks: [] });
      }
    } else if (tk.type === 'break') {
      flushText();
    } else if (tk.type === 'latex') {
      const lx = String(tk.latex || '').trim();
      if (!lx) continue;
      children.push({
        _type: 'latexFormula',
        _key: mkKey('f'),
        latex: lx,
        displayMode: tk.displayMode === 'block' ? 'block' : 'inline',
        subject: 'physics',
      });
    } else if (tk.type === 'image') {
      if (!tk.src) continue;
      // Standalone block image for readability
      flushText();
      blocks.push({
        _type: 'image',
        _key: mkKey('img'),
        src: tk.src,
        alt: tk.alt || '物理配图',
      });
    }
  }
  flushText();
  return blocks;
}

function tokensPlain(tokens) {
  return (tokens || []).map(tk => {
    if (tk.type === 'text') return tk.text || '';
    if (tk.type === 'tab') return ' ';
    if (tk.type === 'break') return '\n';
    if (tk.type === 'latex') return `$${tk.latex || ''}$`;
    return '';
  }).join('').replace(/[ \t]+/g, ' ').trim();
}

function blocksPlain(blocks) {
  return (blocks || []).map(b => {
    if (b._type === 'block') {
      return (b.children || []).map(c => {
        if (c._type === 'span') return c.text || '';
        if (c._type === 'latexFormula') return `$${c.latex || ''}$`;
        return '';
      }).join('');
    }
    if (b._type === 'table') {
      return (b.rows || []).map(r => (r.cells || []).map(c => c.text || '').join(' | ')).join('\n');
    }
    return '';
  }).filter(Boolean).join('\n').trim();
}

// Parse a Word table into clean entries:
// Either answer/marking-scheme table rows (題解 | 分數), MC option table, or regular data table PortableText block
function tableToBlocks(tblXml, doc, ctx, opts = {}) {
  const rowsXml = extractBalancedElements(tblXml, 'w:tr');
  const grid = [];
  for (const r of rowsXml) {
    const cellsXml = extractBalancedElements(r.xml, 'w:tc');
    const rowCells = [];
    for (const c of cellsXml) {
      const pElems = extractBalancedElements(c.xml, 'w:p');
      const cellTokens = [];
      for (let pi = 0; pi < pElems.length; pi++) {
        if (pi > 0) cellTokens.push({ type: 'break' });
        cellTokens.push(...parseParagraphTokens(pElems[pi].xml, ctx));
      }
      const plain = tokensPlain(cellTokens);
      rowCells.push({ tokens: cellTokens, plain });
    }
    grid.push(rowCells);
  }
  if (!grid.length) return [];

  // Detect 2-column Oxford marking scheme table: header "題解" / "分數" or right column full of marks like "1A", "1M"
  const isHeaderMark = grid[0].length >= 2 &&
    /題\s*解|答\s*案|Solutions?/i.test(grid[0][0].plain) &&
    /分\s*數|Marks?/i.test(grid[0][grid[0].length - 1].plain);
  const markColHits = grid.filter(r => r.length >= 2 && /^(\d+[AM]|OR|\s*)+$/i.test(r[r.length - 1].plain.trim())).length;
  const isMarkTable = isHeaderMark || (opts.inAns && grid.every(r => r.length === 2 || r.length === 3) && markColHits >= Math.max(1, Math.floor(grid.length * 0.35)));

  if (isMarkTable) {
    const out = [];
    for (let ri = 0; ri < grid.length; ri++) {
      const row = grid[ri];
      if (ri === 0 && isHeaderMark) continue; // skip header row
      const merged = [];
      const last = row[row.length - 1]?.plain?.trim() || '';
      const hasMark = /^\d+[AM](?:[、,\s\/]+\d+[AM])*$/i.test(last);
      const endIdx = hasMark ? row.length - 1 : row.length;
      for (let ci = 0; ci < endIdx; ci++) {
        if (ci > 0 && row[ci].tokens.length) merged.push({ type: 'tab' });
        merged.push(...row[ci].tokens);
      }
      if (hasMark && last) {
        const cleanMark = last.replace(/[\r\n]+/g, ', ').replace(/\s+/g, ' ').trim();
        merged.push({ type: 'text', text: `  [${cleanMark}]`, marks: ['em'] });
      }
      out.push(...tokensToBlocks(merged));
    }
    return out;
  }

  // Detect layout-only table (e.g., MC options grid, or image + caption, or 1-column wrapper)
  if (opts.flatten) {
    const out = [];
    for (const row of grid) {
      for (const cell of row) {
        out.push(...tokensToBlocks(cell.tokens));
      }
    }
    return out;
  }

  // Check if table contains images inside cells — if so, render rows cleanly with PortableText blocks so images NEVER vanish!
  const hasAnyImg = grid.some(r => r.some(c => c.tokens.some(t => t.type === 'image')));
  if (hasAnyImg) {
    const out = [];
    for (const row of grid) {
      // If all cells are plain except images, keep each cell's blocks cleanly
      const rowToks = [];
      let allShort = true;
      for (let ci = 0; ci < row.length; ci++) {
        if (row[ci].plain.length > 60) allShort = false;
        if (ci > 0 && row[ci].tokens.length) rowToks.push({ type: 'tab' });
        rowToks.push(...row[ci].tokens);
      }
      if (allShort && row.length <= 2) {
        out.push(...tokensToBlocks(rowToks));
      } else {
        for (const cell of row) out.push(...tokensToBlocks(cell.tokens));
      }
    }
    return out;
  }

  // Regular data table -> standard PortableText pipe-delimited block rows (100% MCP-safe & natively rendered as <table class="pt-table"> in richtext.js)
  const maxCols = Math.max(...grid.map(r => r.length));
  if (maxCols <= 1 || grid.length <= 1) {
    const out = [];
    for (const row of grid) {
      for (const cell of row) out.push(...tokensToBlocks(cell.tokens));
    }
    return out;
  }

  return grid.map(row => {
    const padded = row.map(c => (c.plain || '').replace(/\|/g, '｜').replace(/\s+/g, ' ').trim());
    while (padded.length < maxCols) padded.push('');
    return {
      _type: 'block',
      _key: mkKey('tr'),
      style: 'normal',
      markDefs: [],
      children: [{ _type: 'span', _key: mkKey('s'), text: `| ${padded.join(' | ')} |`, marks: [] }],
    };
  });
}

// --- Convert a docx body into an ordered list of stream entries ---
function parseDocxStream(docxPath, sourceTag) {
  const doc = openDocx(docxPath);
  const ctx = makeDocCtx(doc, sourceTag);
  const topBlocks = iterTopLevelBlocks(doc.xml);
  const stream = [];
  for (const b of topBlocks) {
    if (b.tag === 'w:p') {
      const tokens = parseParagraphTokens(b.xml, ctx);
      const plain = tokensPlain(tokens);
      // Also detect inline <w:object>/<w:drawing> with .wdp inside paragraphs (missed by ooxml.js blip filter)
      if (/\.wdp/i.test(b.xml)) {
        for (const m of b.xml.matchAll(/(?:r:embed|r:id)="([^"]+)"/g)) {
          const target = doc.rels[m[1]];
          if (target && /\.wdp$/i.test(target)) {
            const buf = doc.read(target.startsWith('word/') ? target : `word/${target}`);
            const src = saveAsset(buf, '.wdp', 200, docxPath);
            if (src) tokens.push({ type: 'image', src, alt: `${sourceTag} figure`, inline: false });
          }
        }
      }
      stream.push({ kind: 'p', tokens, plain, xml: b.xml });
    } else if (b.tag === 'w:tbl') {
      stream.push({ kind: 'tbl', xml: b.xml, doc, ctx });
    }
  }
  return { doc, ctx, stream };
}

// --- Split MC option tokens inside a paragraph (supports "A\t...", "A ...", "A\t...\tB\t...", "C ... D ...") ---
function splitOptionMarkersPhys(tokens) {
  // Check first meaningful text or tab boundaries
  const flat = [];
  for (const tk of tokens) {
    if (tk.type === 'text') {
      const t = tk.text;
      // Match option letter A-D at start of line or right after tab/multi-space
      const re = /(?:^|(?<=\t| {2,}))([A-D])(?=\s|$)/g;
      let last = 0, m;
      while ((m = re.exec(t))) {
        const before = t.slice(last, m.index);
        if (before) flat.push({ type: 'text', text: before, marks: tk.marks || [] });
        flat.push({ type: 'opt_marker', letter: m[1] });
        last = m.index + m[0].length;
      }
      const tail = t.slice(last);
      if (tail) flat.push({ type: 'text', text: tail, marks: tk.marks || [] });
    } else if (tk.type === 'tab') {
      flat.push({ type: 'tab' });
    } else {
      flat.push(tk);
    }
  }

  // Better: handle "A" immediately followed by tab token OR solo "A".."D" on its own line (pure-image options!)
  const refined = [];
  for (let i = 0; i < flat.length; i++) {
    const cur = flat[i];
    const next = flat[i + 1];
    const prev = refined[refined.length - 1];
    const atBoundary = !prev || prev.type === 'tab' || prev.type === 'break' || (prev.type === 'text' && /(\s{2,}|^\s*)$/.test(prev.text));
    const isEndBoundary = !next || next.type === 'tab' || next.type === 'text' || next.type === 'image' || next.type === 'latex';
    if (cur.type === 'text' && /^[A-D]\s*$/.test(cur.text) && atBoundary && isEndBoundary) {
      refined.push({ type: 'opt_marker', letter: cur.text.trim() });
      continue;
    }
    if (cur.type === 'text' && /^([A-D])[\.、]\s*(.*)$/.test(cur.text) && atBoundary) {
      const m = cur.text.match(/^([A-D])[\.、]\s*(.*)$/);
      refined.push({ type: 'opt_marker', letter: m[1] });
      if (m[2]) refined.push({ type: 'text', text: m[2], marks: cur.marks || [] });
      continue;
    }
    refined.push(cur);
  }

  const markers = refined.filter(t => t.type === 'opt_marker');
  if (!markers.length) return null;

  const prefix = [];
  const opts = [];
  let curOpt = null;
  for (const tk of refined) {
    if (tk.type === 'opt_marker') {
      curOpt = { letter: tk.letter, tokens: [] };
      opts.push(curOpt);
    } else if (curOpt) {
      curOpt.tokens.push(tk);
    } else {
      prefix.push(tk);
    }
  }
  return { prefix, opts };
}

// Extract options A-D from an array of stream entries belonging to an MC stem
function extractMcOptions(stemEntries) {
  // Pass 1: find start of options (skip leading tab/whitespace tokens!)
  const firstNonTabIdx = (toks) => {
    for (let k = 0; k < (toks || []).length; k++) {
      const tk = toks[k];
      if (tk.type === 'tab' || tk.type === 'break') continue;
      if (tk.type === 'text' && !tk.text.trim()) continue;
      return k;
    }
    return -1;
  };
  let optStartIdx = -1;
  for (let i = 0; i < stemEntries.length; i++) {
    const e = stemEntries[i];
    if (e.kind === 'p') {
      const k = firstNonTabIdx(e.tokens);
      const t0 = k >= 0 ? e.tokens[k] : null;
      const t1 = k >= 0 ? e.tokens[k + 1] : null;
      const hasTabAfterA = t0 && t0.type === 'text' && t0.text.trim() === 'A' &&
        t1 && (t1.type === 'tab' || t1.type === 'image' || t1.type === 'latex' || (t1.type === 'text' && /^\s/.test(t1.text)));
      // Pure-image MC option: "A" alone on its own paragraph, followed by an image/latex paragraph (and "B" exists later)
      const isSoloAWithNextImg = t0 && t0.type === 'text' && t0.text.trim() === 'A' &&
        e.plain.trim() === 'A' &&
        stemEntries[i + 1]?.kind === 'p' &&
        stemEntries[i + 1].tokens?.some(tk => tk.type === 'image' || tk.type === 'latex');
      const hasDotAfterA = /^\s*A[\.、]\s*/.test(e.plain);
      const hasInlineAB = /^\s*A\s+\S+.*?(?:\t|\s{2,})B(?:\t|\s)/.test(e.tokens.map(t => t.type === 'tab' ? '\t' : (t.text || '')).join(''));
      if (hasTabAfterA || isSoloAWithNextImg || hasDotAfterA || hasInlineAB) {
        // Verify B appears at or after i
        const restHasB = stemEntries.slice(i).some(r => {
          if (r.kind === 'p') {
            const raw = r.tokens.map(t => t.type === 'tab' ? '\t' : (t.type === 'text' ? t.text : ' ')).join('');
            return /(?:^|\t|\s{2,})B(?:\t|\.|、|\s|$)/.test(raw);
          }
          if (r.kind === 'tbl') return /B/.test(xmlDecode(r.xml.replace(/<[^>]+>/g, '')));
          return false;
        });
        if (restHasB) { optStartIdx = i; break; }
      }
    } else if (e.kind === 'tbl') {
      const txt = xmlDecode(e.xml.replace(/<[^>]+>/g, ' '));
      // Only treat as MC option table if A, B, C, D appear as standalone tokens AND it isn't a headered comparison table
      if (/(?:^|\s)A(?:\s|$)/.test(txt) && /(?:^|\s)B(?:\s|$)/.test(txt) && /(?:^|\s)C(?:\s|$)/.test(txt) && /(?:^|\s)D(?:\s|$)/.test(txt)) {
        const trs = extractBalancedElements(e.xml, 'w:tr');
        const r0Cells = trs.length ? extractBalancedElements(trs[0].xml, 'w:tc').map(c => xmlDecode(c.xml.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()) : [];
        const isHeaderedComparison = r0Cells.length >= 2 && r0Cells[0] === '' && r0Cells.slice(1).some(x => x.length > 0);
        if (!isHeaderedComparison) {
          optStartIdx = i;
          break;
        }
      }
    }
  }

  if (optStartIdx < 0) return { stemParts: stemEntries, options: null };

  const stemParts = stemEntries.slice(0, optStartIdx);
  const optEntries = stemEntries.slice(optStartIdx);
  const optMap = { A: [], B: [], C: [], D: [] };
  let curLetter = null;

  for (const e of optEntries) {
    if (e.kind === 'p') {
      const split = splitOptionMarkersPhys(e.tokens);
      if (split && split.opts.length > 0) {
        if (curLetter && split.prefix.length) optMap[curLetter].push(...split.prefix);
        else if (!curLetter && split.prefix.length) stemParts.push({ kind: 'p', tokens: split.prefix, plain: tokensPlain(split.prefix) });
        for (const o of split.opts) {
          if (optMap[o.letter]) {
            curLetter = o.letter;
            optMap[o.letter].push(...o.tokens);
          }
        }
      } else if (curLetter) {
        if (optMap[curLetter].length) optMap[curLetter].push({ type: 'break' });
        optMap[curLetter].push(...e.tokens);
      }
    } else if (e.kind === 'tbl') {
      // Check if it's an option table (e.g., 2x2 or 4x1 or headerless table containing A, B, C, D)
      const rowsXml = extractBalancedElements(e.xml, 'w:tr');
      let foundLettersInTbl = 0;
      const cellItems = [];
      for (const r of rowsXml) {
        const cellsXml = extractBalancedElements(r.xml, 'w:tc');
        for (const c of cellsXml) {
          const pElems = extractBalancedElements(c.xml, 'w:p');
          const toks = [];
          for (let pi = 0; pi < pElems.length; pi++) {
            if (pi > 0) toks.push({ type: 'break' });
            toks.push(...parseParagraphTokens(pElems[pi].xml, e.ctx));
          }
          const sp = splitOptionMarkersPhys(toks);
          if (sp && sp.opts.length) {
            foundLettersInTbl += sp.opts.length;
            cellItems.push({ kind: 'split', sp });
          } else {
            cellItems.push({ kind: 'raw', toks, plain: tokensPlain(toks) });
          }
        }
      }
      if (foundLettersInTbl >= 2) {
        for (const ci of cellItems) {
          if (ci.kind === 'split') {
            for (const o of ci.sp.opts) {
              if (optMap[o.letter]) {
                curLetter = o.letter;
                optMap[o.letter].push(...o.tokens);
              }
            }
          } else if (curLetter && ci.toks.length) {
            optMap[curLetter].push(...ci.toks);
          }
        }
      } else {
        // Standalone table inside option? Most likely a stem comparison table (e.g., Statement table before A/B/C/D options!)
        // If we haven't seen options yet or curLetter is A with empty text, push to stem
        if (optEntries.indexOf(e) === 0) stemParts.push(e);
        else if (curLetter) {
          // Rare table inside an option
          const tblBlocks = tableToBlocks(e.xml, e.doc, e.ctx, { flatten: true });
          const tblPlain = blocksPlain(tblBlocks);
          if (tblPlain) optMap[curLetter].push({ type: 'text', text: tblPlain, marks: [] });
        }
      }
    }
  }

  // Build final options array A..D (strip trailing empty/tab tokens)
  const options = [];
  for (const letter of ['A', 'B', 'C', 'D']) {
    const toks = optMap[letter];
    if (!toks || !toks.length) continue;
    const blocks = tokensToBlocks(toks);
    if (blocks.length > 0) {
      options.push({ letter, blocks });
    }
  }

  if (options.length < 2) return { stemParts: stemEntries, options: null };
  return { stemParts, options };
}

function entriesToBlocks(entries, opts = {}) {
  const out = [];
  for (const e of entries) {
    if (e.kind === 'p') {
      out.push(...tokensToBlocks(e.tokens, opts));
    } else if (e.kind === 'tbl') {
      out.push(...tableToBlocks(e.xml, e.doc, e.ctx, opts));
    }
  }
  return out;
}

// --- Build MCP-strict question object ---
function makeMcQuestion({ qNum, title, sourceFile, lvl, part, marks, chapterNodeId, stemBlocks, options, rightLetter, analysisBlocks, extraAttr = {} }) {
  const rightIdx = ['A', 'B', 'C', 'D'].indexOf(rightLetter);
  const plainStem = blocksPlain(stemBlocks);
  const normLvl = (lvl || 'avg').trim().toLowerCase();
  const attr = {
    source_qid: qNum,
    source_file: sourceFile,
    difficulty: normLvl,
    difficulty_tag_id: DIFF_TAG_MAP[normLvl] || 432,
    physics_type_tag_id: PHY_TYPE_TAG_MAP.mc,
    ...extraAttr,
  };
  if (part) attr.part = part.trim().toLowerCase();
  if (marks) attr.marks = marks;

  return {
    num: qNum,
    level: normLvl === 'easy' ? '容易' : (normLvl === 'dif' ? '困難' : '中等'),
    data: {
      origin_content: '',
      type: 'single_choice',
      material_title: '',
      content: [],
      instruction_text: '',
      instruction_json: [],
      attachment_title: [],
      attribute: {},
      exercise: {
        title,
        summary_title: plainStem.slice(0, 120),
        subject_id: [MCP_SUBJECT_ID],
        type_id: 7,
        type: 'single_choice',
        tag: [{ subject_id: MCP_SUBJECT_ID, chapter_id: [chapterNodeId] }],
        business_title_map: [],
        business_pic_map: [],
        attribute: attr,
        papers: [],
        item_list: [{
          sort: 1,
          type_code: 'single_choice',
          text: stemBlocks,
          plain_text: plainStem,
          text_is_rich: true,
          options: options.map((o, i) => ({
            sort: i + 1,
            text: o.blocks,
            text_is_rich: true,
            is_right: o.letter === rightLetter || (rightIdx === i && !options.some(x => x.letter === rightLetter)),
          })),
          answer: [],
          answer_is_rich: false,
          analysis: analysisBlocks,
          analysis_is_rich: analysisBlocks.length > 0,
        }],
      },
    },
  };
}

function makeSaQuestion({ qNum, title, sourceFile, lvl, part, marks, qTypeTag, chapterNodeId, stemBlocks, answerBlocks, extraAttr = {} }) {
  const plainStem = blocksPlain(stemBlocks);
  const normLvl = (lvl || 'avg').trim().toLowerCase();
  const attr = {
    source_qid: qNum,
    source_file: sourceFile,
    difficulty: normLvl,
    difficulty_tag_id: DIFF_TAG_MAP[normLvl] || 432,
    physics_type_tag_id: PHY_TYPE_TAG_MAP[qTypeTag] || PHY_TYPE_TAG_MAP.sq,
    ...extraAttr,
  };
  if (part) attr.part = part.trim().toLowerCase();
  if (marks) attr.marks = marks;

  // User rule: single-item short_answer -> put stem in data.content, item_list[0].text = [], full solution in item_list[0].answer!
  return {
    num: qNum,
    level: normLvl === 'easy' ? '容易' : (normLvl === 'dif' ? '困難' : '中等'),
    data: {
      origin_content: '',
      type: 'short_answer',
      material_title: '',
      content: stemBlocks,
      instruction_text: '',
      instruction_json: [],
      attachment_title: [],
      attribute: {},
      exercise: {
        title,
        summary_title: plainStem.slice(0, 120),
        subject_id: [MCP_SUBJECT_ID],
        type_id: 9,
        type: 'short_answer',
        tag: [{ subject_id: MCP_SUBJECT_ID, chapter_id: [chapterNodeId] }],
        business_title_map: [],
        business_pic_map: [],
        attribute: attr,
        papers: [],
        item_list: [{
          sort: 1,
          type_code: 'short_answer',
          text: [],
          plain_text: '',
          text_is_rich: true,
          answer: answerBlocks,
          answer_is_rich: answerBlocks.length > 0,
          analysis: [],
          analysis_is_rich: false,
        }],
      },
    },
  };
}

// ============================================================
// PARSER 1: Question Bank (試題庫) — exact <code=PHY...> tags
// ============================================================
function parseQbFile(filePath, bookKey, chCode, typeKey, stats) {
  const fileName = path.basename(filePath);
  const { stream } = parseDocxStream(filePath, fileName);

  const questions = [];
  let cur = null;
  let inAns = false;

  const finalize = () => {
    if (!cur) return;
    const isMc = (cur.meta.type || typeKey).toLowerCase() === 'mc';
    const bkLabel = BOOK_LABELS[bookKey] || `第${bookKey}冊`;
    const chLabel = CHAPTER_TITLES[bookKey]?.[chCode] || `第${parseInt(chCode, 10)}課`;
    const qTypeTag = (cur.meta.type || typeKey).toLowerCase();
    const title = `牛津物理与生活 ${bkLabel.split(' ')[0]}${chLabel.split(' ')[0]} ${typeKey} ${cur.code}`;

    if (isMc) {
      const { stemParts, options } = extractMcOptions(cur.stemEntries);
      // Extract answer letter from ansEntries
      let rightLetter = '';
      let ansStartExp = 0;
      const ansBlocksAll = entriesToBlocks(cur.ansEntries, { inAns: true });
      for (let i = 0; i < ansBlocksAll.length; i++) {
        const pt = blocksPlain([ansBlocksAll[i]]).trim();
        const mExact = pt.match(/^(?:答案\s*[:：]?\s*)?([A-D])$/i);
        const mLead = pt.match(/^(?:答案\s*[:：]?\s*)?([A-D])\s*[。\.\s]+(.*)$/i);
        if (mExact) {
          rightLetter = mExact[1].toUpperCase();
          ansStartExp = i + 1;
          break;
        }
        if (mLead) {
          rightLetter = mLead[1].toUpperCase();
          ansStartExp = i;
          break;
        }
      }
      const analysisBlocks = ansBlocksAll.slice(ansStartExp);
      const stemBlocks = entriesToBlocks(stemParts);

      if (options && options.length >= 2 && rightLetter && options.some(o => o.letter === rightLetter)) {
        questions.push(makeMcQuestion({
          qNum: cur.code, title, sourceFile: fileName,
          lvl: cur.meta.lvl, part: cur.meta.part, marks: cur.meta.mark,
          chapterNodeId: 0, // patched during assembly
          stemBlocks, options, rightLetter, analysisBlocks,
          extraAttr: { book_code: bookKey, chapter_code: chCode, resource: 'Question Bank' },
        }));
        stats.qbMcOk++;
      } else {
        // Fallback: preserve FULL original stem+options+answer as short_answer instead of dropping or fabricating!
        stats.qbMcFallback++;
        stats.fallbackCodes.push({ file: fileName, code: cur.code, opts: options?.length || 0, rightLetter });
        const fullStem = entriesToBlocks(cur.stemEntries);
        questions.push(makeSaQuestion({
          qNum: cur.code, title, sourceFile: fileName,
          lvl: cur.meta.lvl, part: cur.meta.part, marks: cur.meta.mark, qTypeTag: 'mc',
          chapterNodeId: 0,
          stemBlocks: fullStem, answerBlocks: ansBlocksAll,
          extraAttr: { book_code: bookKey, chapter_code: chCode, resource: 'Question Bank', mc_parse_fallback: true },
        }));
      }
    } else {
      const stemBlocks = entriesToBlocks(cur.stemEntries);
      const ansBlocks = entriesToBlocks(cur.ansEntries, { inAns: true });
      if (stemBlocks.length > 0) {
        questions.push(makeSaQuestion({
          qNum: cur.code, title, sourceFile: fileName,
          lvl: cur.meta.lvl, part: cur.meta.part, marks: cur.meta.mark, qTypeTag,
          chapterNodeId: 0,
          stemBlocks, answerBlocks: ansBlocks,
          extraAttr: { book_code: bookKey, chapter_code: chCode, resource: 'Question Bank' },
        }));
        stats.qbSaOk++;
      } else {
        stats.qbEmptySkipped++;
      }
    }
    cur = null;
    inAns = false;
  };

// Helper: unwrap a 1x1 (or single-cell) Word wrapper table into direct child <w:p> / <w:tbl> stream entries
function unwrapAnsWrapperTable(tblEntry) {
  const rows = extractBalancedElements(tblEntry.xml, 'w:tr');
  const out = [];
  for (const r of rows) {
    const cells = extractBalancedElements(r.xml, 'w:tc');
    for (const c of cells) {
      let inner = c.xml;
      const openEnd = inner.indexOf('>') + 1;
      const closeStart = inner.lastIndexOf('</w:tc>');
      if (closeStart <= openEnd) continue;
      inner = inner.slice(openEnd, closeStart);
      inner = stripBalancedTag(inner, 'w:tcPr');
      // Wrap in fake <w:body>...</w:body> to reuse iterTopLevelBlocks cleanly!
      const kids = iterTopLevelBlocks(`<w:body>${inner}</w:body>`);
      for (const k of kids) {
        if (k.tag === 'w:p') {
          const tokens = parseParagraphTokens(k.xml, tblEntry.ctx);
          const plain = tokensPlain(tokens);
          out.push({ kind: 'p', tokens, plain, xml: k.xml });
        } else if (k.tag === 'w:tbl') {
          out.push({ kind: 'tbl', xml: k.xml, doc: tblEntry.doc, ctx: tblEntry.ctx });
        }
      }
    }
  }
  return out;
}

  const handleEntry = (e) => {
    if (e.kind === 'p') {
      const p = e.plain.trim();
      const mCode = p.match(/^<code\s*=\s*([A-Z0-9_-]+)\s*>/i);
      if (mCode) {
        finalize();
        cur = { code: mCode[1].trim(), meta: {}, stemEntries: [], ansEntries: [] };
        inAns = false;
        // Check if header tags are on the same paragraph
        const rest = p.slice(mCode[0].length);
        for (const tm of rest.matchAll(/<(\w+)\s*=\s*([^>]+)>/g)) {
          cur.meta[tm[1].toLowerCase()] = tm[2].trim();
        }
        return;
      }
      if (!cur) return;
      if (/^<end>\s*$/i.test(p)) {
        finalize();
        return;
      }
      if (/^--\s*ans\s*end\s*[-–—]*/i.test(p)) {
        inAns = false;
        return;
      }
      if (/^--\s*ans\s*[-–—]*/i.test(p)) {
        inAns = true;
        return;
      }
      // Header metadata line: <lvl=easy><part=core><type=mc><mark=2><bk=1><ch=01><content>
      if (/^<lvl=/i.test(p) || /<content>/i.test(p)) {
        for (const tm of p.matchAll(/<(\w+)\s*=\s*([^>]+)>/g)) {
          cur.meta[tm[1].toLowerCase()] = tm[2].trim();
        }
        return;
      }
      if (!p && !e.tokens.some(t => t.type === 'image' || t.type === 'latex')) return;
      if (inAns) cur.ansEntries.push(e);
      else cur.stemEntries.push(e);
    } else if (e.kind === 'tbl') {
      if (!cur) return;
      const rawTxt = xmlDecode(e.xml.replace(/<[^>]+>/g, ''));
      if (/--\s*ans\s*[-–—]*/i.test(rawTxt)) {
        // Oxford wraps QB answer blocks & nested marking-scheme tables inside a 1x1 wrapper <w:tbl>!
        for (const sub of unwrapAnsWrapperTable(e)) {
          handleEntry(sub);
        }
        return;
      }
      if (inAns) cur.ansEntries.push(e);
      else cur.stemEntries.push(e);
    }
  };
  for (const e of stream) handleEntry(e);
  finalize();
  return questions;
}

// ============================================================
// PARSER 2: Foundation & Advanced Exercises (pair qDocx + ansDocx)
// ============================================================
function parseNumberedExercisePair(qPath, ansPath, bookKey, chCode, resLabel, prefixCode, stats) {
  const qName = path.basename(qPath);
  const qStream = parseDocxStream(qPath, qName).stream;
  const ansStream = ansPath && fs.existsSync(ansPath) ? parseDocxStream(ansPath, path.basename(ansPath)).stream : [];

  // Parse answer docx into map: qNum (int) -> { entries, mcLetter? }
  const ansMap = new Map();
  let curAnsNum = null;
  let inAnsBody = false;
  for (const e of ansStream) {
    if (e.kind === 'p') {
      const t = e.plain.trim();
      if (!inAnsBody) {
        if (/^題\s*解/.test(t) || /^答\s*案/.test(t)) { inAnsBody = true; continue; }
      }
      // Leading question number: "1\tD" or "3" or "3\t(a)..."
      const rawSeq = e.tokens.map(tk => tk.type === 'tab' ? '\t' : (tk.text || '')).join('');
      const mStart = rawSeq.match(/^\s*(\d{1,2})(?:\t|\s*$|\s+([A-D]\s*$))/);
      if (mStart) {
        const num = parseInt(mStart[1], 10);
        if (num >= 1 && num <= 50 && (curAnsNum === null || num === curAnsNum + 1 || (num > curAnsNum && num <= curAnsNum + 3))) {
          inAnsBody = true;
          curAnsNum = num;
          if (!ansMap.has(num)) ansMap.set(num, []);
          // Strip leading number token cleanly
          const strippedToks = stripLeadingNumTokens(e.tokens, num);
          if (strippedToks.length) ansMap.get(num).push({ kind: 'p', tokens: strippedToks, plain: tokensPlain(strippedToks) });
          continue;
        }
      }
      if (curAnsNum !== null) ansMap.get(curAnsNum).push(e);
    } else if (e.kind === 'tbl' && curAnsNum !== null) {
      ansMap.get(curAnsNum).push(e);
    }
  }

  // Parse question docx into numbered items + section header (MC vs SQ/LQ)
  const items = [];
  let curQ = null;
  let curIsMc = false;
  let started = false;

  const pushQ = () => {
    if (!curQ) return;
    items.push(curQ);
    curQ = null;
  };

  for (const e of qStream) {
    if (e.kind === 'p') {
      const p = e.plain.trim();
      if (/^-\s*完\s*-$/.test(p)) break;
      if (/^[A-D]\s+多項選擇題/.test(p)) { started = true; curIsMc = true; pushQ(); continue; }
      if (/^[A-D]\s+(?:短答題|長答題|結構題|問答題|填充題|計算題)/.test(p)) { started = true; curIsMc = false; pushQ(); continue; }
      if (!started) continue;

      const rawSeq = e.tokens.map(tk => tk.type === 'tab' ? '\t' : (tk.text || '')).join('');
      const mQ = rawSeq.match(/^\s*(\d{1,2})\t/);
      if (mQ) {
        const num = parseInt(mQ[1], 10);
        const lastNum = curQ ? curQ.num : (items.length ? items[items.length - 1].num : 0);
        if (num === lastNum + 1 || (num >= 1 && num <= 40 && num > lastNum && num <= lastNum + 3)) {
          pushQ();
          const stripped = stripLeadingNumTokens(e.tokens, num);
          curQ = {
            num,
            isMc: curIsMc,
            entries: [{ kind: 'p', tokens: stripped, plain: tokensPlain(stripped) }],
          };
          continue;
        }
      }
      if (curQ) curQ.entries.push(e);
    } else if (e.kind === 'tbl' && curQ) {
      curQ.entries.push(e);
    }
  }
  pushQ();

  // Convert items to MCP questions
  const questions = [];
  for (const it of items) {
    const qCode = `${prefixCode}-${String(it.num).padStart(2, '0')}`;
    const ansEntries = ansMap.get(it.num) || [];
    const ansBlocks = entriesToBlocks(ansEntries, { inAns: true });
    const title = `牛津物理与生活 ${resLabel} ${qCode}`;

    if (it.isMc) {
      const { stemParts, options } = extractMcOptions(it.entries);
      let rightLetter = '';
      let expStart = 0;
      for (let i = 0; i < ansBlocks.length; i++) {
        const pt = blocksPlain([ansBlocks[i]]).trim();
        const mE = pt.match(/^([A-D])$/i);
        const mL = pt.match(/^([A-D])\s*[。\.\s]+(.*)$/i);
        if (mE) { rightLetter = mE[1].toUpperCase(); expStart = i + 1; break; }
        if (mL) { rightLetter = mL[1].toUpperCase(); expStart = i; break; }
      }
      if (options && options.length >= 2 && rightLetter && options.some(o => o.letter === rightLetter)) {
        questions.push(makeMcQuestion({
          qNum: qCode, title, sourceFile: qName,
          lvl: resLabel.includes('基礎') ? 'easy' : 'dif',
          part: 'core', marks: null, chapterNodeId: 0,
          stemBlocks: entriesToBlocks(stemParts), options, rightLetter,
          analysisBlocks: ansBlocks.slice(expStart),
          extraAttr: { book_code: bookKey, chapter_code: chCode, resource: resLabel },
        }));
        stats.exMcOk++;
      } else {
        stats.exMcFallback++;
        questions.push(makeSaQuestion({
          qNum: qCode, title, sourceFile: qName,
          lvl: resLabel.includes('基礎') ? 'easy' : 'dif',
          part: 'core', marks: null, qTypeTag: 'mc', chapterNodeId: 0,
          stemBlocks: entriesToBlocks(it.entries), answerBlocks: ansBlocks,
          extraAttr: { book_code: bookKey, chapter_code: chCode, resource: resLabel, mc_parse_fallback: true },
        }));
      }
    } else {
      const stemBlocks = entriesToBlocks(it.entries);
      if (stemBlocks.length) {
        questions.push(makeSaQuestion({
          qNum: qCode, title, sourceFile: qName,
          lvl: resLabel.includes('基礎') ? 'easy' : 'dif',
          part: 'core', marks: null, qTypeTag: 'sq', chapterNodeId: 0,
          stemBlocks, answerBlocks: ansBlocks,
          extraAttr: { book_code: bookKey, chapter_code: chCode, resource: resLabel },
        }));
        stats.exSaOk++;
      }
    }
  }
  return questions;
}

function stripLeadingNumTokens(tokens, num) {
  const out = [];
  let stripped = false;
  const numStr = String(num);
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (!stripped && tk.type === 'text') {
      const t = tk.text.replace(/^\s+/, '');
      if (t === numStr) {
        stripped = true;
        if (tokens[i + 1]?.type === 'tab') i++;
        continue;
      }
      if (t.startsWith(numStr) && /^\s/.test(t[numStr.length] || '')) {
        stripped = true;
        const rest = t.slice(numStr.length).replace(/^\s+/, '');
        if (rest) out.push({ ...tk, text: rest });
        continue;
      }
    }
    if (!stripped && tk.type === 'tab') continue;
    out.push(tk);
  }
  return out;
}

// ============================================================
// PARSER 3: Writing Practice (文字作答訓練)
// ============================================================
function parseWritingFile(filePath, bookKey, chCode, prefixCode, stats) {
  const fileName = path.basename(filePath);
  const { stream } = parseDocxStream(filePath, fileName);

  // Split bottom "答 案" key section if present (exact heading "答 案" near bottom)
  let splitIdx = -1;
  for (let i = stream.length - 1; i >= Math.floor(stream.length * 0.45); i--) {
    if (stream[i].kind === 'p' && /^答\s*案$/.test(stream[i].plain.trim())) {
      splitIdx = i;
      break;
    }
  }
  const body = splitIdx > 0 ? stream.slice(0, splitIdx) : stream;
  const keyBody = splitIdx > 0 ? stream.slice(splitIdx + 1) : [];

  // Parse body into items headed by textbook reference like "單元練習1.2 Q2 (p.14)" or "複習1 Q11(c) (p.18)"
  const items = [];
  let cur = null;
  let section = 'ctx'; // 'ctx' | 'q' | 'a'
  for (const e of body) {
    if (e.kind === 'p') {
      const p = e.plain.trim();
      if (!p && !e.tokens.some(t => t.type === 'image' || t.type === 'latex')) continue;
      if (/(?:單元練習|複習|例題|練習|活動|檢查點)\s*[\dA-Za-z.\-]+\s*Q\d+/i.test(p) && p.length < 60) {
        if (cur && cur.qEntries.length) items.push(cur);
        cur = { ref: p, ctxEntries: [], qEntries: [], scaffoldEntries: [] };
        section = 'ctx';
        continue;
      }
      if (!cur) continue;
      if (/^問\s*題$/.test(p)) { section = 'q'; continue; }
      if (/^答\s*案$/.test(p)) { section = 'a'; continue; }
      if (section === 'ctx') cur.ctxEntries.push(e);
      else if (section === 'q') cur.qEntries.push(e);
      else if (section === 'a') cur.scaffoldEntries.push(e);
    } else if (e.kind === 'tbl' && cur) {
      if (section === 'ctx') cur.ctxEntries.push(e);
      else if (section === 'q') cur.qEntries.push(e);
      else if (section === 'a') cur.scaffoldEntries.push(e);
    }
  }
  if (cur && cur.qEntries.length) items.push(cur);

  // Parse bottom key entries cleanly
  const keyChunks = [];
  let curKey = null;
  for (const e of keyBody) {
    if (e.kind === 'p') {
      const p = e.plain.trim();
      if (!p && !e.tokens.some(t => t.type === 'image' || t.type === 'latex')) continue;
      if (/^答\s*案$/.test(p)) continue;
      if (/(?:單元練習|複習|例題|練習|活動|檢查點)\s*[\dA-Za-z.\-]+\s*Q\d+/i.test(p) && p.length < 60) {
        if (curKey) keyChunks.push(curKey);
        curKey = { ref: p, entries: [] };
        continue;
      }
      if (curKey) curKey.entries.push(e);
    } else if (e.kind === 'tbl' && curKey) {
      curKey.entries.push(e);
    }
  }
  if (curKey) keyChunks.push(curKey);

  const questions = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const qCode = `${prefixCode}-${String(i + 1).padStart(2, '0')}`;
    const stemBlocks = [...entriesToBlocks(it.ctxEntries), ...entriesToBlocks(it.qEntries)];
    const refBase = it.ref.replace(/\(p\.[^)]+\)/i, '').trim();
    const matchedKey = keyChunks.find(k => refBase && k.ref.includes(refBase.slice(0, 10))) || keyChunks[i] || null;
    const ansBlocks = [];
    if (it.scaffoldEntries.length) {
      ansBlocks.push({ _type: 'block', _key: mkKey('b'), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: mkKey('s'), text: '【作答框架】', marks: ['strong'] }] });
      ansBlocks.push(...entriesToBlocks(it.scaffoldEntries));
    }
    if (matchedKey && matchedKey.entries.length) {
      ansBlocks.push({ _type: 'block', _key: mkKey('b'), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: mkKey('s'), text: '【參考答案】', marks: ['strong'] }] });
      ansBlocks.push(...entriesToBlocks(matchedKey.entries));
    }
    if (stemBlocks.length) {
      questions.push(makeSaQuestion({
        qNum: qCode,
        title: `牛津物理与生活 文字作答訓練 ${it.ref}`,
        sourceFile: fileName,
        lvl: 'avg', part: 'core', marks: null, qTypeTag: 'sq',
        chapterNodeId: 0,
        stemBlocks, answerBlocks: ansBlocks,
        extraAttr: { book_code: bookKey, chapter_code: chCode, resource: '文字作答訓練', textbook_ref: it.ref },
      }));
      stats.writingOk++;
    }
  }
  return questions;
}

// ============================================================
// MAIN ORCHESTRATOR
// ============================================================
function walkFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (/\.docx$/i.test(e.name)) out.push(p);
  }
  return out;
}

async function main() {
  const started = Date.now();
  fs.mkdirSync(IMG_DIR, { recursive: true });

  const stats = {
    qbMcOk: 0, qbMcFallback: 0, qbSaOk: 0, qbEmptySkipped: 0,
    exMcOk: 0, exMcFallback: 0, exSaOk: 0, writingOk: 0,
    fallbackCodes: [],
  };

  const sections = [];
  const secMap = new Map(); // secId -> section
  const getOrCreateSec = (id, title, chapterPath, sourceDoc) => {
    if (secMap.has(id)) return secMap.get(id);
    const sec = { id, title, chapterPath, sourceDoc, questions: [] };
    secMap.set(id, sec);
    sections.push(sec);
    return sec;
  };

  for (const bk of BOOK_ORDER) {
    const bookDirName = `牛津 物理与生活【教师资源 中文版】${bk}`;
    const bp = path.join(SRC_ROOT, bookDirName);
    if (!fs.existsSync(bp)) continue;
    const bkLabel = BOOK_LABELS[bk];
    const cats = fs.readdirSync(bp).filter(c => fs.statSync(path.join(bp, c)).isDirectory());

    // 1. Question Bank (試題庫)
    const qbCat = cats.find(c => c.includes('試題庫'));
    if (qbCat) {
      const qbDir = path.join(bp, qbCat);
      const chDirs = fs.readdirSync(qbDir).filter(d => fs.statSync(path.join(qbDir, d)).isDirectory()).sort();
      for (const cd of chDirs) {
        const chCode = (cd.match(/(\d{2})_ce$/i) || cd.match(/(\d{2})$/))?.[1] || '01';
        const chLabel = CHAPTER_TITLES[bk]?.[chCode] || `第${parseInt(chCode, 10)}課`;
        const files = fs.readdirSync(path.join(qbDir, cd)).filter(f => /\.docx$/i.test(f));
        for (const typeKey of ['MC', 'SQ', 'LQ', 'RQ']) {
          const f = files.find(n => new RegExp(`_${typeKey}_`, 'i').test(n));
          if (!f) continue;
          const qs = parseQbFile(path.join(qbDir, cd, f), bk, chCode, typeKey, stats);
          if (qs.length) {
            const secId = `phy-cn-${bk.toLowerCase()}-ch${chCode}-qb-${typeKey.toLowerCase()}`;
            const sec = getOrCreateSec(secId, QB_TYPE_LABELS[typeKey], [bkLabel, chLabel, QB_TYPE_LABELS[typeKey]], f);
            sec.questions.push(...qs);
          }
        }
      }
    }

    // 2. Foundation & Advanced Exercises (基礎練習 / 進階練習)
    for (const [catSub, resLabel, slug, pfx] of [
      ['基礎練習', '基礎練習', 'fnd', 'PFN'],
      ['進階練習', '進階練習', 'adv', 'PAD'],
    ]) {
      const cat = cats.find(c => c.includes(catSub));
      if (!cat) continue;
      const catDir = path.join(bp, cat);
      const subDirs = fs.readdirSync(catDir).filter(d => fs.statSync(path.join(catDir, d)).isDirectory()).sort();
      for (const sd of subDirs) {
        const fullSub = path.join(catDir, sd);
        const files = fs.readdirSync(fullSub).filter(f => /\.docx$/i.test(f));
        const qFile = files.find(f => !/_ans/i.test(f));
        const ansFile = files.find(f => /_ans/i.test(f));
        if (!qFile) continue;

        const mRev = sd.match(/_rev_([A-Za-z0-9]+)/i);
        const mEx = sd.match(/_ex_(?:E\d|\d[AB]?)(\d{2})/i);
        let chCode = '00', chLabel = '溫習練習', secLabel = `${resLabel} · 溫習 ${mRev ? mRev[1] : sd}`, secSlug = `${slug}-rev-${(mRev ? mRev[1] : sd).toLowerCase()}`;
        let qPrefix = `${pfx}-${bk}${mRev ? 'R' + mRev[1] : sd}`;
        if (!mRev && mEx) {
          chCode = mEx[1];
          chLabel = CHAPTER_TITLES[bk]?.[chCode] || `第${parseInt(chCode, 10)}課`;
          secLabel = resLabel;
          secSlug = `ch${chCode}-${slug}`;
          qPrefix = `${pfx}-${bk}${chCode}`;
        }
        const qs = parseNumberedExercisePair(
          path.join(fullSub, qFile),
          ansFile ? path.join(fullSub, ansFile) : null,
          bk, chCode, secLabel, qPrefix, stats
        );
        if (qs.length) {
          const secId = `phy-cn-${bk.toLowerCase()}-${secSlug}`;
          const sec = getOrCreateSec(secId, secLabel, [bkLabel, chLabel, secLabel], qFile);
          sec.questions.push(...qs);
        }
      }
    }

    // 3. Writing Practice (文字作答訓練)
    const wrtCat = cats.find(c => c.includes('文字作答訓練'));
    if (wrtCat) {
      const wrtDir = path.join(bp, wrtCat);
      const files = fs.readdirSync(wrtDir).filter(f => /\.docx$/i.test(f)).sort();
      for (const f of files) {
        const mCh = f.match(/writing_[E\dAB]+-(\d+)/i);
        const rawIdx = mCh ? parseInt(mCh[1], 10) : 1;
        // For Book 3B chapters are 04..07 while writing files are 3B-4..3B-7 (or 1..4)
        const chKeys = Object.keys(CHAPTER_TITLES[bk] || {}).sort();
        const chCode = chKeys.find(k => parseInt(k, 10) === rawIdx) || chKeys[rawIdx - 1] || String(rawIdx).padStart(2, '0');
        const chLabel = CHAPTER_TITLES[bk]?.[chCode] || `第${parseInt(chCode, 10)}課`;
        const qPrefix = `PWT-${bk}${chCode}`;
        const qs = parseWritingFile(path.join(wrtDir, f), bk, chCode, qPrefix, stats);
        if (qs.length) {
          const secId = `phy-cn-${bk.toLowerCase()}-ch${chCode}-writing`;
          const sec = getOrCreateSec(secId, '文字作答訓練', [bkLabel, chLabel, '文字作答訓練'], f);
          sec.questions.push(...qs);
        }
      }
    }

    console.log(`Parsed Book ${bk} (${bkLabel})`);
  }

  // Convert queued WMF/EMF and WDP assets to crisp PNGs
  const wmfRes = runBatchWmfConvert();
  const wdpRes = runBatchWdpConvert();

  // Render any queued pure DrawingML/VML vector diagrams (chunked, resume-safe, accurate counts)
  let vecOk = 0, vecFail = 0, vecDoneDocs = 0;
  if (vectorTasksByDoc.size > 0) {
    const totalDocs = vectorTasksByDoc.size;
    console.log(`Rendering ${_vecCount} remaining vector diagrams from ${totalDocs} docx files...`);
    const CHUNK = 35;
    for (const [docPath, tasks] of vectorTasksByDoc.entries()) {
      vecDoneDocs++;
      const tagBase = path.basename(docPath, '.docx').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
      for (let i = 0; i < tasks.length; i += CHUNK) {
        const slice = tasks.slice(i, i + CHUNK);
        try {
          const res = renderVectorGraphicsFromDocx(
            docPath,
            slice.map(t => t.gXml),
            slice.map(t => t.outPng),
            `${tagBase}_${i}`
          );
          if (Array.isArray(res)) {
            for (const r of res) {
              if (r && r.ok) vecOk++;
              else vecFail++;
            }
          } else {
            vecOk += res?.ok || 0;
            vecFail += res?.fail || 0;
          }
        } catch (e) {
          vecFail += slice.length;
          console.warn(`  [VEC WARN] ${path.basename(docPath)} [${i}]: ${e.message.slice(0, 140)}`);
        }
      }
      if (vecDoneDocs % 10 === 0 || vecDoneDocs === totalDocs) {
        console.log(`  [VEC] ${vecDoneDocs}/${totalDocs} docs done (ok=${vecOk}, fail=${vecFail})`);
      }
    }
    console.log(`Vector done: ok=${vecOk}, fail=${vecFail}`);
  }

  // Filter out any image block whose PNG failed conversion (never leave broken links!)
  let strippedBrokenImgs = 0;
  const cleanBlocks = (arr) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const b of arr) {
      if (b._type === 'image') {
        const abs = path.join(ROOT, b.src);
        if (!fs.existsSync(abs) || fs.statSync(abs).size < 16) {
          strippedBrokenImgs++;
          continue;
        }
      }
      out.push(b);
    }
    return out;
  };

  // Deduplicate q.num globally across all sections, assign seq/seq_label
  const seenQKeys = new Set();
  const finalSections = [];
  let totalQuestions = 0;
  for (const sec of sections) {
    const validQs = [];
    for (const q of sec.questions) {
      // Ensure unique q.num within section
      let num = q.num;
      let suffix = 2;
      while (seenQKeys.has(`${sec.id}::Q${num}`)) {
        num = `${q.num}_${suffix++}`;
      }
      q.num = num;
      seenQKeys.add(`${sec.id}::Q${num}`);

      // Clean broken images from content / item_list
      q.data.content = cleanBlocks(q.data.content);
      for (const it of (q.data.exercise.item_list || [])) {
        it.text = cleanBlocks(it.text);
        it.answer = cleanBlocks(it.answer);
        it.analysis = cleanBlocks(it.analysis);
        for (const o of (it.options || [])) {
          o.text = cleanBlocks(o.text);
        }
      }
      const seq = validQs.length + 1;
      q.seq = seq;
      q.seq_label = `第${seq}题`;
      validQs.push(q);
    }
    if (validQs.length) {
      sec.questions = validQs;
      totalQuestions += validQs.length;
      finalSections.push(sec);
    }
  }

  // Sort sections cleanly by book order, chapter code, resource type
  const secTypeRank = (s) => {
    if (s.title.includes('試題庫 · 多項')) return 1;
    if (s.title.includes('試題庫 · 短')) return 2;
    if (s.title.includes('試題庫 · 長')) return 3;
    if (s.title.includes('試題庫 · 閱讀')) return 4;
    if (s.title.includes('基礎練習')) return 5;
    if (s.title.includes('進階練習')) return 6;
    if (s.title.includes('文字作答')) return 7;
    return 9;
  };
  finalSections.sort((a, b) => {
    const ba = BOOK_LABELS[a.id.split('-')[2]?.toUpperCase()] ? BOOK_ORDER.indexOf(a.id.split('-')[2].toUpperCase()) : 99;
    const bb = BOOK_LABELS[b.id.split('-')[2]?.toUpperCase()] ? BOOK_ORDER.indexOf(b.id.split('-')[2].toUpperCase()) : 99;
    if (ba !== bb) return ba - bb;
    if (a.chapterPath[1] !== b.chapterPath[1]) return a.chapterPath[1].localeCompare(b.chapterPath[1], 'zh-Hant');
    return secTypeRank(a) - secTypeRank(b);
  });

  // Register in data/taxonomy.json FIRST so we can assign exact leaf chapter node IDs back into tag[0].chapter_id
  const taxPath = path.join(ROOT, 'data/taxonomy.json');
  const tax = JSON.parse(fs.readFileSync(taxPath, 'utf8'));
  if (!tax.subjects.some(s => s.id === TAX_SUBJECT_ID)) {
    tax.subjects.push({
      id: TAX_SUBJECT_ID,
      code: 'dse_physics',
      name: 'DSE物理',
      englishName: 'HKDSE Physics',
      description: '香港中学文凭考试物理科（热和气体、力学、波动、电和磁、放射现象和核能、选修单元 E1–E4）',
      status: 'active',
      stages: [
        { id: 'S01', code: 'compulsory', name: '必修部分（第1–5冊）', active: true },
        { id: 'S02', code: 'elective', name: '选修部分（E1–E4）', active: true },
      ],
    });
  }

  let bookGroup = tax.chapters.find(c => c.id === TAX_BOOK_ID || c.code === BOOK_CODE);
  if (!bookGroup) {
    bookGroup = {
      id: TAX_BOOK_ID,
      subject_id: TAX_SUBJECT_ID,
      code: BOOK_CODE,
      name: BOOK_NAME,
      shortName: BOOK_NAME,
      children: [],
    };
    const demoIdx = tax.chapters.findIndex(c => c.code === 'DEMO-ALL-TYPES');
    if (demoIdx >= 0) tax.chapters.splice(demoIdx, 0, bookGroup);
    else tax.chapters.push(bookGroup);
  }

  let nextNodeId = TAX_EDITION_ID * 1000 + 100;
  const allocNode = (name, parentId, depth, pathArr, sectionId = null) => {
    const id = ++nextNodeId;
    const node = {
      id,
      code: `OXPAW-${id}`,
      name,
      shortName: name,
      parentId,
      depth,
      path: pathArr.slice(),
      questionCount: 0,
      children: [],
    };
    if (sectionId) node.sectionId = sectionId;
    return node;
  };

  const rootChildren = [];
  const secToNodeId = new Map();
  for (const sec of finalSections) {
    const cp = sec.chapterPath;
    let curList = rootChildren;
    let parentId = TAX_EDITION_ID;
    for (let d = 0; d < cp.length; d++) {
      const seg = cp[d];
      const isLeaf = d === cp.length - 1;
      let node = isLeaf ? null : curList.find(n => n.name === seg && !n.sectionId);
      if (!node) {
        node = allocNode(seg, parentId, d + 1, cp.slice(0, d + 1), isLeaf ? sec.id : null);
        curList.push(node);
      }
      if (isLeaf) secToNodeId.set(sec.id, node.id);
      parentId = node.id;
      curList = node.children;
    }
  }

  // Patch each question's tag[0].chapter_id to exact leaf chapter node ID
  for (const sec of finalSections) {
    const nid = secToNodeId.get(sec.id) || TAX_EDITION_ID;
    for (const q of sec.questions) {
      q.data.exercise.tag = [{ subject_id: MCP_SUBJECT_ID, chapter_id: [nid] }];
    }
  }

  // Write questions.json
  const dataset = {
    chapterTitle: `${BOOK_NAME} (${totalQuestions}题)`,
    bookCode: BOOK_CODE,
    totalQuestions,
    sections: finalSections,
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(dataset, null, 2) + '\n', 'utf8');

  // Update taxonomy.json and sync all counts & mappings
  const editionObj = {
    id: TAX_EDITION_ID,
    code: `${BOOK_CODE}-ALL`,
    name: `${BOOK_NAME} (${totalQuestions}题)`,
    shortName: `${BOOK_NAME} (${totalQuestions}题)`,
    sourceFile: `${BOOK_DIR_REL}`,
    questionCount: totalQuestions,
    children: rootChildren,
  };
  const eIdx = bookGroup.children.findIndex(e => e.id === TAX_EDITION_ID);
  if (eIdx >= 0) bookGroup.children[eIdx] = editionObj;
  else bookGroup.children.push(editionObj);
  fs.writeFileSync(taxPath, JSON.stringify(tax, null, 2) + '\n', 'utf8');

  const syncStats = syncAllBooksInTaxonomy(ROOT);

  // Clean temp dir
  try { fs.rmSync(tmpMediaDir, { recursive: true, force: true }); } catch {}

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log('\n=== OXFORD PHYSICS (CHINESE) EXTRACTION COMPLETE ===');
  console.log(`Total questions: ${totalQuestions} | Sections: ${finalSections.length} | Unique images saved: ${savedAssets.size} | Elapsed: ${elapsed}s`);
  console.log('Breakdown:', {
    qbMcOk: stats.qbMcOk, qbMcFallback: stats.qbMcFallback,
    qbSaOk: stats.qbSaOk, qbEmptySkipped: stats.qbEmptySkipped,
    exMcOk: stats.exMcOk, exMcFallback: stats.exMcFallback,
    exSaOk: stats.exSaOk, writingOk: stats.writingOk,
    wmfOk: wmfRes.ok, wmfFail: wmfRes.fail,
    wdpOk: wdpRes.ok, wdpFail: wdpRes.fail,
    vecOk, vecFail, strippedBrokenImgs,
  });
  if (stats.fallbackCodes.length) {
    console.log(`MC fallback samples (${stats.fallbackCodes.length} total):`, stats.fallbackCodes.slice(0, 15));
  }
  console.log('Taxonomy stats:', JSON.stringify(syncStats));
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
