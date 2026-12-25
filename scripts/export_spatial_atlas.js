'use strict';
/**
 * 威学题库 v4 — 批量导出 Word COM 空间坐标图谱 + PDF 原卷参考页 (export_spatial_atlas.js)
 *
 * 用法:
 *   node scripts/export_spatial_atlas.js --book 1B --docs Add_Rev_1B11_e.docx,1B11_Test_E.docx
 *   node scripts/export_spatial_atlas.js --book 1A --group ADDREV
 *   node scripts/export_spatial_atlas.js --book 1B --group PRIORITY   # 所有 QA v4 异常涉及文档 + AddRev
 */

const fs = require('fs');
const path = require('path');
const { batchExtractSpatial } = require('./lib/spatial_engine.js');

const ROOT = path.resolve(__dirname, '..');
const LIB = path.join(ROOT, '题目/DSE/必修数学/培生 初中數學與生活【教师资源 英文版】');

const DEFAULT_CACHE_ROOT = 'C:/Users/张俊加/.dsh/agy-accounts/acc_1797245287227_sjx7x/.gemini/antigravity-cli/brain/42cfbc76-7db5-4d80-8632-bdd39764bcaa/scratch/spatial_cache';

const PRIORITY_DOCS = {
  '1A': [
    'Add_Rev_1A03_e.docx', 'Add_Rev_1A05_e.docx', 'Add_Rev_1A06_e.docx',
    '1A04_Section 1 Quiz_E.docx', '1A04_Section 2 Quiz_E.docx',
    '1A05_Section 1 Quiz_E.docx', '1A05_Test_E.docx',
    '1A06_Section 2 Quiz_E.docx', '1A06_Section 3 Quiz_E.docx',
    '1A_First Term Exam_PaperII_E.docx', '1A_First Term Exam_PaperII_2021_E.docx',
    '1A_First Term Exam_PaperII_2022_E.docx', '1A_First Term Exam_PaperII_2023_E.docx',
    'BasicWS_1A05_01e.docx', 'BasicWS_1A05_02e.docx', 'BasicWS_1A05_04e.docx',
    'EnhancedWS_1A05_01e.docx', 'EnhancedWS_1A05_02e.docx', 'EnhancedWS_1A05_04e.docx',
    'BasicWS_1A06_03e.docx', 'EnhancedWS_1A06_02Ae.docx',
  ],
  '1B': [
    'Add_Rev_1B11_e.docx', 'Add_Rev_1B12_e.docx',
    'Challenging_1B09_e.docx', 'Challenging_1B10_e.docx', 'Challenging_1B11_e.docx',
    '1B11_Section 1 Quiz_E.docx', '1B11_Section 2 Quiz_E.docx', '1B11_Section 3 Quiz_E.docx',
    '1B11_Test_E.docx', '1B12_Section 3 Quiz_E.docx',
    '1B_Final Exam_PaperII_2021_E.docx', '1B_Final Exam_PaperII_2022_E.docx',
    '1B_Final Exam_PaperII_2023_E.docx',
    'BasicWS_1B09_01e.docx', 'BasicWS_1B09_02Be.docx',
    'BasicWS_1B11_03e.docx', 'BasicWS_1B12_03e.docx',
    'EnhancedWS_1B11_03e.docx',
    '1B12_TSA_e.docx',
  ],
};

function listDocxRecursive(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) listDocxRecursive(p, out);
    else if (ent.isFile() && /\.docx$/i.test(ent.name) && !ent.name.startsWith('~$') && !/_TE_/i.test(ent.name)) out.push(p);
  }
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const getArg = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
  const book = (getArg('--book') || '').toUpperCase();
  const group = (getArg('--group') || 'PRIORITY').toUpperCase();
  const docsArg = getArg('--docs');
  const cacheRoot = getArg('--out') || DEFAULT_CACHE_ROOT;
  const noPages = args.includes('--no-pages');
  const force = args.includes('--force');

  if (!book) {
    console.error('Usage: node scripts/export_spatial_atlas.js --book <1A|1B|2A|2B|3A|3B> [--group PRIORITY|ADDREV|CHAL|TSA|CAK|WS|ALL] [--docs a.docx,b.docx] [--no-pages] [--force]');
    process.exit(1);
  }
  const bookDir = path.join(LIB, `培生 初中數學與生活【教师资源 英文版】${book}`);
  const allDocx = listDocxRecursive(bookDir).filter(p => !/(_Ans_|_Sol_|_SOL_|_Marking|\[Guide\]|\[TE\]|Lesson Worksheets|Full Solutions)/i.test(p));

  let selected = [];
  if (docsArg) {
    const wanted = new Set(docsArg.split(',').map(s => s.trim().toLowerCase()));
    selected = allDocx.filter(p => wanted.has(path.basename(p).toLowerCase()));
  } else if (group === 'PRIORITY') {
    const wanted = new Set((PRIORITY_DOCS[book] || []).map(s => s.toLowerCase()));
    selected = allDocx.filter(p => wanted.has(path.basename(p).toLowerCase()));
  } else if (group === 'ADDREV') {
    selected = allDocx.filter(p => /Additional Revision Exercises/i.test(p));
  } else if (group === 'CHAL') {
    selected = allDocx.filter(p => /Challenging Exercises/i.test(p));
  } else if (group === 'TSA') {
    selected = allDocx.filter(p => /TSA-type Questions/i.test(p));
  } else if (group === 'CAK') {
    selected = allDocx.filter(p => /Continuous Assessment Kit/i.test(p));
  } else if (group === 'WS') {
    selected = allDocx.filter(p => /Basic and Enhanced Worksheets/i.test(p));
  } else if (group === 'ALL') {
    selected = allDocx;
  }

  const bookCache = path.join(cacheRoot, book);
  fs.mkdirSync(bookCache, { recursive: true });
  const jobs = selected.map(docxPath => {
    const base = path.basename(docxPath, '.docx').replace(/[^A-Za-z0-9._-]+/g, '_');
    return {
      docxPath,
      spatialOut: path.join(bookCache, `${base}.spatial.json`),
      pagesDir: path.join(bookCache, `pages_${base}`),
      renderPages: !noPages,
      destWidth: 1654,
    };
  });

  console.log(`Exporting spatial atlas for Book ${book} (group=${group}, docs=${jobs.length}, renderPages=${!noPages})...`);
  // Chunk into batches of 10 so Word COM never balloons memory
  let ok = 0, fail = 0, proc = 0;
  for (let i = 0; i < jobs.length; i += 10) {
    const chunk = jobs.slice(i, i + 10);
    const res = batchExtractSpatial(chunk, { force });
    proc += res.processed; ok += res.ok; fail += res.fail;
    console.log(`  Batch ${Math.floor(i / 10) + 1}/${Math.ceil(jobs.length / 10)}: processed=${res.processed} ok=${res.ok} fail=${res.fail}`);
    for (const r of res.results || []) {
      if (!r.ok) console.warn(`    [FAIL] ${r.docx}: ${r.err}`);
    }
  }
  console.log(`DONE Book ${book}: processed=${proc}, ok=${ok}, fail=${fail}, cache=${bookCache}`);
}

main();
