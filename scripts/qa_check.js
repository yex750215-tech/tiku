'use strict';
/**
 * 威学题库 — 逐题深度质量校验系统 (QA Gate v3)
 *
 * 全面升级自 QA v2：
 * - 逐题调用 scripts/lib/question_verifier.js（26 项硬门禁 + 真实前端 math-render.js 公式实测）
 * - 自动检测全书重复题号、章节跨册前缀错位、全部目录题号缺口
 * - 输出逐题审计台账 (--ledger out.json) 与整书摘要报告 (--json out.json)
 * - --strict 模式下任意 1 道题触发任意硬门禁即返回非零退出码
 *
 * 用法:
 *   node scripts/qa_check.js                      # 检查全部已接入书目
 *   node scripts/qa_check.js Book_1A Book_1B      # 只检查指定书目
 *   node scripts/qa_check.js --strict             # 严格门禁模式
 *   node scripts/qa_check.js --ledger audit.json  # 输出逐题审计台账
 */

const fs = require('fs');
const path = require('path');
const { verifyQuestion } = require('./lib/question_verifier.js');

const ROOT = path.resolve(__dirname, '..');
const BASE = path.join(ROOT, 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）');

const HARD_GATE_DEFS = [
  ['BROKEN_OR_EMPTY_IMG',       'Broken/empty images:           '],
  ['DECORATIVE_BADGE',          'Decorative badges (EYA/stars): '],
  ['GIANT_OPERATOR_IMG',        'Giant operator PNG (e.g. "="): '],
  ['EMPTY_STEM',                'Empty question stems:          '],
  ['IMG_ABOVE_STEM',            'Image placed ABOVE stem:       '],
  ['MC_BAD_OPT_COUNT',          'MC wrong option count:         '],
  ['MC_BAD_RIGHT_COUNT',        'MC missing/multi is_right:     '],
  ['MC_BLANK_OPTION',           'MC blank option (no text/img): '],
  ['MC_MERGED_OPTION',          'MC merged options (A..B..):    '],
  ['LEAKED_DUP_LABELS',         'Leaked dup diagram labels:     '],
  ['LETTER_SEQ_DUP_LEAK',       'Letter-seq dup leak (A..D×2):  '],
  ['MERGED_PAIR_NUMS',          'Merged paired Q-nums (IMG#IMG):'],
  ['MULTI_Q_HEADER',            'Multi-Q header in stem:        '],
  ['STRAY_QNUM_BLOCK',          'Stray standalone "N." blocks:  '],
  ['SHATTERED_INLINE_PUNCT',    'Shattered lone punct blocks:   '],
  ['LEAKED_SOLUTION_SCAFFOLD',  'Leaked "Solution" scaffold:    '],
  ['LEAKED_PEARSON_BOILERPLATE','Leaked Pearson footer/header:  '],
  ['RAW_PUA_OR_ENTITY',         'Raw Symbol PUA / XML entity:   '],
  ['SWALLOWED_ANS_TBL',         'Swallowed ans/sol tables:      '],
  ['EMBEDDED_NEXT_QNUM_ANS',    'Embedded next Q# in ans/sol:   '],
  ['LEAKED_MARK_IN_ANS',        'Leaked mark/sol in answer:     '],
  ['WRONG_BOOK_PREFIX',         'Wrong book prefix (sec/qNum):  '],
  ['LATEX_RENDER_ERROR',        'LaTeX syntax/live-render fail: '],
  ['MISSING_SUBPART_A',         'Stem missing subpart (a):      '],
  ['SUBPART_MISMATCH',          'Subpart mismatch (stem vs ans):'],
  ['DECIMAL_SPLIT_CORRUPTION',  'Decimal-split/truncated stem:  '],
  ['DUP_QNUM',                  'Duplicate question numbers:    '],
  // v4 Spatial, Style, Layout, Content & Semantic Hard Gates
  ['DUP_IMG_IN_SAME_Q',         'Dup image inside same Q stem:  '],
  ['TINY_FRAGMENTED_DOT_IMGS',  'Fragmented tiny dot PNGs (4+): '],
  ['SINGULAR_FIG_MULTI_IMG',    'Singular "figure" w/ 2+ imgs:  '],
  ['PARTIAL_IMG_MC_OPTIONS',    'Partial-img MC opts (leak!):   '],
  ['OPT_DUP_LETTER_PREFIX',     'MC option dup "A./B./C./D.":   '],
  ['FLATTENED_STEM_LEAF_TEXT',  'Flattened stem-and-leaf text:  '],
  ['SWALLOWED_KEYPOINTS_PROSE', 'Swallowed KeyPoints/multi-Q:   '],
  ['MATH_SYMBOL_CORRUPTION',    'Corrupted math symbol (^/▶):   '],
  ['ANSWER_SEMANTIC_ALIGNMENT', 'MC is_right vs sol mismatch:   '],
  ['SHARED_IMG_CROSS_Q',        'Shared fig across diff Qs:     '],
  ['UNCROPPED_PPT_SCREENSHOT',  'Uncropped desktop screenshot:  '],
  ['SWALLOWED_QCODE',           'Swallowed QBW Q-codes (bug!):  '],
];

function auditBook(bookName, includeLedger = false) {
  const dsPath = path.join(BASE, bookName, 'questions.json');
  if (!fs.existsSync(dsPath)) return null;
  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf8'));
  const expectedCode = bookName.replace(/^Book_/i, '').toLowerCase();

  const hardByCode = {};
  for (const [code] of HARD_GATE_DEFS) hardByCode[code] = [];
  const warnByCode = {
    INLINE_MC_FALLBACK: [],
    SWALLOWED_GROUP_INSTR: [],
    REDUNDANT_LEADING_QNUM: [],
    MISSING_FIG_DIAGRAM: [],
    EMPTY_ANS_AND_SOL: [],
    QNUM_GAPS: [],
    WRAPPED_MID_SENTENCE_BREAK: [],
    ANSWER_SEMANTIC_ALIGNMENT: [],
  };

  let totalQuestions = 0;
  let singleChoiceCount = 0;
  let shortAnswerCount = 0;
  let passQs = 0, warnQs = 0, failQs = 0;
  let missingAnswerOnly = 0, missingAnalysisOnly = 0;
  let layoutFigRightCnt = 0, layoutRowCnt = 0, emStyleCnt = 0;
  const seenQNums = new Map();
  const imgOwners = new Map();
  const ledger = [];

  for (const sec of (ds.sections || [])) {
    const folder = (sec.chapterPath && sec.chapterPath[0]) || 'Other';
    const secId = String(sec.id || '');
    const bm = secId.match(/-(1a|1b|2a|2b|3a|3b)\d{2}/i);
    if (bm && bm[1].toLowerCase() !== expectedCode) {
      hardByCode.WRONG_BOOK_PREFIX.push({ sec: secId, found: bm[1], expected: expectedCode });
    }

    const qs = sec.questions || [];
    const qNums = [];
    for (let qi = 0; qi < qs.length; qi++) {
      const q = qs[qi];
      totalQuestions++;
      if (q.data?.type === 'single_choice') singleChoiceCount++;
      else shortAnswerCount++;

      if (seenQNums.has(q.num)) {
        hardByCode.DUP_QNUM.push({ q: q.num, sec1: seenQNums.get(q.num), sec2: secId });
      } else {
        seenQNums.set(q.num, secId);
      }

      const mN = String(q.num || '').match(/(\d+)$/);
      if (mN) qNums.push(parseInt(mN[1], 10));

      // v4 layout & style coverage counters + cross-Q shared image tracker
      if (q.layout?.mode === 'figure-right') layoutFigRightCnt++;
      if (q.layout?.figureLayout === 'row' || q.layout?.figureLayout === 'grid-2') layoutRowCnt++;
      const it0 = q.data?.exercise?.item_list?.[0];
      if (it0?.text?.some(b => b._type === 'block' && (b.children || []).some(c => c._type === 'span' && (c.marks || []).includes('em')))) emStyleCnt++;
      const uniqStemImgs = new Set((it0?.text || []).filter(b => b._type === 'image' && b.src).map(b => b.src));
      for (const src of uniqStemImgs) {
        if (!imgOwners.has(src)) imgOwners.set(src, []);
        imgOwners.get(src).push(q.num);
      }

      const res = verifyQuestion(q, {
        bookCode: expectedCode,
        secId,
        folder,
        nextQuestion: qi + 1 < qs.length ? qs[qi + 1] : null,
        rootDir: ROOT,
      });

      if (res.status === 'FAIL') failQs++;
      else if (res.status === 'WARN') warnQs++;
      else passQs++;

      if (q.data?.type === 'short_answer') {
        if (!res.meta.hasAns && res.meta.hasSol) missingAnswerOnly++;
        else if (res.meta.hasAns && !res.meta.hasSol) missingAnalysisOnly++;
      } else if (!res.meta.hasSol) {
        missingAnalysisOnly++;
      }

      for (const hf of res.hardFails) {
        if (!hardByCode[hf.code]) hardByCode[hf.code] = [];
        const d = (hf.detail && typeof hf.detail === 'object') ? hf.detail : { detail: hf.detail };
        hardByCode[hf.code].push({ q: q.num, sec: secId, folder, ...d });
      }
      for (const w of res.warnings) {
        if (!warnByCode[w.code]) warnByCode[w.code] = [];
        const d = (w.detail && typeof w.detail === 'object') ? w.detail : { detail: w.detail };
        warnByCode[w.code].push({ q: q.num, sec: secId, ...d });
      }
      if (includeLedger) ledger.push(res);
    }

    // Question number gap check across ALL folders!
    if (qNums.length >= 2) {
      for (let i = 1; i < qNums.length; i++) {
        if (qNums[i] > qNums[i - 1] + 1) {
          warnByCode.QNUM_GAPS.push({
            folder, sec: secId, from: qNums[i - 1], to: qNums[i], miss: qNums[i] - qNums[i - 1] - 1,
          });
        }
      }
    }
  }

  // Book-level v4 check: shared diagram image referenced across multiple distinct questions
  for (const [src, owners] of imgOwners.entries()) {
    const uniqOwners = [...new Set(owners)];
    if (uniqOwners.length >= 2) {
      hardByCode.SHARED_IMG_CROSS_Q.push({ src: path.basename(src), owners: uniqOwners });
    }
  }

  return {
    bookName,
    totalQuestions,
    singleChoiceCount,
    shortAnswerCount,
    sections: (ds.sections || []).length,
    layoutCoverage: { layoutFigRightCnt, layoutRowCnt, emStyleCnt },
    perQuestionSummary: { passQs, warnQs, failQs },
    completeness: {
      emptyAnsAndSol: warnByCode.EMPTY_ANS_AND_SOL.length,
      missingAnswerOnly,
      missingAnalysisOnly,
    },
    hardByCode,
    warnByCode,
    ledger: includeLedger ? ledger : undefined,
  };
}

function main() {
  const args = process.argv.slice(2);
  const strict = args.includes('--strict');
  const jsonIdx = args.indexOf('--json');
  const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null;
  const ledgerIdx = args.indexOf('--ledger');
  const ledgerOut = ledgerIdx >= 0 ? args[ledgerIdx + 1] : null;
  const skipSet = new Set();
  if (jsonIdx >= 0) { skipSet.add(jsonIdx); skipSet.add(jsonIdx + 1); }
  if (ledgerIdx >= 0) { skipSet.add(ledgerIdx); skipSet.add(ledgerIdx + 1); }
  const targets = args.filter((a, i) => !a.startsWith('--') && !skipSet.has(i));

  const books = targets.length
    ? targets
    : fs.readdirSync(BASE).filter(d => /^Book_\d[AB]$/.test(d) && fs.existsSync(path.join(BASE, d, 'questions.json'))).sort();

  const report = { generatedAt: new Date().toISOString(), qaVersion: 'v3-per-question', books: [] };
  const fullLedger = {};
  let totalFails = 0;

  for (const b of books) {
    const r = auditBook(b, Boolean(ledgerOut));
    if (!r) continue;
    if (ledgerOut) {
      fullLedger[b] = r.ledger;
      delete r.ledger;
    }
    report.books.push(r);

    let bookFails = 0;
    for (const [code] of HARD_GATE_DEFS) bookFails += (r.hardByCode[code] || []).length;
    totalFails += bookFails;

    console.log(`\n==================== QA v3 PER-QUESTION REPORT: ${b} ====================`);
    console.log(`Questions: ${r.totalQuestions} (SC=${r.singleChoiceCount}, SA=${r.shortAnswerCount}) | Sections: ${r.sections}`);
    console.log(`Per-Question Verdict: PASS=${r.perQuestionSummary.passQs} | WARN=${r.perQuestionSummary.warnQs} | FAIL=${r.perQuestionSummary.failQs}`);
    console.log(`--- HARD GATES (${HARD_GATE_DEFS.length} checks, must be 0) ---`);
    for (const [code, label] of HARD_GATE_DEFS) {
      const cnt = (r.hardByCode[code] || []).length;
      console.log(`  [${cnt === 0 ? 'PASS' : 'FAIL'}] ${label}${cnt}`);
    }
    console.log('--- CONTENT & LAYOUT WARNINGS ---');
    console.log(`  [WARN] Inline A/B/C/D MC fallbacks:    ${r.warnByCode.INLINE_MC_FALLBACK.length}`);
    console.log(`  [WARN] Swallowed group instr "(x-y)":  ${r.warnByCode.SWALLOWED_GROUP_INSTR.length}`);
    console.log(`  [WARN] Redundant leading "N." in stem: ${r.warnByCode.REDUNDANT_LEADING_QNUM.length}`);
    console.log(`  [WARN] Q-number gaps (all folders):    ${r.warnByCode.QNUM_GAPS.length}`);
    console.log(`  [WARN] Mentions figure w/ 0 images:    ${r.warnByCode.MISSING_FIG_DIAGRAM.length}`);
    console.log(`  [WARN] Wrapped mid-sentence breaks:    ${(r.warnByCode.WRAPPED_MID_SENTENCE_BREAK || []).length}`);
    console.log(`  [WARN] Answer semantic warnings:       ${(r.warnByCode.ANSWER_SEMANTIC_ALIGNMENT || []).length}`);
    console.log(`  [WARN] SA with NEITHER ans NOR sol:    ${r.warnByCode.EMPTY_ANS_AND_SOL.length}`);
    console.log('--- LAYOUT & STYLE COVERAGE (v4) ---');
    console.log(`  [INFO] figure-right layout cards:      ${r.layoutCoverage?.layoutFigRightCnt || 0}`);
    console.log(`  [INFO] row/grid multi-figure cards:    ${r.layoutCoverage?.layoutRowCnt || 0}`);
    console.log(`  [INFO] Cards w/ italic math marks:     ${r.layoutCoverage?.emStyleCnt || 0}`);
    console.log('--- COMPLETENESS INFO ---');
    console.log(`  [INFO] SA analysis-only (QBW normal):  ${r.completeness.missingAnswerOnly}`);
    console.log(`  [INFO] Answer-only (no analysis):      ${r.completeness.missingAnalysisOnly}`);

    for (const [code] of HARD_GATE_DEFS) {
      const arr = r.hardByCode[code] || [];
      if (!arr.length) continue;
      console.log(`  -> ${code} (showing ${Math.min(4, arr.length)}/${arr.length}):`);
      for (const x of arr.slice(0, 4)) console.log(`       ${JSON.stringify(x)}`);
    }
  }

  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2), 'utf8');
    console.log(`\nSaved QA v3 JSON report -> ${jsonOut}`);
  }
  if (ledgerOut) {
    fs.writeFileSync(ledgerOut, JSON.stringify(fullLedger, null, 2), 'utf8');
    console.log(`Saved per-question audit ledger -> ${ledgerOut}`);
  }

  console.log(`\n==================== QA v3 SUMMARY ====================`);
  console.log(`Books checked: ${report.books.length} | Total HARD-GATE failures: ${totalFails}`);
  if (strict && totalFails > 0) process.exit(1);
}

main();
