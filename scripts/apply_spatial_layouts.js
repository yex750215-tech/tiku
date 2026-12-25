'use strict';
/**
 * 威学题库 v4 — 空间布局元数据回填与「原卷 vs 题库」图数一致性审计 (apply_spatial_layouts.js)
 *
 * 读取 scratch/spatial_cache/<1A|1B>/*.spatial.json：
 *   1. 对匹配到的每一道题写入原卷保真 q.layout 元数据
 *      (mode: 'figure-right', figScope, figWidthPct, figureLayout, optionCols, imageWidthsPt, sourceDoc, sourcePage, cropNorm)
 *   2. 逐题对比 Word COM 真实图数 (expectedFigCount) vs questions.json 实际图数 (actualImgs)
 *   3. 输出完整差异清单供精准 PDF 裁剪修复与双栏对比检查！
 */

const fs = require('fs');
const path = require('path');
const { solveSpatialQuestions } = require('./lib/spatial_layout_solver.js');

const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(ROOT, 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）');
const DEFAULT_CACHE = 'C:/Users/张俊加/.dsh/agy-accounts/acc_1797245287227_sjx7x/.gemini/antigravity-cli/brain/42cfbc76-7db5-4d80-8632-bdd39764bcaa/scratch/spatial_cache';

function matchSpatialFile(sec, cacheDir) {
  const secId = sec.id || '';
  const files = fs.readdirSync(cacheDir).filter(f => f.endsWith('.spatial.json'));
  const find = (re) => files.find(f => re.test(f)) || null;

  let m = secId.match(/^addrev-([123][ab]\d{2})/i);
  if (m) return find(new RegExp(`^Add_Rev_${m[1]}_e(-\\d+)?\\.spatial\\.json$`, 'i'));

  m = secId.match(/^chal-([123][ab]\d{2})/i);
  if (m) return find(new RegExp(`^Challenging_${m[1]}_e(-\\d+)?\\.spatial\\.json$`, 'i'));

  m = secId.match(/^tsa-([123][ab]\d{2})/i);
  if (m) return find(new RegExp(`^${m[1]}_TSA_e(-\\d+)?\\.spatial\\.json$`, 'i'));

  m = secId.match(/^ws-(basic|enhanced)-([123][ab])(\d{2})-(\d+[a-z]?)/i);
  if (m) {
    const kind = m[1].toLowerCase() === 'basic' ? 'BasicWS' : 'EnhancedWS';
    const part = /^\d$/.test(m[4]) ? '0' + m[4] : m[4].replace(/^(\d)([a-z])$/i, (_, d, l) => '0' + d + l.toUpperCase());
    return find(new RegExp(`^${kind}_${m[2]}${m[3]}_${part}e\\.spatial\\.json$`, 'i'));
  }

  m = secId.match(/^cak-([123][ab])(\d{2})-section-(\d+)-quiz/i);
  if (m) return find(new RegExp(`^${m[1]}${m[2]}[_ ]Section[_ ]${m[3]}[_ ]Quiz[_ ]E\\.spatial\\.json$`, 'i'));

  m = secId.match(/^cak-([123][ab])(\d{2})-test/i);
  if (m) return find(new RegExp(`^${m[1]}${m[2]}[_ ]Test[_ ]E\\.spatial\\.json$`, 'i'));

  m = secId.match(/^cak-([123][ab])-(first-term|final)-(?:exam-)?(paperi|paperii|extrai|extraii)-?(202[123])?/i);
  if (m) {
    const term = m[2].includes('first') ? 'First[_ ]Term(?:[_ ]Exam)?' : 'Final(?:[_ ]Exam)?';
    const pap = m[3].toLowerCase() === 'paperii' ? 'PaperII' : m[3].toLowerCase() === 'paperi' ? 'PaperI' : m[3].toLowerCase() === 'extraii' ? 'ExtraII' : 'ExtraI';
    const yr = m[4] ? `_${m[4]}` : '';
    return find(new RegExp(`^${m[1]}[_ ]${term}_${pap}${yr}_E\\.spatial\\.json$`, 'i'));
  }
  return null;
}

function getDefaultPart(secId) {
  if (/^addrev-/i.test(secId)) return 'L1';
  if (/^tsa-/i.test(secId)) return 'A';
  if (/-mc$/i.test(secId)) return 'MC';
  return 'MAIN';
}

function getQuestionPartAndNum(secId, qNum) {
  const mN = String(qNum).match(/(\d+)$/);
  const n = mN ? parseInt(mN[1], 10) : null;
  if (/-l1$/i.test(secId)) return { part: 'L1', n };
  if (/-l2$/i.test(secId)) return { part: 'L2', n };
  if (/-mc$/i.test(secId)) return { part: 'MC', n };
  if (/-a$/i.test(secId)) return { part: 'A', n };
  if (/-b$/i.test(secId)) return { part: 'B', n };
  if (/-c$/i.test(secId)) return { part: 'C', n };
  return { part: 'MAIN', n };
}

function processBook(bookName, cacheRoot, dryRun) {
  const bc = bookName.replace(/^Book_/i, '').toUpperCase();
  const cacheDir = path.join(cacheRoot, bc);
  if (!fs.existsSync(cacheDir)) {
    console.log(`[${bookName}] no cache dir ${cacheDir}`);
    return;
  }
  const dsPath = path.join(BASE, bookName, 'questions.json');
  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf8'));
  const solvedCache = new Map();

  let matchedQs = 0, figRight = 0, rowGrid = 0, optColsApplied = 0;
  const mismatches = [];

  for (const sec of ds.sections) {
    const sf = matchSpatialFile(sec, cacheDir);
    if (!sf) continue;
    const spPath = path.join(cacheDir, sf);
    if (!solvedCache.has(spPath)) {
      const sp = JSON.parse(fs.readFileSync(spPath, 'utf8').replace(/^\uFEFF/, ''));
      solvedCache.set(spPath, solveSpatialQuestions(sp, { defaultPart: getDefaultPart(sec.id) }));
    }
    const { solved } = solvedCache.get(spPath);
    for (const q of sec.questions) {
      const { part, n } = getQuestionPartAndNum(sec.id, q.num);
      if (n == null) continue;
      // Try exact part match, fallback to MAIN / A / B / L1
      const entry = solved.get(`${part}::${n}`)
        || solved.get(`MAIN::${n}`)
        || solved.get(`A::${n}`)
        || solved.get(`B::${n}`)
        || (part === 'C' ? solved.get(`MAIN::${n}`) : null)
        || (part === 'MC' ? solved.get(`MC::${n}`) : null)
        || [...solved.values()].find(v => v.qNum === n && (part === 'MAIN' || v.partCode === part));
      if (!entry) continue;
      matchedQs++;
      // Merge cleanly so explicit surgical layout overrides (e.g. figureLayout:'row' on 1B09D038 or custom PDF-crop mode) are preserved!
      const prev = q.layout || {};
      q.layout = {
        ...prev,
        ...entry.layout,
        mode: entry.layout.mode || prev.mode,
        figScope: entry.layout.figScope || prev.figScope,
        figWidthPct: entry.layout.figWidthPct || prev.figWidthPct,
        figureLayout: prev.figureLayout || entry.layout.figureLayout,
        optionCols: prev.optionCols || entry.layout.optionCols,
      };
      if (q.layout.mode === 'figure-right') figRight++;
      if (q.layout.figureLayout === 'row' || q.layout.figureLayout === 'grid-2') rowGrid++;
      if (q.layout.optionCols === 2 || q.layout.optionCols === 4) optColsApplied++;

      const it = q.data?.exercise?.item_list?.[0];
      const stemImgs = (it?.text || []).filter(b => b._type === 'image').length;
      const optImgs = (it?.options || []).reduce((a, o) => a + (o.text || []).filter(b => b._type === 'image').length, 0);
      const totalImgs = stemImgs + optImgs;
      if (entry.expectedFigCount !== totalImgs) {
        mismatches.push({
          q: q.num, sec: sec.id, doc: entry.layout.sourceDoc, pg: entry.page,
          expected: entry.expectedFigCount, gotStem: stemImgs, gotOpt: optImgs,
        });
      }
    }
  }

  console.log(`\n[${bookName}] ${dryRun ? 'DRY-RUN' : 'APPLIED'} | spatialDocs=${solvedCache.size} | matchedQs=${matchedQs} | figureRight=${figRight} | rowGrid=${rowGrid} | optCols=${optColsApplied} | figCountMismatches=${mismatches.length}`);
  if (mismatches.length) {
    for (const mm of mismatches.slice(0, 35)) {
      console.log(`  MISMATCH ${mm.q.padEnd(15)} (${mm.doc} p.${mm.pg}) expected=${mm.expected} gotStem=${mm.gotStem} gotOpt=${mm.gotOpt}`);
    }
    if (mismatches.length > 35) console.log(`  ... and ${mismatches.length - 35} more`);
  }
  if (!dryRun) {
    fs.writeFileSync(dsPath, JSON.stringify(ds, null, 2) + '\n', 'utf8');
  }
  return mismatches;
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const outIdx = args.indexOf('--cache');
const cacheRoot = outIdx >= 0 ? args[outIdx + 1] : DEFAULT_CACHE;
const bookIdx = args.indexOf('--book');
const bookTargets = bookIdx >= 0
  ? args[bookIdx + 1].split(',').map(b => b.trim().startsWith('Book_') ? b.trim() : `Book_${b.trim().toUpperCase()}`)
  : fs.readdirSync(BASE).filter(d => /^Book_[123][AB]$/i.test(d) && fs.existsSync(path.join(BASE, d, 'questions.json'))).sort();
const report = {};
for (const b of bookTargets) {
  report[b] = processBook(b, cacheRoot, dryRun) || [];
}
const reportPath = path.join(cacheRoot, 'spatial_parity_report.json');
fs.mkdirSync(cacheRoot, { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
console.log(`Saved spatial parity report -> ${reportPath}`);
