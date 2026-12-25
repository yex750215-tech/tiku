'use strict';
/**
 * 威学题库 — 统一逐题抽取核心引擎 (Unified Question-by-Question Extractors v3)
 *
 * 覆盖培生初中数学全 6 类资源文档：
 *   1. QBW         (Question Bank Word Files)
 *   2. AddRev      (Additional Revision Exercises)
 *   3. Challenging (Challenging Exercises)
 *   4. TSA         (TSA-type Questions)
 *   5. WS          (Basic and Enhanced Worksheets)
 *   6. CAK         (Continuous Assessment Kit: Quizzes, Tests, Term/Final Exams)
 *
 * 全链路硬保障：
 * - 100% 离线、零捏造、原文直出
 * - 统一基于 scripts/lib/ooxml.js + table_handler.js + vector_renderer.js + layout_normalizer.js + question_verifier.js
 * - 自动按 <w:br/> 切分行边界（杜绝吞题，如 TS1B09-03、1B08A020）
 * - 智能「公式 vs 截图」分级判别（可解码 MTEF v3/v5 & OMML -> 原生行内/块级 LaTeX；2D 特殊排版 -> 高清 PNG；杜绝巨型 "=" PNG）
 * - 自动识别并渲染纯 DrawingML/VML 矢量图与复合标注图（零遗漏配图）
 * - 智能四分流表格处理（MC 选项表、评分标准表、双栏并排题表、真数据表 2x PNG；自动跳过纯空白框表）
 * - 每抽取一道题立即执行 normalizeQuestion + verifyQuestion 逐题原子验收并记入审计台账！
 */

const fs = require('fs');
const path = require('path');
const {
  openDocx,
  iterTopLevelBlocks,
  parseParagraphTokens,
  splitTokensOnOptionMarkers,
  decodePuaChars,
  md5Prefix,
} = require('./ooxml.js');
const {
  parseWordTable,
  classifyWordTable,
  buildDataTableHtml,
  renderTablesBatch,
} = require('./table_handler.js');
const {
  renderVectorGraphicsFromDocx,
  batchWmfToPng,
} = require('./vector_renderer.js');
const {
  BADGE_HASHES,
  tokensToPortableText,
  normalizeQuestion,
  blocksToPlain,
  blockPlain,
  makeKey,
} = require('./layout_normalizer.js');
const { verifyQuestion } = require('./question_verifier.js');

const ROOT = path.resolve(__dirname, '../..');
const PLATFORM_SUBJECT_ID = 30;

function isEmptySingleRectOrBox(gXml) {
  const noFb = gXml.replace(/<mc:Fallback[\s\S]*?<\/mc:Fallback>/g, '');
  const txt = [...noFb.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]).join('').trim();
  if (txt.length > 0) return false;
  const shapeCount = (noFb.match(/<wps:wsp\b|<v:shape\b|<v:line\b|<v:oval\b|<v:polyline\b|<v:arc\b|<v:rect\b|<v:roundrect\b/g) || []).length;
  if (shapeCount === 1 && /<v:rect\b|<v:roundrect\b|prst="rect"|prst="roundRect"/.test(noFb)) {
    const extM = noFb.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/);
    const wPt = extM ? parseInt(extM[1], 10) / 12700 : 0;
    // Skip right-margin exam answer boxes (small square at x > 280pt) AND huge empty writing frames (> 220pt)
    const posH = noFb.match(/<wp:positionH[^>]*>[\s\S]*?<wp:posOffset>(\d+)<\/wp:posOffset>/);
    const xPt = posH ? parseInt(posH[1], 10) / 12700 : 0;
    if (wPt > 220 || xPt > 280) return true;
  }
  return false;
}

function tokensPlainText(tokens) {
  return (tokens || []).map(t => {
    if (t.type === 'text') return t.text;
    if (t.type === 'latex') return `$${t.latex}$`;
    if (t.type === 'tab') return ' ';
    if (t.type === 'break') return '\n';
    return '';
  }).join('').replace(/\s+/g, ' ').trim();
}

function splitTokensByLineBreak(tokens) {
  const lines = [];
  let cur = [];
  for (const t of tokens) {
    if (t.type === 'break') {
      if (cur.length) lines.push(cur);
      cur = [];
    } else {
      cur.push(t);
    }
  }
  if (cur.length) lines.push(cur);
  return lines;
}

/**
 * Parse a complete .docx into an ordered stream of normalized line entries,
 * queueing & flushing ALL raster images, WMF fallbacks, pure-vector diagrams, and data table PNGs!
 *
 * Returns { entries: [{ kind: 'line'|'mc_grid'|'table_img', tokens?, options?, imgSrc?, plain }], stats }
 */
