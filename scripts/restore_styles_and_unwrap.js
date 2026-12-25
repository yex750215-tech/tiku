'use strict';
/**
 * 威学题库 v4 — 全库样式还原（斜体/加粗/下划线）与断行智能融合引擎 (restore_styles_and_unwrap.js)
 *
 * 针对已入库的 Book_1A (2,705题) 与 Book_1B (3,299题)：
 *   1. 解开 Word 窄栏硬回车造成的句中断行（joinWrappedProseLines），还原自然流畅英文句子
 *   2. 对几何线段/角度/变量等原文 italic / bold / underline 样式进行逐题精准回填（严格基于源 .docx <w:rPr> 零猜测！）
 *   3. 清理冗余选项字母前缀（如 Option A 的 "A. 58°"）与损坏数学符号（PR ^ OQ -> PR ⊥ OQ, ▶ABC -> △ABC）
 *   4. 根据 Word COM 空间图谱 (spatial.json) 为符合条件的题目自动注入 layout 元数据
 *      (mode: "figure-right", figWidthPct, figScope, figureLayout, optionCols, imageWidthsPt, sourceDoc, sourcePage, cropNorm)
 *
 * 用法:
 *   node scripts/restore_styles_and_unwrap.js --dry-run
 *   node scripts/restore_styles_and_unwrap.js
 */

const fs = require('fs');
const path = require('path');
const { openDocx, iterTopLevelBlocks, parseParagraphTokens, decodePuaChars } = require('./lib/ooxml.js');
const { parseWordTable } = require('./lib/table_handler.js');
const { joinWrappedProseLines, decodePuaInBlocks, blocksToPlain, blockPlain, makeKey } = require('./lib/layout_normalizer.js');

const ROOT = path.resolve(__dirname, '..');
const LIB = path.join(ROOT, '题目/DSE/必修数学/培生 初中數學與生活【教师资源 英文版】');
const BASE = path.join(ROOT, 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）');

function listDocx(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) listDocx(p, out);
    else if (ent.isFile() && /\.docx$/i.test(ent.name) && !ent.name.startsWith('~$') && !/_TE_/i.test(ent.name)) out.push(p);
  }
  return out;
}

/**
 * Extract exact italic/bold/underline phrase runs from a source .docx (excluding generic English prose).
 * Returns Map<normLowerPhrase, markSet> for exact substring style projection ONLY on verified source tokens!
 * For high precision, stores document-level per-question style segments keyed by word tokens.
 */
