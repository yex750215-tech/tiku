'use strict';
/**
 * 威学题库 — 统一全书/单章「逐题爬取 + 逐题验收」主入口 (extract_book.js)
 *
 * 彻底取代旧版散落在临时目录里的 6 套重复脚本，实现全系列 1A/1B/2A/2B/3A/3B 一键离线高精度抽取与逐题验收！
 *
 * 完整流水线（每道题抽取完立即过 26 项硬门禁 + 真实前端 math-render.js 实测）：
 *   1. 自动扫描指定书目的源 .docx 目录并读取各章官方英文标题
 *   2. 按章节逐一调用 scripts/lib/doc_extractors.js（QBW / AddRev / Challenging / TSA / WS / CAK）
 *   3. 自动渲染纯 DrawingML/VML 矢量图、复合标注图、数学数据表 2x PNG 及复杂 2D 公式截图
 *   4. 逐题执行 normalizeQuestion + verifyQuestion，输出逐题审计台账 (extraction_ledger.json)
 *   5. 合并全书 questions.json -> 自动同步 data/taxonomy.json -> 调用 tiku.exe validate -> 调用 qa_check.js --strict
 *
 * 用法示例:
 *   node scripts/extract_book.js --book 2A --folder AddRev --chapter 01   # 单章逐题爬取与验收
 *   node scripts/extract_book.js --book 2A --folder QBW --chapter 01      # 单章 QBW 爬取与验收
 *   node scripts/extract_book.js --book 2A                                # 整册全目录爬取 + 合并 + 入库 + QA v3
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { openDocx } = require('./lib/ooxml.js');
const { extractQbwChapter, extractNumberedExercise } = require('./lib/doc_extractors.js');
const { upsertBookInTaxonomy } = require('./lib/taxonomy_sync.js');

const ROOT = path.resolve(__dirname, '..');
const LIB = path.join(ROOT, '题目/DSE/必修数学/培生 初中數學與生活【教师资源 英文版】');
const BASE_REL = 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）';

const BOOK_REGISTRY = {
  '1A': { bookId: 11, editionId: 111, code: 'DSE-PEARSON-MIA-1A', editionCode: 'PILOT', nodePrefix: 'P1A', name: '培生 初中數學與生活【教师资源 英文版】1A' },
  '1B': { bookId: 12, editionId: 121, code: 'DSE-PEARSON-MIA-1B', editionCode: 'P1B',   nodePrefix: 'P1B', name: '培生 初中數學與生活【教师资源 英文版】1B' },
  '2A': { bookId: 13, editionId: 131, code: 'DSE-PEARSON-MIA-2A', editionCode: 'P2A',   nodePrefix: 'P2A', name: '培生 初中數學與生活【教师资源 英文版】2A' },
  '2B': { bookId: 14, editionId: 141, code: 'DSE-PEARSON-MIA-2B', editionCode: 'P2B',   nodePrefix: 'P2B', name: '培生 初中數學與生活【教师资源 英文版】2B' },
  '3A': { bookId: 15, editionId: 151, code: 'DSE-PEARSON-MIA-3A', editionCode: 'P3A',   nodePrefix: 'P3A', name: '培生 初中數學與生活【教师资源 英文版】3A' },
  '3B': { bookId: 16, editionId: 161, code: 'DSE-PEARSON-MIA-3B', editionCode: 'P3B',   nodePrefix: 'P3B', name: '培生 初中數學與生活【教师资源 英文版】3B' },
};

function readChapterTitleFast(qbwDocxPath, fallback) {
  try {
    const d = openDocx(qbwDocxPath);
    const head = d.xml.slice(0, 24000).replace(/<mc:Fallback[\s\S]*?<\/mc:Fallback>/g, '');
    const paras = [...head.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)]
      .map(m => [...m[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(x => x[1]).join('').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    for (const p of paras.slice(0, 6)) {
      const m = p.match(/^Chapter\s+\d+\s+(.+)$/i);
      if (m) return m[1].trim();
    }
  } catch {}
  return fallback;
}

function listDocx(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.docx$/i.test(e.name) && !e.name.startsWith('~$') && !/_TE_/i.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const bookCode = (getArg('--book') || '').toUpperCase();
  if (!BOOK_REGISTRY[bookCode]) {
    console.error('Usage: node scripts/extract_book.js --book <1A|1B|2A|2B|3A|3B> [--folder QBW|AddRev|Challenging|TSA|WS|CAK] [--chapter 01] [--skip-vectors] [--no-merge]');
    process.exit(1);
  }
  const folderFilter = (getArg('--folder') || 'ALL').toUpperCase();
  const chapterFilter = getArg('--chapter') ? getArg('--chapter').padStart(2, '0') : null;
  const skipVectors = args.includes('--skip-vectors');
  const noMerge = args.includes('--no-merge');
  const outLedgerPath = getArg('--ledger');

  const meta = BOOK_REGISTRY[bookCode];
  const srcRoot = path.join(LIB, `培生 初中數學與生活【教师资源 英文版】${bookCode}`);
  const bookRel = `${BASE_REL}/Book_${bookCode}`;
  const bookOutDir = path.join(ROOT, bookRel);
  fs.mkdirSync(bookOutDir, { recursive: true });

  // Discover official chapter titles from Question Bank Word Files
  const qbwFiles = listDocx(path.join(srcRoot, 'Question Bank Word Files'));
  const chapterMap = new Map(); // '01' -> { chPad, title, qsDocx, solDocx }
  for (const f of qbwFiles) {
    const m = path.basename(f).match(new RegExp(`^QBW_${bookCode}Ch(\\d{2})_Qs_ENG\\.docx$`, 'i'));
    if (!m) continue;
    const chPad = m[1];
    const solDocx = qbwFiles.find(x => new RegExp(`^QBW_${bookCode}Ch${chPad}_SOL_ENG(-\\d+)?\\.docx$`, 'i').test(path.basename(x))) || null;
    const title = readChapterTitleFast(f, `Chapter ${parseInt(chPad, 10)}`);
    chapterMap.set(chPad, { chPad, title, qsDocx: f, solDocx });
  }
  const chapters = [...chapterMap.keys()].sort().filter(c => !chapterFilter || c === chapterFilter);
  console.log(`\n========== EXTRACT BOOK ${bookCode} (folder=${folderFilter}, chapters=${chapters.join(',')}, vectors=${!skipVectors}) ==========`);

  const allSections = [];
  const allLedger = [];
  let totalPass = 0, totalWarn = 0, totalFail = 0;

  const recordResult = (label, res) => {
    allSections.push(...res.sections);
    allLedger.push(...res.verSummary.ledger);
    totalPass += res.verSummary.pass;
    totalWarn += res.verSummary.warn;
    totalFail += res.verSummary.fail;
    const qCnt = res.sections.reduce((s, x) => s + x.questions.length, 0);
    console.log(`  [DONE] ${label.padEnd(32)} Qs=${String(qCnt).padStart(3)} | PASS=${res.verSummary.pass} WARN=${res.verSummary.warn} FAIL=${res.verSummary.fail} | media=${JSON.stringify(res.mediaStats)}`);
  };

  // 1. Additional Revision Exercises
  if (folderFilter === 'ALL' || folderFilter === 'ADDREV') {
    const files = listDocx(path.join(srcRoot, 'Additional Revision Exercises'));
    for (const ch of chapters) {
      const qs = files.find(f => new RegExp(`^Add_Rev_${bookCode}${ch}_e(-\\d+)?\\.docx$`, 'i').test(path.basename(f)));
      if (!qs) continue;
      const ans = files.find(f => new RegExp(`^Add_Rev_${bookCode}${ch}_Ans_e(-\\d+)?\\.docx$`, 'i').test(path.basename(f)));
      const sol = files.find(f => new RegExp(`^Add_Rev_${bookCode}${ch}_Sol_e(-\\d+)?\\.docx$`, 'i').test(path.basename(f)));
      const chTitle = chapterMap.get(ch)?.title || `Chapter ${parseInt(ch, 10)}`;
      const res = await extractNumberedExercise({
        bookCode,
        folder: 'Additional Revision Exercises',
        chapterLabel: `${bookCode}${ch} ${chTitle}`,
        secPrefix: `addrev-${bookCode.toLowerCase()}${ch}`,
        qPrefix: `AR${bookCode}${ch}`,
        qsDocx: qs, ansDocx: ans, solDocx: sol,
        bookRel, outSubDir: `AddRev_${bookCode}${ch}`,
        tag: `ar${bookCode.toLowerCase()}${ch}`,
        skipVectors,
      });
      recordResult(`AddRev_${bookCode}${ch}`, res);
    }
  }

  // 2. Challenging Exercises
  if (folderFilter === 'ALL' || folderFilter === 'CHALLENGING') {
    const files = listDocx(path.join(srcRoot, 'Challenging Exercises'));
    for (const ch of chapters) {
      const qs = files.find(f => new RegExp(`^Challenging_${bookCode}${ch}_e(-\\d+)?\\.docx$`, 'i').test(path.basename(f)));
      if (!qs) continue;
      const sol = files.find(f => new RegExp(`^Challenging_${bookCode}${ch}_Sol_e(-\\d+)?\\.docx$`, 'i').test(path.basename(f)));
      const chTitle = chapterMap.get(ch)?.title || `Chapter ${parseInt(ch, 10)}`;
      const res = await extractNumberedExercise({
        bookCode,
        folder: 'Challenging Exercises',
        chapterLabel: `${bookCode}${ch} ${chTitle}`,
        secPrefix: `chal-${bookCode.toLowerCase()}${ch}`,
        qPrefix: `CH${bookCode}${ch}`,
        qsDocx: qs, ansDocx: null, solDocx: sol,
        bookRel, outSubDir: `Challenging_${bookCode}${ch}`,
        tag: `chal${bookCode.toLowerCase()}${ch}`,
        skipVectors,
      });
      recordResult(`Challenging_${bookCode}${ch}`, res);
    }
  }

  // 3. TSA-type Questions
  if (folderFilter === 'ALL' || folderFilter === 'TSA') {
    const files = listDocx(path.join(srcRoot, 'TSA-type Questions'));
    for (const ch of chapters) {
      const qs = files.find(f => new RegExp(`^${bookCode}${ch}_TSA_e(-\\d+)?\\.docx$`, 'i').test(path.basename(f)));
      if (!qs) continue;
      const chTitle = chapterMap.get(ch)?.title || `Chapter ${parseInt(ch, 10)}`;
      const res = await extractNumberedExercise({
        bookCode,
        folder: 'TSA-type Questions',
        chapterLabel: `${bookCode}${ch} ${chTitle}`,
        secPrefix: `tsa-${bookCode.toLowerCase()}${ch}`,
        qPrefix: `TSA${bookCode}${ch}`,
        qsDocx: qs, ansDocx: null, solDocx: null,
        bookRel, outSubDir: `TSA_${bookCode}${ch}`,
        tag: `tsa${bookCode.toLowerCase()}${ch}`,
        skipVectors, isTsa: true,
      });
      recordResult(`TSA_${bookCode}${ch}`, res);
    }
  }

  // 4. Basic and Enhanced Worksheets (splits shared _Sol_e / _Ans_e by worksheet sub-header e.g. "Basic Worksheet 1.2")
  if (folderFilter === 'ALL' || folderFilter === 'WS') {
    const files = listDocx(path.join(srcRoot, 'Basic and Enhanced Worksheets'));
    for (const kind of ['BasicWS', 'EnhancedWS']) {
      const folderName = kind === 'BasicWS' ? 'Basic Worksheets' : 'Enhanced Worksheets';
      const prefixTag = kind === 'BasicWS' ? 'BWS' : 'EWS';
      const secKind = kind === 'BasicWS' ? 'basic' : 'enhanced';
      for (const ch of chapters) {
        const wsQs = files.filter(f => new RegExp(`^${kind}_${bookCode}${ch}_(\\d+[A-Z]?)e\\.docx$`, 'i').test(path.basename(f)));
        if (!wsQs.length) continue;
        const solDoc = files.find(f => new RegExp(`^${kind}_${bookCode}${ch}_Sol_e\\.docx$`, 'i').test(path.basename(f))) || null;
        const ansDoc = files.find(f => new RegExp(`^${kind}_${bookCode}${ch}_Ans_e\\.docx$`, 'i').test(path.basename(f))) || null;
        const chTitle = chapterMap.get(ch)?.title || `Chapter ${parseInt(ch, 10)}`;
        for (const qFile of wsQs) {
          const pm = path.basename(qFile).match(new RegExp(`^${kind}_${bookCode}${ch}_(\\d+[A-Z]?)e\\.docx$`, 'i'));
          const partRaw = pm[1].replace(/^0+/, '') || '0';
          const res = await extractNumberedExercise({
            bookCode,
            folder: folderName,
            chapterLabel: `${bookCode}${ch} ${chTitle} — WS ${parseInt(ch, 10)}.${partRaw}`,
            secPrefix: `ws-${secKind}-${bookCode.toLowerCase()}${ch}-${partRaw.toLowerCase()}`,
            qPrefix: `${prefixTag}${bookCode}${ch}-${partRaw}`,
            qsDocx: qFile, ansDocx: ansDoc, solDocx: solDoc,
            bookRel, outSubDir: `WS_${bookCode}`,
            tag: `${prefixTag}${ch}_${partRaw}`,
            skipVectors, isWorksheet: true,
            wsPartCode: `${parseInt(ch, 10)}.${partRaw}`,
          });
          recordResult(`${prefixTag}${bookCode}${ch}-${partRaw}`, res);
        }
      }
    }
  }

  // 5. Continuous Assessment Kit (Quizzes, Tests, Term/Final Exams)
  if (folderFilter === 'ALL' || folderFilter === 'CAK') {
    const files = listDocx(path.join(srcRoot, 'Continuous Assessment Kit'));
    const qFiles = files.filter(f => !/_Marking\.docx$/i.test(path.basename(f)));
    for (const qFile of qFiles) {
      const base = path.basename(qFile, '.docx');
      const mCh = base.match(new RegExp(`^${bookCode}(\\d{2})_`, 'i'));
      if (chapterFilter && (!mCh || mCh[1] !== chapterFilter)) continue;
      const markFile = files.find(f => {
        const mb = path.basename(f, '.docx').toLowerCase();
        const bl = base.toLowerCase();
        return mb === `${bl}_marking` || mb === `${bl.replace(/\b(first|second|final) term_/i, '$1 term exam_')}_marking`;
      }) || null;
      const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      let qPrefix = base.replace(/[^A-Za-z0-9]/g, '').slice(0, 12).toUpperCase();
      const mqz = base.match(new RegExp(`^${bookCode}(\\d{2})_Section[_\\s]+(\\d+)[_\\s]+Quiz`, 'i'));
      const mts = base.match(new RegExp(`^${bookCode}(\\d{2})_Test`, 'i'));
      if (mqz) qPrefix = `QZ${bookCode}${mqz[1]}S${mqz[2]}`;
      else if (mts) qPrefix = `TS${bookCode}${mts[1]}`;
      else {
        const my = base.match(/(20\d{2})/);
        const yr = my ? my[1] : '2020';
        const term = /first\s*term/i.test(base) ? 'FT' : (/second\s*term/i.test(base) ? 'ST' : (/final/i.test(base) ? 'FN' : 'EX'));
        const kind = /extra[\s_]*ii/i.test(base) ? 'EII'
          : (/extra[\s_]*i\b/i.test(base) ? 'EI'
            : (/paper[\s_]*ii/i.test(base) ? 'PII'
              : (/paper[\s_]*i\b/i.test(base) ? 'PI' : base.replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase())));
        qPrefix = `${term}${bookCode}${yr}${kind}`;
      }
      const res = await extractNumberedExercise({
        bookCode,
        folder: 'Continuous Assessment Kit',
        chapterLabel: base.replace(/_/g, ' '),
        secPrefix: `cak-${slug}`,
        qPrefix,
        qsDocx: qFile, ansDocx: markFile, solDocx: null,
        bookRel, outSubDir: `CAK_${bookCode}`,
        tag: qPrefix,
        skipVectors, isCak: true,
      });
      recordResult(`CAK:${qPrefix}`, res);
    }
  }

  // 6. Question Bank Word Files
  if (folderFilter === 'ALL' || folderFilter === 'QBW') {
    for (const ch of chapters) {
      const info = chapterMap.get(ch);
      if (!info) continue;
      const res = await extractQbwChapter({
        bookCode, chPad: ch, chTitle: info.title,
        qsDocx: info.qsDocx, solDocx: info.solDocx,
        bookRel, skipVectors,
      });
      recordResult(`Chapter_${ch}_QBW`, res);
    }
  }

  console.log(`\n========== PER-QUESTION EXTRACTION VERDICT (${bookCode}) ==========`);
  console.log(`Total Sections: ${allSections.length} | Total Questions: ${allLedger.length} | PASS=${totalPass} | WARN=${totalWarn} | FAIL=${totalFail}`);

  if (outLedgerPath) {
    fs.mkdirSync(path.dirname(outLedgerPath), { recursive: true });
    fs.writeFileSync(outLedgerPath, JSON.stringify({ bookCode, generatedAt: new Date().toISOString(), summary: { totalPass, totalWarn, totalFail }, ledger: allLedger }, null, 2), 'utf8');
    console.log(`Saved per-question extraction ledger -> ${outLedgerPath}`);
  }

  // Write merged dataset if full-book run (not --no-merge and folderFilter=ALL and no chapterFilter)
  if (!noMerge && folderFilter === 'ALL' && !chapterFilter && allSections.length > 0) {
    let sc = 0, sa = 0;
    for (const s of allSections) for (const q of s.questions) { if (q.data.type === 'single_choice') sc++; else sa++; }
    const merged = {
      schemaVersion: '1.0',
      bookCode: meta.code,
      bookTitle: meta.name,
      totalQuestions: sc + sa,
      stats: { totalQuestions: sc + sa, single_choice: sc, short_answer: sa },
      sections: allSections,
    };
    const mergedPath = path.join(bookOutDir, 'questions.json');
    fs.writeFileSync(mergedPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    console.log(`Wrote merged Book_${bookCode}/questions.json (${sc + sa} Qs)`);

    const taxStats = upsertBookInTaxonomy({ ...meta, sourceFileRel: bookRel }, merged, ROOT);
    console.log('Updated taxonomy.json:', JSON.stringify(taxStats));

    if (!args.includes('--skip-validate')) {
      // Automatically run tiku.exe validate + qa_check.js --strict on the extracted book!
      execFileSync(path.join(ROOT, 'tiku.exe'), ['validate'], { stdio: 'inherit' });
      execFileSync('node', [path.join(ROOT, 'scripts/qa_check.js'), `Book_${bookCode}`, '--strict'], { stdio: 'inherit' });
    }
  }
}

main().catch(err => { console.error(err); process.exit(1); });