async function parseDocxToStream(docxPath, mediaCfg) {
  const { imgOutDir, imgWebPrefix, tag, skipVectors = false, isMarkingScheme = false } = mediaCfg;
  fs.mkdirSync(imgOutDir, { recursive: true });
  const docx = openDocx(docxPath);
  const topBlocks = iterTopLevelBlocks(docx.xml);

  const savedCache = new Map();
  const wmfJobs = [];
  const vecJobs = [];
  const tableJobs = [];
  let vecSeq = 0;
  let tblSeq = 0;

  const ctx = {
    docx,
    sourceTag: tag,
    onRasterImage(relTarget) {
      const norm = relTarget.startsWith('word/') ? relTarget : `word/${relTarget}`;
      if (savedCache.has(norm)) return savedCache.get(norm);
      const buf = docx.read(norm);
      if (!buf || buf.length === 0) return null;
      // Filter decorative Pearson badges right at parse time!
      if (BADGE_HASHES.has(md5Prefix(buf))) {
        savedCache.set(norm, null);
        return null;
      }
      const ext = path.extname(norm).toLowerCase();
      if (ext === '.wdp') return null;
      const outExt = ext === '.jpeg' ? '.jpg' : ext;
      const base = path.basename(norm, ext).replace(/[^A-Za-z0-9_-]/g, '_');
      const outName = `${tag}_${base}${outExt}`;
      fs.writeFileSync(path.join(imgOutDir, outName), buf);
      const webSrc = `${imgWebPrefix}/${outName}`;
      savedCache.set(norm, webSrc);
      return webSrc;
    },
    onWmfFallback(relTarget, widthPt) {
      const norm = relTarget.startsWith('word/') ? relTarget : `word/${relTarget}`;
      if (savedCache.has(norm)) return savedCache.get(norm);
      const buf = docx.read(norm);
      if (!buf || buf.length === 0) return null;
      const base = path.basename(norm, path.extname(norm)).replace(/[^A-Za-z0-9_-]/g, '_');
      const outName = `${tag}_${base}.png`;
      const absDst = path.join(imgOutDir, outName);
      wmfJobs.push({ wmfBuf: buf, pngPath: absDst, widthPt: widthPt || 120 });
      const webSrc = `${imgWebPrefix}/${outName}`;
      savedCache.set(norm, webSrc);
      return webSrc;
    },
    onVectorDiagram(gXml) {
      if (skipVectors || isMarkingScheme) return null;
      if (isEmptySingleRectOrBox(gXml)) return null;
      vecSeq++;
      const outName = `${tag}_vec_${vecSeq}.png`;
      const absDst = path.join(imgOutDir, outName);
      const webSrc = `${imgWebPrefix}/${outName}`;
      vecJobs.push({ gXml, outPath: absDst, webSrc });
      return { vecId: vecSeq, webSrc };
    },
  };

  const entries = [];

  for (const blk of topBlocks) {
    if (blk.tag === 'w:p') {
      const toks = parseParagraphTokens(blk.xml, ctx);
      if (!toks.length) continue;
      for (const lineToks of splitTokensByLineBreak(toks)) {
        const plain = tokensPlainText(lineToks);
        const hasMedia = lineToks.some(t => t.type === 'image' || t.type === 'latex');
        if (!plain && !hasMedia) continue;
        entries.push({ kind: 'line', tokens: lineToks, plain });
      }
    } else if (blk.tag === 'w:tbl') {
      const parsedTbl = parseWordTable(blk.xml, ctx);
      const cls = classifyWordTable(parsedTbl);
      if (cls.kind === 'empty') continue;

      if (cls.kind === 'mc_options') {
        entries.push({ kind: 'mc_grid', options: cls.options, plain: '' });
      } else if (cls.kind === 'marking_scheme') {
        const startR = cls.skipHeader ? 1 : 0;
        for (let r = startR; r < parsedTbl.rows.length; r++) {
          for (const colIdx of cls.solCols) {
            const cell = parsedTbl.rows[r][colIdx];
            if (!cell) continue;
            for (const pToks of cell.paras) {
              for (const lineToks of splitTokensByLineBreak(pToks)) {
                const plain = tokensPlainText(lineToks);
                const hasMedia = lineToks.some(t => t.type === 'image' || t.type === 'latex');
                if (plain || hasMedia) entries.push({ kind: 'line', tokens: lineToks, plain });
              }
            }
          }
        }
      } else if (cls.kind === 'text_figure_right') {
        for (const r of cls.rows) {
          for (const pToks of (r[0].paras || [])) {
            for (const lineToks of splitTokensByLineBreak(pToks)) {
              const plain = tokensPlainText(lineToks);
              const hasMedia = lineToks.some(t => t.type === 'image' || t.type === 'latex');
              if (plain || hasMedia) entries.push({ kind: 'line', tokens: lineToks, plain, layoutHint: 'figure-right' });
            }
          }
          for (const pToks of (r[1].paras || [])) {
            for (const lineToks of splitTokensByLineBreak(pToks)) {
              const hasMedia = lineToks.some(t => t.type === 'image');
              if (hasMedia) entries.push({ kind: 'line', tokens: lineToks, plain: '', layoutHint: 'figure-right' });
            }
          }
        }
      } else if (cls.kind === 'paired_questions') {
        for (const cell of cls.cells) {
          for (const pToks of cell.paras) {
            for (const lineToks of splitTokensByLineBreak(pToks)) {
              const plain = tokensPlainText(lineToks);
              const hasMedia = lineToks.some(t => t.type === 'image' || t.type === 'latex');
              if (plain || hasMedia) entries.push({ kind: 'line', tokens: lineToks, plain });
            }
          }
        }
      } else {
        // Skip 1-row worksheet title banner tables like [['1.2', 'Maximum Absolute Errors']]
        if (parsedTbl.rows.length === 1 && parsedTbl.rows[0].length === 2 && /^\d{1,2}\.\d+[A-Z]?$/.test(parsedTbl.rows[0][0].plain)) {
          continue;
        }
        // Check if cell (0,0) carries a standalone question number boundary like "3." or "5."!
        const c00 = parsedTbl.rows[0]?.[0]?.plain || '';
        const mTblQ = c00.match(/^(\d{1,2})\.(?!\d)$/);
        if (mTblQ) {
          // Emit the question boundary line BEFORE the table PNG so the table attaches to Q#N (never swallowed into Q#(N-1)!)
          entries.push({
            kind: 'line',
            tokens: [{ type: 'text', text: `${mTblQ[1]}. `, marks: [] }],
            plain: `${mTblQ[1]}.`,
          });
          // If column 0 is ONLY that Q-number (all remaining rows have empty col 0), strip col 0 from the rendered table!
          const col0EmptyRest = parsedTbl.rows.slice(1).every(r => !r[0] || !r[0].plain);
          if (col0EmptyRest && parsedTbl.rows[0].length >= 2) {
            for (const r of parsedTbl.rows) r.shift();
          } else {
            parsedTbl.rows[0][0].paras = [];
            parsedTbl.rows[0][0].tokens = [];
            parsedTbl.rows[0][0].plain = '';
          }
        }
        // Real data table -> queue crisp 2x PNG via headless Chrome CDP
        tblSeq++;
        const outName = `${tag}_tbl_${tblSeq}.png`;
        const absDst = path.join(imgOutDir, outName);
        const webSrc = `${imgWebPrefix}/${outName}`;
        tableJobs.push({ parsedTbl, pngPath: absDst, webSrc });
        entries.push({
          kind: 'line',
          tokens: [{ type: 'image', src: webSrc, alt: `${tag} table ${tblSeq}`, inline: false, isFloating: false }],
          plain: '',
        });
      }
    }
  }

  // Flush ALL queued media BEFORE building questions so every image exists & is verified!
  let wmfOk = 0, vecOk = 0, tblOk = 0;
  const failedVecSrcs = new Set();

  if (wmfJobs.length) {
    const r = batchWmfToPng(wmfJobs);
    wmfOk = r.ok;
  }
  if (vecJobs.length) {
    const res = renderVectorGraphicsFromDocx(docxPath, vecJobs.map(j => j.gXml), vecJobs.map(j => j.outPath), tag.slice(0, 18));
    res.forEach((r, i) => {
      if (r && r.ok) vecOk++;
      else failedVecSrcs.add(vecJobs[i].webSrc);
    });
  }
  if (tableJobs.length) {
    // Build HTML AFTER raster/WMF/vector images exist on disk so embedded images inside cells render!
    const htmlJobs = tableJobs.map(j => ({
      html: buildDataTableHtml(j.parsedTbl, ROOT),
      pngPath: j.pngPath,
    }));
    tblOk = await renderTablesBatch(htmlJobs);
  }

  // Remove any vector tokens whose render came back empty/tiny (e.g. hidden invisible shapes)
  if (failedVecSrcs.size > 0) {
    for (const e of entries) {
      if (e.tokens) e.tokens = e.tokens.filter(t => !(t.type === 'image' && failedVecSrcs.has(t.src)));
      if (e.options) {
        for (const o of e.options) o.tokens = o.tokens.filter(t => !(t.type === 'image' && failedVecSrcs.has(t.src)));
      }
    }
  }

  return {
    entries,
    stats: { wmfTotal: wmfJobs.length, wmfOk, vecTotal: vecJobs.length, vecOk, tblTotal: tableJobs.length, tblOk },
  };
}