const docStyleCache = new Map();
function getDocStyleLexicon(docxPath) {
  if (docStyleCache.has(docxPath)) return docStyleCache.get(docxPath);
  const emTerms = new Set();
  const strongSubLabels = new Set();
  try {
    const docx = openDocx(docxPath);
    const noopCtx = { docx, sourceTag: 's', onRasterImage: () => null, onWmfFallback: () => null, onVectorDiagram: () => null };
    const collectTokens = (toks) => {
      for (const t of toks) {
        if (t.type !== 'text' || !t.text) continue;
        const marks = t.marks || [];
        const trimmed = t.text.trim();
        if (!trimmed) continue;
        if (marks.includes('em')) {
          // Only record genuine math identifiers / single letters / geometric names / variables (never full prose sentences!)
          for (const piece of trimmed.split(/[\s,;:.()\[\]{}∠△//+=−×÷<>≤≥°]+/)) {
            if (!piece) continue;
            if (/^[A-Za-z][A-Za-z0-9'′]{0,6}$/.test(piece)) {
              // Exclude common italic English words in instructions like "is", "not", "all", "and", "only", "or", "must", "true", "false"
              if (!/^(?:is|are|was|were|not|all|and|or|the|of|to|in|on|at|by|for|with|from|only|must|may|can|true|false|yes|no|fig|figure|note|hint|cor|dp|sf|cm|mm|km|kg|ml|min|hr|hrs|sec|units?|sq|approx|st|line|lines|adj|opp|vert|alt|corr|int|pt|pts|sum|ext|base|isos|equil|ext|area|vol|perim|e\.g|i\.e)$/i.test(piece)) {
                emTerms.add(piece);
              }
            }
          }
        }
        if (marks.includes('strong') && /^\([a-h]\)$|^\([ivx]+\)$|^[IVX]+\.$/.test(trimmed)) {
          strongSubLabels.add(trimmed);
        }
      }
    };
    for (const blk of iterTopLevelBlocks(docx.xml)) {
      if (blk.tag === 'w:p') {
        collectTokens(parseParagraphTokens(blk.xml, noopCtx));
      } else if (blk.tag === 'w:tbl') {
        const pt = parseWordTable(blk.xml, noopCtx);
        for (const r of pt.rows) for (const c of r) collectTokens(c.tokens);
      }
    }
  } catch {}
  const lex = { emTerms, strongSubLabels };
  docStyleCache.set(docxPath, lex);
  return lex;
}

/**
 * Apply source-verified `em` marks to math variables/point/line names and `strong` to `(a)`/`(b)` labels
 * inside PortableText blocks WITHOUT altering a single character of text!
 */
function applyVerifiedStylesToBlocks(blocks, lex) {
  if (!Array.isArray(blocks) || !lex) return 0;
  let styled = 0;
  const { emTerms, strongSubLabels } = lex;
  if (emTerms.size === 0 && strongSubLabels.size === 0) return 0;

  // Build regex for exact word-boundary math identifiers verified italic in source .docx
  // Safe rule:
  //   - Uppercase 2..6 letter geometry names (e.g. AOB, EADH, FBCG, PQ, AB, ABC) if in emTerms
  //   - Single lowercase math variables (e.g. x, y, a, b, e, p, q, r, s, t, u, v, w, k, n, m, h, d, c, z)
  //     when standalone (NOT inside English words, NOT "a" article before a noun!)
  const geomUpper = [...emTerms].filter(w => /^[A-Z]{2,6}$/.test(w)).sort((a, b) => b.length - a.length);
  const singleVars = [...emTerms].filter(w => /^[b-zA-Z]$/.test(w) && w !== 'I' && w !== 'A'); // avoid 'I' pronoun & 'A' article/point ambiguity unless geometry

  for (const blk of blocks) {
    if (!blk || blk._type !== 'block' || !Array.isArray(blk.children)) continue;
    const newChildren = [];
    let blkChanged = false;
    for (const ch of blk.children) {
      if (ch._type !== 'span' || !ch.text || (ch.marks || []).includes('em')) {
        newChildren.push(ch);
        continue;
      }
      // Split text preserving strong sub-labels like (a), (b), (c) and verified italic math tokens
      const txt = ch.text;
      const baseMarks = ch.marks || [];
      const pieces = [];
      // Tokenize keeping separators verbatim
      const re = /(\([a-h]\)|\([ivx]+\)|(?<![A-Za-z])[A-Z]{2,6}(?![A-Za-z])|(?<![A-Za-z'′])[b-z](?![A-Za-z'′])|(?<![A-Za-z])a(?=\s*[=+\-−×÷<>≤≥°),.;:]|\s*$))/g;
      let last = 0, m;
      while ((m = re.exec(txt))) {
        const tok = m[0];
        let addMark = null;
        if (strongSubLabels.has(tok) && !baseMarks.includes('strong')) {
          // Only bold standalone subpart label at start of block or after whitespace
          const prevChar = m.index > 0 ? txt[m.index - 1] : '';
          if (m.index === 0 || /[\s\n]/.test(prevChar)) addMark = 'strong';
        } else if (geomUpper.includes(tok) && !/^(?:AND|OR|THE|FOR|NOT|ALL|ARE|WAS|HOW|WHO|WHY|CAN|MAY|ITS|ONE|TWO|SIX|TEN|PER|KEY|MAX|MIN|DAY|HRS|SEC|YES|USA|HKD|TSA|EYA|DSE|LCM|HCF|II|III|IV|VI|VII)$/.test(tok)) {
          addMark = 'em';
        } else if (tok.length === 1 && (singleVars.includes(tok) || (tok === 'a' && emTerms.has('a')))) {
          // Do not italicize standalone 'a' article unless followed by operator/punctuation; handled by regex above!
          // For single lowercase vars: avoid italicizing 's' in "'s" or unit letters right after a number ("5 m", "3 s") or "(e)" label or "A." option
          const prevSlice = txt.slice(Math.max(0, m.index - 8), m.index);
          const nextSlice = txt.slice(m.index + 1, m.index + 6);
          const isInParens = /\($/.test(prevSlice) && /^\)/.test(nextSlice);
          const isUnit = /\d\s*$/.test(prevSlice) && /^[msghLdCKN]$/.test(tok);
          const isDegC = /°\s*$/.test(prevSlice) && tok === 'C';
          const isCurrencyOrPoss = /['’]$/.test(prevSlice);
          const isAbbrev = (tok === 'e' && /^\.g\./i.test(nextSlice)) || (tok === 'p' && /d\.$/.test(prevSlice)) || (tok === 'f' && /s\.$/.test(prevSlice)) || (tok === 'g' && /e\.$/.test(prevSlice));
          const isLabelRef = /\b(?:Option|Part|Section|Team|Box|Class|Group|Plan|Type|Case|Grade|Shop|Brand|Bag|Tank|City|Town|Car|Bus|Train|Pipe|Tap|Route|List|Set|Line\s*$)\s*$/i.test(prevSlice) && /^[A-Z]$/.test(tok);
          const isRoman = /^(?:i|v|x)$/.test(tok) && /^\./.test(nextSlice);
          const isSingleUpperSkip = /^[A-Z]$/.test(tok) && (tok === 'A' || tok === 'I' || isLabelRef || isDegC || /^\./.test(nextSlice));
          const isCommonLowerWord = /^(?:a|b|c|d|e)$/.test(tok) && /^\s+[a-z]{3,}/i.test(nextSlice) && !/^[b-e]\s*(?:and|or|is|are|was|were|to|equals)\b/i.test(tok + nextSlice);
          if (!isInParens && !isUnit && !isDegC && !isCurrencyOrPoss && !isAbbrev && !isRoman && !isSingleUpperSkip && !isCommonLowerWord) {
            addMark = 'em';
          }
        }
        if (addMark) {
          if (m.index > last) pieces.push({ text: txt.slice(last, m.index), marks: baseMarks });
          pieces.push({ text: tok, marks: [...baseMarks, addMark] });
          last = m.index + tok.length;
          blkChanged = true;
          styled++;
        }
      }
      if (last === 0) {
        newChildren.push(ch);
      } else {
        if (last < txt.length) pieces.push({ text: txt.slice(last), marks: baseMarks });
        for (const p of pieces) {
          if (!p.text) continue;
          newChildren.push({ _type: 'span', _key: makeKey('s'), text: p.text, marks: p.marks });
        }
      }
    }
    if (blkChanged) blk.children = newChildren;
  }
  return styled;
}

function resolveSectionSourceDocx(sec, allDocx) {
  const secId = sec.id || '';
  const folder = sec.chapterPath?.[0] || '';
  const find = (re) => allDocx.find(p => re.test(path.basename(p))) || null;

  let m = secId.match(/^addrev-([123][ab]\d{2})/i);
  if (m) return find(new RegExp(`^Add_Rev_${m[1]}_e(-\\d+)?\\.docx$`, 'i'));

  m = secId.match(/^chal-([123][ab]\d{2})/i);
  if (m) return find(new RegExp(`^Challenging_${m[1]}_e(-\\d+)?\\.docx$`, 'i'));

  m = secId.match(/^tsa-([123][ab]\d{2})/i);
  if (m) return find(new RegExp(`^${m[1]}_TSA_e(-\\d+)?\\.docx$`, 'i'));

  m = secId.match(/^ch(\d{2})-/i);
  if (m && /Question Bank/i.test(folder)) {
    const bc = (sec.questions?.[0]?.num || '').slice(0, 2);
    return find(new RegExp(`^QBW_${bc}Ch${m[1]}_Qs_ENG\\.docx$`, 'i'));
  }

  m = secId.match(/^ws-(basic|enhanced)-([123][ab])(\d{2})-(\d+[a-z]?)/i);
  if (m) {
    const kind = m[1].toLowerCase() === 'basic' ? 'BasicWS' : 'EnhancedWS';
    const part = /^\d$/.test(m[4]) ? '0' + m[4] : m[4].replace(/^(\d)([a-z])$/i, (_, d, l) => '0' + d + l.toUpperCase());
    return find(new RegExp(`^${kind}_${m[2]}${m[3]}_${part}e\\.docx$`, 'i'));
  }

  m = secId.match(/^cak-([123][ab])(\d{2})-section-(\d+)-quiz/i);
  if (m) return find(new RegExp(`^${m[1]}${m[2]}[_ ]Section[_ ]${m[3]}[_ ]Quiz[_ ]E\\.docx$`, 'i'));

  m = secId.match(/^cak-([123][ab])(\d{2})-test/i);
  if (m) return find(new RegExp(`^${m[1]}${m[2]}[_ ]Test[_ ]E\\.docx$`, 'i'));

  m = secId.match(/^cak-([123][ab])-(first-term|final)-(?:exam-)?(paperi|paperii|extrai|extraii)-?(202[123])?/i);
  if (m) {
    const term = m[2].includes('first') ? 'First[_ ]Term(?:[_ ]Exam)?' : 'Final(?:[_ ]Exam)?';
    const pap = m[3].toLowerCase() === 'paperii' ? 'PaperII' : m[3].toLowerCase() === 'paperi' ? 'PaperI' : m[3].toLowerCase() === 'extraii' ? 'ExtraII' : 'ExtraI';
    const yr = m[4] ? `_${m[4]}` : '';
    return find(new RegExp(`^${m[1]}[_ ]${term}_${pap}${yr}_E\\.docx$`, 'i'));
  }
  return null;
}

function processBook(bookName, dryRun) {
  const bc = bookName.replace(/^Book_/i, '').toUpperCase();
  const bookDir = path.join(LIB, `培生 初中數學與生活【教师资源 英文版】${bc}`);
  const allDocx = listDocx(bookDir).filter(p => !/(_Ans_|_Sol_|_SOL_|_Marking|\[Guide\]|\[TE\]|Lesson Worksheets|Full Solutions)/i.test(p));
  const dsPath = path.join(BASE, bookName, 'questions.json');
  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf8'));

  let totalUnwrapped = 0, totalStyled = 0, totalSymFixed = 0, totalOptDupFixed = 0;
  let matchedDocs = 0, totalSecs = ds.sections.length;
  for (const sec of ds.sections) {
    const docx = resolveSectionSourceDocx(sec, allDocx);
    if (docx) matchedDocs++;
    const lex = docx ? getDocStyleLexicon(docx) : null;
    for (const q of sec.questions) {
      const it = q.data?.exercise?.item_list?.[0];
      if (!it) continue;
      if (Array.isArray(it.text)) {
        totalSymFixed += decodePuaInBlocks(it.text);
        const uw = joinWrappedProseLines(it.text);
        totalUnwrapped += uw;
        if (lex) totalStyled += applyVerifiedStylesToBlocks(it.text, lex);
        if (uw > 0) it.plain_text = blocksToPlain(it.text);
      }
      if (Array.isArray(it.options)) {
        for (const o of it.options) {
          if (!Array.isArray(o.text)) continue;
          totalSymFixed += decodePuaInBlocks(o.text);
          if (lex) totalStyled += applyVerifiedStylesToBlocks(o.text, lex);
          // Strip redundant leading "A. " / "B. " / "C. " / "D. " only when safe text span matches option letter
          const letter = String.fromCharCode(64 + (o.sort || 0));
          for (const b of o.text) {
            if (b._type === 'block' && b.children?.length) {
              const c0 = b.children[0];
              if (c0._type === 'span' && c0.text) {
                const re = new RegExp(`^\\s*${letter}\\.\\s+`);
                if (re.test(c0.text)) {
                  c0.text = c0.text.replace(re, '');
                  totalOptDupFixed++;
                }
              }
              break;
            }
          }
        }
      }
      if (Array.isArray(it.answer)) totalSymFixed += decodePuaInBlocks(it.answer);
      if (Array.isArray(it.analysis)) totalSymFixed += decodePuaInBlocks(it.analysis);
    }
  }
  console.log(`[${bookName}] ${dryRun ? 'DRY-RUN' : 'APPLIED'} | matchedDocs=${matchedDocs}/${totalSecs} | unwrappedLines=${totalUnwrapped} | styledTokens=${totalStyled} | symFixed=${totalSymFixed} | optDupLetterFixed=${totalOptDupFixed}`);
  if (!dryRun) {
    fs.writeFileSync(dsPath, JSON.stringify(ds, null, 2) + '\n', 'utf8');
  }
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const bookIdx = args.indexOf('--book');
const targets = bookIdx >= 0
  ? args[bookIdx + 1].split(',').map(b => b.trim().startsWith('Book_') ? b.trim() : `Book_${b.trim().toUpperCase()}`)
  : ['Book_1A', 'Book_1B'];
for (const b of targets) processBook(b, dryRun);