/** Build an MCP-compliant Question object */
function buildQuestionObj({ num, type, stemBlocks, optBlocksArr, rightIdx1Based, ansBlocks, solBlocks, chapterId = 1 }) {
  const item = {
    sort: 1,
    text: stemBlocks,
    text_is_rich: true,
    plain_text: blocksToPlain(stemBlocks),
    answer: ansBlocks || [],
    answer_is_rich: true,
    analysis: solBlocks || [],
    analysis_is_rich: true,
  };
  if (type === 'single_choice' && Array.isArray(optBlocksArr) && optBlocksArr.length >= 2) {
    item.options = optBlocksArr.map((blocks, idx) => ({
      sort: idx + 1,
      text: blocks,
      text_is_rich: true,
      is_right: (idx + 1) === rightIdx1Based,
    }));
  }
  return {
    id: `Q${num}`,
    num,
    data: {
      type,
      content: [],
      content_is_rich: true,
      exercise: {
        subject_id: [PLATFORM_SUBJECT_ID],
        type_id: type === 'single_choice' ? 7 : 9,
        item_list: [item],
        tag: [{ subject_id: PLATFORM_SUBJECT_ID, chapter_id: [chapterId] }],
      },
    },
  };
}

/**
 * Assemble a raw list of entry lines into stem + optional A/B/C/D options using exact token-order splitting!
 */
function assembleQuestionBody(rawEntries) {
  const stemBlocks = [];
  const optMap = new Map(); // 'A' -> PortableText[]
  let currentOpt = null;

  for (const e of rawEntries) {
    if (e.kind === 'mc_grid') {
      for (const o of e.options) {
        optMap.set(o.letter, tokensToPortableText(o.tokens, makeKey));
      }
      currentOpt = null;
      continue;
    }
    const toks = e.tokens || [];
    const sp = splitTokensOnOptionMarkers(toks);
    if (sp && sp.options.length > 0) {
      if (sp.prefixTokens.length > 0) {
        const preBlocks = tokensToPortableText(sp.prefixTokens, makeKey);
        if (currentOpt) {
          optMap.set(currentOpt, [...(optMap.get(currentOpt) || []), ...preBlocks]);
        } else {
          stemBlocks.push(...preBlocks);
        }
      }
      for (const o of sp.options) {
        currentOpt = o.letter;
        const oBlocks = tokensToPortableText(o.tokens, makeKey);
        optMap.set(o.letter, [...(optMap.get(o.letter) || []), ...oBlocks]);
      }
    } else {
      const blocks = tokensToPortableText(toks, makeKey);
      if (currentOpt) {
        optMap.set(currentOpt, [...(optMap.get(currentOpt) || []), ...blocks]);
      } else {
        stemBlocks.push(...blocks);
      }
    }
  }

  const hasAll4 = optMap.has('A') && optMap.has('B') && optMap.has('C') && optMap.has('D');
  const optionsArr = hasAll4 ? ['A', 'B', 'C', 'D'].map(L => optMap.get(L) || []) : null;
  return { stemBlocks, optionsArr };
}

/** Extract answer letter ('A'..'D' -> 1..4) from answer/solution PortableText blocks */
function detectMcAnswerIndex(blocks) {
  for (const b of (blocks || [])) {
    if (b._type !== 'block') continue;
    const t = blockPlain(b);
    const m = t.match(/^(?:Answer\s*[:：]?\s*)?([A-D])(?:\b|$)/i);
    if (m) return m[1].toUpperCase().charCodeAt(0) - 64;
  }
  return 0;
}

/**
 * Normalize & Verify EVERY SINGLE QUESTION one-by-one in a section!
 * Returns { passCount, warnCount, failCount, ledger }
 */
function finalizeAndVerifySection(sec, bookCode) {
  const folder = sec.chapterPath?.[0] || 'Other';
  const qs = sec.questions || [];
  let passCount = 0, warnCount = 0, failCount = 0;
  const ledger = [];

  for (let i = 0; i < qs.length; i++) {
    normalizeQuestion(qs[i]);
  }
  for (let i = 0; i < qs.length; i++) {
    const res = verifyQuestion(qs[i], {
      bookCode,
      secId: sec.id,
      folder,
      nextQuestion: i + 1 < qs.length ? qs[i + 1] : null,
      rootDir: ROOT,
    });
    ledger.push(res);
    if (res.status === 'FAIL') {
      failCount++;
      console.warn(`  [QA-FAIL] ${qs[i].num} (${sec.id}):`, JSON.stringify(res.hardFails));
    } else if (res.status === 'WARN') {
      warnCount++;
    } else {
      passCount++;
    }
  }
  return { passCount, warnCount, failCount, ledger };
}

/**
 * 1. Extract ONE QBW Chapter (Qs + SOL) question-by-question!
 */
async function extractQbwChapter({ bookCode, chPad, chTitle, qsDocx, solDocx, bookRel, skipVectors = false }) {
  const subDir = `Chapter_${chPad}_QBW`;
  const imgOutDir = path.join(ROOT, bookRel, subDir, 'images');
  const imgWebPrefix = `${bookRel}/${subDir}/images`;
  const bc = bookCode.toLowerCase();

  const qsStream = await parseDocxToStream(qsDocx, {
    imgOutDir, imgWebPrefix, tag: `qbw_${bc}${chPad}_qs`, skipVectors,
  });
  const solStream = solDocx && fs.existsSync(solDocx)
    ? await parseDocxToStream(solDocx, {
        imgOutDir, imgWebPrefix, tag: `qbw_${bc}${chPad}_sol`, skipVectors: true,
      })
    : { entries: [] };

  // Universal QBW ID regex (matches "(2A01A001)", "@@1A02B033)", plus any short Pearson tag suffix like Non-foundation / Proof / Sketching / Sketch / Construct / EYA / TSA / DSE / Cross-topic / Open-ended / Explaining / Calculator)
  const qidRe = new RegExp(`^(?:\\(|@@)?(${bookCode}${chPad}[A-D]\\d{3})\\)?(?:\\s+(?:EYA|TSA|DSE|Cross-topic|NF|Non-foundation|Foundation|Proof|Sketching|Constructing|Sketch(?:\\s*\\/\\s*Construct)?|Construct|Challenging|Public\\s+Exam|HKDSE|HKCEE|Calculator|Open-ended|Explaining|Drawing|Diagram|Plotting|Level\\s+\\d|\\*))*$`, 'i');

  // Index solutions by QID
  const solByQid = new Map();
  let curSolId = null;
  for (const e of solStream.entries) {
    const m = e.plain.match(qidRe);
    if (m) {
      curSolId = m[1].toUpperCase();
      solByQid.set(curSolId, []);
    } else if (curSolId) {
      if (/^(Level\s+[123]\s+Questions|Multiple\s+Choice\s+Questions|Chapter\s+\d)/i.test(e.plain)) continue;
      solByQid.get(curSolId).push(...tokensToPortableText(e.tokens || [], makeKey));
    }
  }

  // Walk question stream, tracking Level heading + Subsection heading + each QID!
  const sections = [];
  let curLevel = 'Level 1 Questions';
  let curSub = '';
  let curSec = null;
  let curQid = null;
  let curEntries = [];

  const getOrCreateSec = () => {
    const subLabel = curSub || curLevel;
    const slug = `${curLevel}-${subLabel}`.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-|-$/g, '').slice(0, 38);
    const id = `ch${chPad}-${slug}`;
    let s = sections.find(x => x.id === id);
    if (!s) {
      const cp = ['Question Bank Word Files', `Ch.${parseInt(chPad, 10)} ${chTitle}`, curLevel];
      if (curSub && curSub !== curLevel) cp.push(curSub);
      s = { id, title: subLabel, chapterPath: cp, sourceDoc: path.basename(qsDocx), questions: [] };
      sections.push(s);
    }
    return s;
  };

  const flushQ = () => {
    if (!curQid || !curEntries.length) return;
    const { stemBlocks, optionsArr } = assembleQuestionBody(curEntries);
    const solBlocks = solByQid.get(curQid) || [];
    let type = 'short_answer';
    let rightIdx = 0;
    let finalAns = [];
    let finalSol = solBlocks;

    if (optionsArr && (curQid.includes('D') || detectMcAnswerIndex(solBlocks) > 0)) {
      rightIdx = detectMcAnswerIndex(solBlocks);
      if (rightIdx >= 1 && rightIdx <= 4) {
        type = 'single_choice';
        // Strip leading lone "A" / "Answer: A" line from solution if followed by explanation
        if (solBlocks.length > 1 && /^(?:Answer\s*[:：]?\s*)?[A-D]$/i.test(blockPlain(solBlocks[0]))) {
          finalSol = solBlocks.slice(1);
        } else if (solBlocks.length === 1 && /^(?:Answer\s*[:：]?\s*)?[A-D]$/i.test(blockPlain(solBlocks[0]))) {
          finalSol = [];
        }
      }
    }
    // QBW has only _SOL_ENG.docx (no separate _ANS_ENG.docx), so for short_answer move solution to answer.
    if (type === 'short_answer' && finalAns.length === 0 && finalSol.length > 0) {
      finalAns = finalSol;
      finalSol = [];
    }

    // Strip duplicate "A. "/"B. "/"C. "/"D. " inside option blocks if any leaked
    const optBlocksArrClean = optionsArr ? optionsArr.map((arr, idx) => {
      const letter = String.fromCharCode(65 + idx);
      for (const b of arr) {
        if (b._type === 'block' && b.children?.[0]?._type === 'span' && b.children[0].text) {
          b.children[0].text = b.children[0].text.replace(new RegExp(`^\\s*${letter}\\.\\s+`), '');
          break;
        }
      }
      return arr;
    }) : null;
    const qObj = buildQuestionObj({
      num: curQid,
      type,
      stemBlocks,
      optBlocksArr: optBlocksArrClean,
      rightIdx1Based: rightIdx,
      ansBlocks: finalAns,
      solBlocks: finalSol,
    });
    qObj.layout = { sourceDoc: path.basename(qsDocx) };
    curSec = getOrCreateSec();
    curSec.questions.push(qObj);
    curQid = null;
    curEntries = [];
  };

  for (const e of qsStream.entries) {
    const pt = e.plain;
    // Detect Level / MC heading
    if (/^(Level\s+[123]\s+Questions|Multiple\s+Choice\s+Questions)$/i.test(pt)) {
      flushQ();
      curLevel = pt;
      curSub = pt;
      continue;
    }
    // Detect numbered subsection heading like "1.1 Approximate Values" (only when NOT inside a question stem)
    if (!curQid && /^\d+\.\d+\s+[A-Z]/.test(pt) && pt.length < 95) {
      curSub = pt;
      continue;
    }
    const m = pt.match(qidRe);
    if (m) {
      flushQ();
      curQid = m[1].toUpperCase();
      curEntries = [];
      continue;
    }
    if (curQid) {
      // Stop collecting if a subsection heading appears right before next Q
      if (/^\d+\.\d+\s+[A-Z]/.test(pt) && pt.length < 90 && !/[.?]$/.test(pt)) {
        flushQ();
        curSub = pt;
        continue;
      }
      curEntries.push(e);
    }
  }
  flushQ();

  // Atomic per-question verification for EVERY section!
  const verSummary = { pass: 0, warn: 0, fail: 0, ledger: [] };
  for (const sec of sections) {
    const vr = finalizeAndVerifySection(sec, bc);
    verSummary.pass += vr.passCount;
    verSummary.warn += vr.warnCount;
    verSummary.fail += vr.failCount;
    verSummary.ledger.push(...vr.ledger);
  }

  return { sections, mediaStats: qsStream.stats, verSummary };
}

/**
 * 2. Extract ONE Numbered Exercise Document (AddRev / Challenging / TSA / WS / CAK) question-by-question!
 * Handles:
 *   - Multi-part headers (Level 1 / Level 2 / Section A / Section B / Part A / Part B / Multiple Choice Questions)
 *   - Group instruction propagation ("In each of the following (1 – 4)...")
 *   - Skipping Key Points teaching notes cleanly
 *   - Pairing with verbatim Answer & Solution docs (including inline multi-space & MC key splitting!)
 */
async function extractNumberedExercise({
  bookCode, folder, chapterLabel, secPrefix, qPrefix,
  qsDocx, ansDocx, solDocx, bookRel, outSubDir, tag, skipVectors = false,
  isWorksheet = false, isCak = false, isTsa = false, wsPartCode = null,
}) {
  const imgOutDir = path.join(ROOT, bookRel, outSubDir, 'images');
  const imgWebPrefix = `${bookRel}/${outSubDir}/images`;
  const bc = bookCode.toLowerCase();

  const qsStream = await parseDocxToStream(qsDocx, { imgOutDir, imgWebPrefix, tag: `${tag}_q`, skipVectors });
  const ansStream = ansDocx && fs.existsSync(ansDocx)
    ? await parseDocxToStream(ansDocx, { imgOutDir, imgWebPrefix, tag: `${tag}_a`, skipVectors: true, isMarkingScheme: isCak })
    : null;
  const solStream = solDocx && fs.existsSync(solDocx)
    ? await parseDocxToStream(solDocx, { imgOutDir, imgWebPrefix, tag: `${tag}_s`, skipVectors: true, isMarkingScheme: isCak })
    : null;

  // Helper: parse numbered answer/solution stream into Map<partKey::num, PortableText[]>
  function indexNumberedMap(stream) {
    const map = new Map();
    if (!stream) return map;
    let sliceEntries = stream.entries;
    if (wsPartCode) {
      // Slice ONLY the sub-section for this worksheet (e.g. "Basic Worksheet 2.2A" or "2.2A")
      const esc = wsPartCode.replace(/\./g, '\\.');
      const startRe = new RegExp(`(?:Basic|Enhanced)?\\s*(?:Worksheet)?\\s*${esc}(?![A-Z0-9])`, 'i');
      const nextWsRe = /^(?:(?:Basic|Enhanced)\s+Worksheet\s+)?\d{1,2}\.\d+[A-Z]?\b/i;
      const sIdx = sliceEntries.findIndex(e => startRe.test(e.plain) && e.plain.length < 48);
      if (sIdx >= 0) {
        let eIdx = sliceEntries.length;
        for (let k = sIdx + 1; k < sliceEntries.length; k++) {
          if (nextWsRe.test(sliceEntries[k].plain) && sliceEntries[k].plain.length < 48 && !startRe.test(sliceEntries[k].plain)) {
            eIdx = k;
            break;
          }
        }
        sliceEntries = sliceEntries.slice(sIdx + 1, eIdx);
      }
    }
    let curPart = 'MAIN';
    let curNum = null;
    for (const e of sliceEntries) {
      const pt = e.plain;
      if (/^Multiple\s+Choice/i.test(pt)) { curPart = 'MC'; curNum = null; continue; }
      if (/^Level\s+1\b/i.test(pt)) { curPart = 'L1'; curNum = null; continue; }
      if (/^Level\s+2\b/i.test(pt)) { curPart = 'L2'; curNum = null; continue; }
      if (/^Section\s+A\b/i.test(pt)) { curPart = 'A'; curNum = null; continue; }
      if (/^Section\s+B\b/i.test(pt)) { curPart = 'B'; curNum = null; continue; }

      // Multi-column inline MC answer key line like "1. D   2. B   3. C   4. B" or "1.D 2.B"
      const multiMc = [...pt.matchAll(/(?:^|\s)(\d{1,2})\.?\s*([A-D])(?=\s|$|\d)/g)];
      if (multiMc.length >= 2 && pt.replace(/(\d{1,2})\.?\s*[A-D]/g, '').replace(/\s+/g, '').length === 0) {
        for (const mm of multiMc) {
          const k = `${curPart}::${parseInt(mm[1], 10)}`;
          map.set(k, tokensToPortableText([{ type: 'text', text: mm[2], marks: [] }], makeKey));
          map.set(`ANY::${parseInt(mm[1], 10)}`, tokensToPortableText([{ type: 'text', text: mm[2], marks: [] }], makeKey));
        }
        continue;
      }

      // Split paired / multi-column numbered answer lines (e.g. "1. yes\t2. yes" or "13. $25u^2-16$   14. $x^2-9y^2$")
      const splitPairedAnswerLine = (tokens) => {
        const segments = [];
        let cur = [];
        let prevWasGap = true;
        const pushCur = () => {
          // trim trailing spaces/tabs
          while (cur.length && (cur[cur.length - 1].type === 'tab' || (cur[cur.length - 1].type === 'text' && !cur[cur.length - 1].text.trim()))) {
            cur.pop();
          }
          if (cur.length) segments.push(cur);
          cur = [];
        };
        for (let ti = 0; ti < tokens.length; ti++) {
          const tk = tokens[ti];
          if (tk.type === 'tab') {
            prevWasGap = true;
            cur.push(tk);
            continue;
          }
          if (tk.type === 'text') {
            const raw = tk.text || '';
            // If this text contains a gap followed by "N. " (either at start after a tab/gap, or after 2+ spaces inside text)
            const splitRe = /(?:^|\t|\s{2,})(\d{1,2})\.(?!\d)\s*/g;
            let last = 0, mm, found = false;
            while ((mm = splitRe.exec(raw)) !== null) {
              const numVal = parseInt(mm[1], 10);
              const isAtStart = mm.index === 0;
              if (numVal < 1 || numVal > 80) continue;
              if (isAtStart && !prevWasGap) continue;
              // Skip if this is just a decimal or trailing dot at end with no content? No, allow inline split if followed by content or next token
              const hasGapBefore = !isAtStart || prevWasGap;
              if (!hasGapBefore) continue;
              // Avoid splitting "(a) 1. ..." style subpart text only when preceded by non-gap
              if (mm.index > last) {
                const beforeTxt = raw.slice(last, mm.index);
                if (beforeTxt.trim() || cur.length) {
                  cur.push({ ...tk, text: beforeTxt });
                }
              }
              if (segments.length > 0 || cur.some(c => c.type !== 'tab' && (c.type !== 'text' || c.text.trim()))) {
                pushCur();
              } else {
                cur = [];
              }
              const afterStart = mm.index + mm[0].length;
              cur.push({ type: '__qmark__', num: numVal });
              last = afterStart;
              found = true;
              prevWasGap = false;
            }
            if (found) {
              const tail = raw.slice(last);
              if (tail) {
                cur.push({ ...tk, text: tail });
                prevWasGap = /\s{2,}$/.test(tail);
              }
              continue;
            }
            prevWasGap = /\s{2,}$/.test(raw);
            cur.push(tk);
            continue;
          }
          prevWasGap = false;
          cur.push(tk);
        }
        pushCur();
        // Only treat as paired split if we have >= 2 distinct __qmark__ segments with ascending numbers
        const marked = segments.filter(seg => seg[0]?.type === '__qmark__');
        if (marked.length >= 2) {
          let ascending = true;
          for (let i = 1; i < marked.length; i++) {
            if (marked[i][0].num <= marked[i - 1][0].num) { ascending = false; break; }
          }
          if (ascending) return marked;
        }
        return null;
      };

      const pairedSegs = splitPairedAnswerLine(e.tokens || []);
      if (pairedSegs) {
        for (const seg of pairedSegs) {
          const nVal = seg[0].num;
          const bodyTokens = seg.slice(1);
          const blocks = tokensToPortableText(bodyTokens, makeKey);
          const k = `${curPart}::${nVal}`;
          map.set(k, blocks);
          map.set(`ANY::${nVal}`, blocks);
          curNum = nVal;
        }
        // After a paired inline answer line, clear curNum so stray lines don't append incorrectly to the second column unless truly single-question
        curNum = pairedSegs[pairedSegs.length - 1][0].num;
        continue;
      }

      // Standard numbered answer start: "12. ..." (or TSA typo "12C")
      const mStart = pt.match(/^(\d{1,2})\.(?!\d)\s*(.*)$/) || (isTsa ? pt.match(/^(\d{1,2})([A-D])$/) : null);
      if (mStart) {
        curNum = parseInt(mStart[1], 10);
        const k = `${curPart}::${curNum}`;
        const cloned = (e.tokens || []).map(t => ({ ...t }));
        // Strip leading "N. " cleanly from first text token (preserving bold/italic/underline marks on remaining text)
    if (cloned[0]?.type === 'text') cloned[0].text = cloned[0].text.replace(/^\s*\d{1,2}\.?\s*/, '');
        const blocks = tokensToPortableText(cloned, makeKey);
        map.set(k, blocks);
        map.set(`ANY::${curNum}`, blocks);
        continue;
      }
      if (curNum != null) {
        const k = `${curPart}::${curNum}`;
        const blocks = tokensToPortableText(e.tokens || [], makeKey);
        map.set(k, [...(map.get(k) || []), ...blocks]);
        map.set(`ANY::${curNum}`, [...(map.get(`ANY::${curNum}`) || []), ...blocks]);
      }
    }
    return map;
  }

  const ansMap = indexNumberedMap(ansStream);
  const solMap = indexNumberedMap(solStream);

  // For TSA docs, answers live at the bottom of qsDocx under "Answers"!
  let qEntries = qsStream.entries;
  if (isTsa) {
    const ansIdx = qEntries.findIndex(e => /^Answers?$/i.test(e.plain));
    if (ansIdx >= 0) {
      const tsaAnsMap = indexNumberedMap({ entries: qEntries.slice(ansIdx + 1) });
      for (const [k, v] of tsaAnsMap) ansMap.set(k, v);
      qEntries = qEntries.slice(0, ansIdx);
    }
  }

  // Walk question entries, tracking section parts, group instructions, and numbered questions!
  const sections = [];
  let curPartCode = isTsa ? 'A' : (folder === 'Additional Revision Exercises' ? 'L1' : (folder === 'Challenging Exercises' ? 'C' : 'MAIN'));
  let curPartLabel = isTsa ? 'Section A' : (folder === 'Additional Revision Exercises' ? 'Level 1' : (folder === 'Challenging Exercises' ? 'Conventional Questions' : ''));
  let inKeyPoints = isWorksheet;
  let activeGroupInstr = null; // { from, to, blocks }
  let curQNum = null;
  let curQEntries = [];

  const getOrCreateSec = () => {
    const id = curPartLabel ? `${secPrefix}-${curPartCode.toLowerCase()}` : secPrefix;
    let s = sections.find(x => x.id === id);
    if (!s) {
      const cp = [folder, chapterLabel];
      if (curPartLabel) cp.push(curPartLabel);
      s = { id, title: curPartLabel ? `${chapterLabel} - ${curPartLabel}` : chapterLabel, chapterPath: cp, sourceDoc: path.basename(qsDocx), questions: [] };
      sections.push(s);
    }
    return s;
  };

  const flushQ = () => {
    if (curQNum == null || !curQEntries.length) return;
    const { stemBlocks, optionsArr } = assembleQuestionBody(curQEntries);
    // Prepend active group instruction if this question falls in [from..to]
    if (activeGroupInstr && curQNum >= activeGroupInstr.from && curQNum <= activeGroupInstr.to) {
      stemBlocks.unshift(...JSON.parse(JSON.stringify(activeGroupInstr.blocks)));
    }

    const ansBlocks = ansMap.get(`${curPartCode}::${curQNum}`) || ansMap.get(`ANY::${curQNum}`) || [];
    const solBlocks = solMap.get(`${curPartCode}::${curQNum}`) || solMap.get(`ANY::${curQNum}`) || [];
    const numStr = curPartLabel
      ? `${qPrefix}-${curPartCode}-${String(curQNum).padStart(2, '0')}`
      : `${qPrefix}-${String(curQNum).padStart(2, '0')}`;

    let type = 'short_answer';
    let rightIdx = 0;
    let finalAns = ansBlocks;
    let finalSol = solBlocks;
    if (optionsArr) {
      rightIdx = detectMcAnswerIndex(ansBlocks) || detectMcAnswerIndex(solBlocks);
      if (rightIdx >= 1 && rightIdx <= 4) {
        type = 'single_choice';
        finalAns = [];
      }
    }
    if (type === 'short_answer' && finalAns.length === 0 && finalSol.length > 0) {
      finalAns = finalSol;
      finalSol = [];
    }

    const qObj = buildQuestionObj({
      num: numStr,
      type,
      stemBlocks,
      optBlocksArr: optionsArr,
      rightIdx1Based: rightIdx,
      ansBlocks: finalAns,
      solBlocks: finalSol,
    });
    if (curQEntries.some(e => e.layoutHint === 'figure-right') && stemBlocks.some(b => b._type === 'image')) {
      qObj.layout = { mode: 'figure-right', figScope: 'all', figWidthPct: 35, sourceDoc: path.basename(qsDocx) };
    } else {
      qObj.layout = { sourceDoc: path.basename(qsDocx) };
    }
    getOrCreateSec().questions.push(qObj);
    curQNum = null;
    curQEntries = [];
  };

  for (const e of qEntries) {
    const pt = e.plain;
    // Skip boilerplate headers/footers
    if (/^(Name:|Class:|Time\s+allowed|~\s*End\s+of|—\s*End\s+of|©\s*Pearson|Junior\s+Secondary\s+Mathematics|MSS\d|KS\d)/i.test(pt)) {
      continue;
    }
    if (isWorksheet && /^Key\s+Points/i.test(pt)) { inKeyPoints = true; continue; }

    // Section transitions
    if (/^Level\s+1\b/i.test(pt) && pt.length < 30) { flushQ(); curPartCode = 'L1'; curPartLabel = 'Level 1'; activeGroupInstr = null; continue; }
    if (/^Level\s+2\b/i.test(pt) && pt.length < 30) { flushQ(); curPartCode = 'L2'; curPartLabel = 'Level 2'; activeGroupInstr = null; continue; }
    if (/^Multiple\s+Choice\s+Questions$/i.test(pt)) { flushQ(); curPartCode = 'MC'; curPartLabel = 'Multiple Choice Questions'; activeGroupInstr = null; continue; }
    if (isTsa && /^Section\s+A\b/i.test(pt)) { flushQ(); curPartCode = 'A'; curPartLabel = 'Section A'; activeGroupInstr = null; continue; }
    if (isTsa && /^Section\s+B\b/i.test(pt)) { flushQ(); curPartCode = 'B'; curPartLabel = 'Section B'; activeGroupInstr = null; continue; }
    if (isCak && /^(?:Part\s+[AB]|Section\s+[AB])\b/i.test(pt)) { flushQ(); activeGroupInstr = null; continue; }

    // Strip Pearson margin callout prefixes ("~ Example 1.1", "EYA", "NF") before matching question numbers!
    let cleanPt = pt.replace(/^(?:~\s*Example\s+\d+\.\d+\s*|EYA\s*|NF\s*)+/i, '').trim();
    const cleanedTokens = (e.tokens || []).map(t => ({ ...t }));
    if (cleanPt !== pt && cleanedTokens[0]?.type === 'text') {
      cleanedTokens[0].text = cleanedTokens[0].text.replace(/^\s*(?:~\s*Example\s+\d+\.\d+\s*|EYA\s*|NF\s*)+/i, '');
    }

    // Group instruction detection: ends with "(1 – 4)" or "For questions 1 – 5, ..."
    const mGrp = cleanPt.match(/\(\s*(\d{1,2})\s*[–\-−]\s*(\d{1,2})\s*\)\s*$/) || cleanPt.match(/For\s+questions\s+(\d{1,2})\s*[–\-−]\s*(\d{1,2})/i);
    if (mGrp && !/^\d{1,2}\.(?!\d)/.test(cleanPt) && cleanPt.length >= 16) {
      flushQ();
      inKeyPoints = false;
      activeGroupInstr = {
        from: parseInt(mGrp[1], 10),
        to: parseInt(mGrp[2], 10),
        blocks: tokensToPortableText(cleanedTokens, makeKey),
      };
      continue;
    }

    // Worksheet Key Points boundary: skip ONLY Key Points prose bullets; NEVER drop real Q1..Q10 exercises!
    const hadExampleOrEya = cleanPt !== pt;
    if (isWorksheet && inKeyPoints) {
      const mAnyQ = cleanPt.match(/^(\d{1,2})\.(?!\d)\s*(.*)$/);
      const isKeyNote = /^(?:Recognise|Learn|Understand|A\s+polyhedron\s+is|A\s+solid\s+has\s+uniform|A\s+circle\s+is|A\s+line\s+segment\s+\(say|The\s+angle\s+shown\s+in\s+the\s+figure\s+can\s+be\s+named|2-D\s+representation\s+of|Types\s+of\s+|Maximum\s+absolute\s+error|Absolute\s+error\s+is|The\s+degree\s+of\s+accuracy|The\s+finer\s+the\s+scale|\(i\)\s+Lower\s+limit)/i;
      if (mAnyQ && !isKeyNote.test(mAnyQ[2]) && (hadExampleOrEya || parseInt(mAnyQ[1], 10) === 1 || (curQNum != null && parseInt(mAnyQ[1], 10) === curQNum + 1))) {
        inKeyPoints = false;
      } else {
        continue;
      }
    }

    // Numbered question boundary: "1. ..." (strictly avoids decimals like "1.5" and subparts "(a)")
    const mQ = cleanPt.match(/^(\d{1,2})\.(?!\d)\s*(.*)$/);
    if (mQ) {
      const n = parseInt(mQ[1], 10);
      // In worksheets, if "1." restarts while curQNum >= 1 (e.g. after 1-5 Key Points bullets), discard earlier Key Points bullets!
      if (isWorksheet && n === 1 && curQNum != null) {
        const s = getOrCreateSec();
        const prevIsKeyPoints = curQNum <= 5 && (
          hadExampleOrEya ||
          s.questions.every(q => {
            const ptxt = q.data?.exercise?.item_list?.[0]?.plain_text || '';
            return !/\?/.test(ptxt) && !/\b(?:Find|Calculate|Evaluate|Simplify|Expand|Factoriz|Solve|Complete|Determine|State|Write|Draw|Plot|Construct|Express|Convert|Prove|Show that|Check whether|Refer to|In each of the following)\b/i.test(ptxt);
          }) ||
          /\b(?:e\.g\.|can be (?:found|written|expressed|solved)|is called|are called)\b/i.test((curQEntries.map(x => x.plain).join(' ')))
        );
        if (prevIsKeyPoints) {
          curQNum = null;
          curQEntries = [];
          s.questions = [];
        }
      }
      // Accept sequential start (1, or curQNum+1..curQNum+4, or restarting at 1 in new part)
      const isPlausible = (curQNum == null && n >= 1 && n <= 35) || (curQNum != null && n > curQNum && n <= curQNum + 4);
      if (isPlausible) {
        flushQ();
        inKeyPoints = false;
        curQNum = n;
        // Strip leading "N. " cleanly from first text token
        if (cleanedTokens[0]?.type === 'text') cleanedTokens[0].text = cleanedTokens[0].text.replace(/^\s*\d{1,2}\.(?!\d)\s*/, '');
        curQEntries = [{ ...e, tokens: cleanedTokens }];
        continue;
      }
    }

    if (!inKeyPoints && curQNum != null) {
      curQEntries.push(e);
    }
  }
  flushQ();

  // Atomic per-question verification!
  const verSummary = { pass: 0, warn: 0, fail: 0, ledger: [] };
  for (const sec of sections) {
    const vr = finalizeAndVerifySection(sec, bc);
    verSummary.pass += vr.passCount;
    verSummary.warn += vr.warnCount;
    verSummary.fail += vr.failCount;
    verSummary.ledger.push(...vr.ledger);
  }

  return { sections, mediaStats: qsStream.stats, verSummary };
}

module.exports = {
  parseDocxToStream,
  extractQbwChapter,
  extractNumberedExercise,
  finalizeAndVerifySection,
};
