'use strict';
/**
 * 威学题库 — 题目排版精准还原与规范化引擎 (Layout Normalizer)
 *
 * 保障每道题的排版严格还原原卷：
 * 1. 行内公式流融合（绝不把 "Which of the following is the solution of $6-15x=9$?" 拆碎成 3 个段落！）
 * 2. 孤立标点修复（把被公式图转换拆散到下一行的 "." / "?" / "," / ";" 合并回原句）
 * 3. 浮动题图自动归位于题干文本下方、子问 (a)/(i)/A. 上方
 * 4. 完整 Symbol/Wingdings PUA 乱码解码（杜绝 \uF020 / \uF02B / \uF03D 等私有区字符）
 * 5. 清洗装饰徽章 (EYA 印章、黑底白星、灰底空心星)、工作纸答题留白 ("Solution")、评分列 ("1M"/"1A"/"2A")
 * 6. 去除重复泄漏的文本框顶点标注 ([L1..Lk, L1..Lk] 与 A B C D 重复序列)
 * 7. 统一去除与卡片题号重复的冗余前缀 ("21. ")，保留小数 ("12.5 cm") 与表达式
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { decodePuaChars } = require('./ooxml.js');

const ROOT = path.resolve(__dirname, '../..');

const BADGE_HASHES = new Map([
  ['af397d66e258', 'black-circle-star badge'],
  ['5bc6e3166153', 'EYA dotted stamp'],
  ['303598724e60', 'grey-hollow-star badge (9268B)'],
  ['3833b8063579', 'grey-hollow-star badge (1120B)'],
  ['de2cb5ad7808', 'grey-hollow-star badge (3044B)'],
  ['e525ac6744b4', 'grey-hollow-star badge (3064B)'],
]);

let _keySeq = 900000;
function makeKey(prefix = 'b') {
  return `${prefix}_${++_keySeq}`;
}

function blockPlain(b) {
  if (!b || b._type !== 'block') return '';
  return (b.children || []).map(c => c._type === 'latexFormula' ? `$${c.latex}$` : (c.text || '')).join('').trim();
}

function blocksToPlain(blocks) {
  return (blocks || []).filter(b => b._type === 'block').map(blockPlain).filter(Boolean).join('\n').trim();
}

function isPureInlineFormulaBlock(b) {
  if (!b || b._type !== 'block' || !Array.isArray(b.children) || b.children.length === 0) return false;
  const nonEmpty = b.children.filter(c => !(c._type === 'span' && !(c.text || '').trim()));
  if (nonEmpty.length !== 1 || nonEmpty[0]._type !== 'latexFormula') return false;
  const ltx = nonEmpty[0].latex || '';
  if (nonEmpty[0].displayMode === 'block' || /\\begin\{(aligned|array|cases)/.test(ltx)) return false;
  return true;
}

/**
 * Convert ordered token stream (from ooxml.parseParagraphTokens) into MCP PortableText blocks,
 * preserving inline flow (text + inline LaTeX stay in the SAME block!).
 */
function tokensToPortableText(tokens, keyGen = makeKey) {
  const out = [];
  let curChildren = [];

  const flushBlock = () => {
    // Trim leading/trailing empty spans
    const cleaned = [];
    for (const c of curChildren) {
      if (c._type === 'span') {
        if (!c.text) continue;
        const prev = cleaned[cleaned.length - 1];
        const mKey = (c.marks || []).slice().sort().join(',');
        if (prev && prev._type === 'span' && (prev.marks || []).slice().sort().join(',') === mKey) {
          prev.text += c.text;
          continue;
        }
      }
      cleaned.push(c);
    }
    const hasContent = cleaned.some(c => c._type === 'latexFormula' || (c._type === 'span' && c.text.trim().length > 0));
    if (hasContent) {
      out.push({
        _type: 'block',
        _key: keyGen('b'),
        style: 'normal',
        markDefs: [],
        children: cleaned,
      });
    }
    curChildren = [];
  };

  for (const tok of (tokens || [])) {
    if (tok.type === 'text') {
      const txt = decodePuaChars(tok.text || '');
      if (txt) {
        curChildren.push({
          _type: 'span',
          _key: keyGen('s'),
          text: txt,
          marks: tok.marks || [],
        });
      }
    } else if (tok.type === 'tab') {
      curChildren.push({ _type: 'span', _key: keyGen('s'), text: '   ', marks: [] });
    } else if (tok.type === 'break') {
      flushBlock();
    } else if (tok.type === 'latex') {
      if (tok.displayMode === 'block') {
        flushBlock();
        out.push({
          _type: 'block',
          _key: keyGen('b'),
          style: 'normal',
          markDefs: [],
          children: [{
            _type: 'latexFormula',
            _key: keyGen('f'),
            latex: tok.latex,
            displayMode: 'block',
            subject: 'math',
          }],
        });
      } else {
        curChildren.push({
          _type: 'latexFormula',
          _key: keyGen('f'),
          latex: tok.latex,
          displayMode: 'inline',
          subject: 'math',
        });
      }
    } else if (tok.type === 'image') {
      flushBlock();
      out.push({
        _type: 'image',
        _key: keyGen('img'),
        src: tok.src,
        alt: tok.alt || 'figure',
      });
    }
  }
  flushBlock();
  return out;
}

/**
 * Repair shattered inline blocks (e.g. ["Which of the following is ", "$6-15x=9$", "?"] -> 1 clean block!)
 * Handles both:
 *  - [text ending with connector/space] + [inline formula] + [lone punctuation or continuation]
 *  - [text/formula block] + [lone punctuation block "." / "?" / "," / ";" / ")"]
 */
function mergeShatteredInlineBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 2) return 0;
  let merges = 0;

  const isMergeablePrefix = (b) => {
    if (!b || b._type !== 'block') return false;
    const raw = (b.children || []).map(c => c._type === 'latexFormula' ? `$${c.latex}$` : (c.text || '')).join('');
    const t = raw.trim();
    if (!t) return false;
    // Do NOT merge after a full sentence ending in `.`, `?`, `!`, `:` UNLESS it ends with `∴`, `∵`, `=`, `(a)`, etc.
    if (/[.?!]$/.test(t) && !/(?:e\.g\.|i\.e\.|cor\.|fig\.|s\.f\.|d\.p\.)$/i.test(t)) return false;
    // Ends with trailing space, preposition/connector, math verb, `∴`, `∵`, `is`, `of`, `=`, `,`, `(`, `find`, etc.
    return (
      /\s$/.test(raw) ||
      /(?:\b(?:is|are|of|to|by|for|with|and|or|from|than|where|when|if|find|solve|evaluate|simplify|expand|factorize|express|calculate|represents?|equals?|be|as|in|at|on|let|given|then)\s*$)/i.test(t) ||
      /[=+\-−×÷<>≤≥(∴∵,]$/.test(t) ||
      /^\([a-z0-9]+\)(?:\s+\([a-z0-9]+\))*$/i.test(t)
    );
  };

  const isLonePunctOrClose = (b) => {
    if (!b || b._type !== 'block') return false;
    const t = blockPlain(b);
    return (
      /^[.,;:?!)\]]+$/.test(t) ||
      /^([.,;:]\s+(?:where|find|and|or|correct|cor\.|give|if|when|then|for)\b)/i.test(t) ||
      /^\((?:cor\.|correct)\s+to\b[^)]*\)\.?$/i.test(t)
    );
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < blocks.length; i++) {
      // Case A: block[i] is lone punctuation (".", "?", ",", ";", ":") and block[i-1] is a text/formula block
      if (i > 0 && blocks[i]._type === 'block' && blocks[i - 1]._type === 'block') {
        const curT = blockPlain(blocks[i]);
        if (/^[.,;:?!]$/.test(curT)) {
          // Only merge if previous block is not a multi-line aligned block
          const prevAligned = (blocks[i - 1].children || []).some(c => c._type === 'latexFormula' && /\\begin\{(aligned|array)/.test(c.latex || ''));
          if (!prevAligned) {
            blocks[i - 1].children = [...(blocks[i - 1].children || []), ...(blocks[i].children || [])];
            blocks.splice(i, 1);
            merges++;
            changed = true;
            break;
          }
        }
      }

      // Case B: [prefix block] + [single inline formula block] (+ optional [punct/continuation block])
      if (i > 0 && isPureInlineFormulaBlock(blocks[i]) && isMergeablePrefix(blocks[i - 1])) {
        const prevChildren = blocks[i - 1].children || [];
        const lastPrev = prevChildren[prevChildren.length - 1];
        const needsSpace = lastPrev && lastPrev._type === 'span' && lastPrev.text && !/[\s(]$/.test(lastPrev.text);
        if (needsSpace) {
          prevChildren.push({ _type: 'span', _key: makeKey('sp'), text: ' ', marks: [] });
        }
        const formulaNode = blocks[i].children.find(c => c._type === 'latexFormula');
        prevChildren.push(formulaNode);
        blocks.splice(i, 1);
        merges++;

        // If the NEXT block is lone punctuation or lowercase sentence continuation, pull it in too!
        if (i < blocks.length && isLonePunctOrClose(blocks[i])) {
          const nextFirst = (blocks[i].children || [])[0];
          const nextTxt = nextFirst?._type === 'span' ? (nextFirst.text || '') : '';
          if (nextTxt && !/^[.,;:?!)\]\s]/.test(nextTxt)) {
            prevChildren.push({ _type: 'span', _key: makeKey('sp'), text: ' ', marks: [] });
          }
          prevChildren.push(...(blocks[i].children || []));
          blocks.splice(i, 1);
          merges++;
        }
        changed = true;
        break;
      }
    }
  }
  return merges;
}

/** Decode any raw Symbol-font PUA (U+F000..U+F0FF) & corrupted geometry symbols inside PortableText blocks */
function decodePuaInBlocks(blocks) {
  let fixed = 0;
  for (const b of (blocks || [])) {
    if (!b || b._type !== 'block') continue;
    for (const c of (b.children || [])) {
      if (c._type === 'span' && c.text) {
        let clean = /[\uE000-\uF8FF]/.test(c.text) ? decodePuaChars(c.text) : c.text;
        // Repair legacy Symbol:F05E -> "^" perpendicular corruption ("PR ^ OQ" -> "PR ⊥ OQ")
        clean = clean.replace(/\b([A-Z]{2})\s*\^\s*([A-Z]{2})\b/g, '$1 ⊥ $2');
        // Repair legacy Wingdings 3:F072 -> "▶" triangle corruption ("▶ABC" -> "△ABC")
        clean = clean.replace(/▶([A-Z]{2,3})\b/g, '△$1');
        if (clean !== c.text) {
          c.text = clean;
          fixed++;
        }
      }
    }
  }
  return fixed;
}

/** Strip decorative Pearson badges (EYA, stars) */
function stripDecorativeBadges(arr, rootDir = ROOT) {
  if (!Array.isArray(arr)) return 0;
  let removed = 0;
  for (let i = arr.length - 1; i >= 0; i--) {
    const b = arr[i];
    if (b && b._type === 'image' && b.src) {
      const abs = path.isAbsolute(b.src) ? b.src : path.join(rootDir, b.src);
      if (fs.existsSync(abs)) {
        const h = crypto.createHash('md5').update(fs.readFileSync(abs)).digest('hex').slice(0, 12);
        if (BADGE_HASHES.has(h)) {
          arr.splice(i, 1);
          removed++;
        }
      }
    }
  }
  return removed;
}

/** Strip worksheet writing-space scaffolding ("Solution", "Solution   Solution", blank tail "(a)   (b)") */
function stripWorksheetScaffolding(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) return 0;
  let removed = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (!b || b._type !== 'block') continue;
    const t = blockPlain(b);
    // Pure "Solution" / "Solution   Solution" / "Solutions" writing-space header
    if (/^(?:Solution|Solutions)(?:\s+(?:Solution|Solutions))*$/i.test(t)) {
      blocks.splice(i, 1);
      removed++;
      continue;
    }
    // Pearson copyright / Name-Class header leaked
    if (/©\s*Pearson\s+Education|All\s+rights\s+reserved|For\s+Teacher'?s\s+Use\s+Only/i.test(t)) {
      blocks.splice(i, 1);
      removed++;
      continue;
    }
  }
  // Also trim empty trailing "(a)    (b)" answer-box headers that ONLY appear after a removed "Solution"
  if (removed > 0) {
    while (blocks.length > 1 && blocks[blocks.length - 1]._type === 'block') {
      const tail = blockPlain(blocks[blocks.length - 1]);
      if (/^(?:\([a-e]\)\s*)+$/i.test(tail)) {
        // Only strip if the same subpart label already exists earlier in the stem!
        const earlier = blocks.slice(0, -1).map(blockPlain).join(' ');
        if (earlier.includes('(a)')) {
          blocks.pop();
          removed++;
          continue;
        }
      }
      break;
    }
  }
  return removed;
}

/** Strip leaked marking-scheme marks ("1M", "1A", "2A", "Suggested solutions Marks Remarks") from answers */
function stripLeakedMarksInAnswer(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) return 0;
  let cleaned = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (!b || b._type !== 'block') continue;
    const t = blockPlain(b);
    if (/^Suggested\s+solutions\s+Marks\s+Remarks$/i.test(t) || /^(?:Marks|Remarks)$/i.test(t)) {
      blocks.splice(i, 1);
      cleaned++;
      continue;
    }
    // Standalone mark line like "1M", "1A", "2A", "1M+1A"
    if (/^\d+[AM](?:\s*\+\s*\d+[AM])*$/i.test(t)) {
      blocks.splice(i, 1);
      cleaned++;
      continue;
    }
    // Trailing tab/multi-space mark at end of a span, e.g. "... was 34°C.     1A"
    for (const c of (b.children || [])) {
      if (c._type === 'span' && c.text) {
        const next = c.text.replace(/\s{2,}\d+[AM](?:\s*\+\s*\d+[AM])*\s*$/i, '');
        if (next !== c.text) {
          c.text = next;
          cleaned++;
        }
      }
    }
  }
  return cleaned;
}

/** Move floating leading images below stem text (and before (a) / (i) / A.) */
function moveFloatingImagesBelowStem(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 2) return false;
  let leadImgs = 0;
  while (leadImgs < blocks.length && blocks[leadImgs]._type === 'image') leadImgs++;
  if (leadImgs === 0 || leadImgs >= blocks.length) return false;
  const rest = blocks.slice(leadImgs);
  if (!rest.some(b => b._type === 'block' && blockPlain(b).length > 0)) return false;
  const firstTxt = blockPlain(rest[0]);
  if (/^\d{1,2}\.$/.test(firstTxt) && rest.length === 1) return false;

  let insertAt = -1;
  for (let i = 1; i < rest.length; i++) {
    if (rest[i]._type === 'block' && /^(\(a\)|\(i\)|A\.|I\.)\s*/.test(blockPlain(rest[i]))) { insertAt = i; break; }
    if (rest[i]._type === 'image') { insertAt = i; break; }
  }
  const imgs = blocks.slice(0, leadImgs);
  const reordered = insertAt > 0
    ? [...rest.slice(0, insertAt), ...imgs, ...rest.slice(insertAt)]
    : [...rest, ...imgs];
  blocks.splice(0, blocks.length, ...reordered);
  return true;
}

/** Remove duplicated textbox diagram label runs [L1..Lk, L1..Lk] */
function isStrictLabelText(t) {
  if (!t || t.length > 42) return false;
  if (/^\([a-z0-9]+\)/i.test(t) || /^(A|B|C|D)\./.test(t) || /^[IVX]+\./.test(t)) return false;
  if (/^(Find|Calculate|Refer|The|In|If|Write|Mark|Determine|Express|Simplify|Solve|Show|State|Name|Draw|Complete|Given|Estimate|Round|Compare|Arrange|Solution|Hint|Answer)\b/i.test(t)) return false;
  return !/□/.test(t);
}
function isSingleDupLabel(t) {
  if (!isStrictLabelText(t)) return false;
  return (
    /^[A-Za-z]$/.test(t) ||
    /^[A-Z]\([^)]*\)$/.test(t) ||
    /^[+\-−]?\d+(\.\d+)?$/.test(t) ||
    /^[×•*]$/.test(t) ||
    /^(\d+(\.\d+)?|[xyzabcdehjklmnprst])\s*(cm|m|mm|km|g|kg|°|sq\.?\s*units?|units?|L|mL)$/i.test(t)
  );
}
function removeDoubledLabelRuns(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 2) return 0;
  let removed = 0, changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < blocks.length; i++) {
      const maxK = Math.min(20, Math.floor((blocks.length - i) / 2));
      for (let k = maxK; k >= 1; k--) {
        let ok = true;
        for (let j = 0; j < k; j++) {
          const a = blocks[i + j], b = blocks[i + k + j];
          if (!a || !b || a._type !== 'block' || b._type !== 'block') { ok = false; break; }
          const ta = blockPlain(a), tb = blockPlain(b);
          if (ta !== tb || (k === 1 ? !isSingleDupLabel(ta) : !isStrictLabelText(ta))) { ok = false; break; }
        }
        if (ok) { blocks.splice(i, 2 * k); removed += 2 * k; changed = true; break; }
      }
      if (changed) break;
    }
  }
  return removed;
}

/** Strip redundant leading "N. " from stem when N matches the question's own number */
function stripRedundantLeadingQNum(blocks, qNum) {
  if (!Array.isArray(blocks) || blocks.length === 0) return false;
  const mQ = String(qNum || '').match(/(\d+)$/);
  if (!mQ) return false;
  const expectedN = parseInt(mQ[1], 10);
  const first = blocks[0];
  if (!first || first._type !== 'block' || !Array.isArray(first.children) || first.children.length === 0) return false;
  // Drop leading whitespace-only spans (e.g. "\n")
  while (first.children.length > 0 && first.children[0]._type === 'span' && !(first.children[0].text || '').trim()) {
    first.children.shift();
  }
  const c0 = first.children[0];
  if (!c0 || c0._type !== 'span' || !c0.text) return false;
  const m = c0.text.match(/^\s*(\d{1,3})\.(?!\d)\s*/);
  if (!m) return false;
  if (parseInt(m[1], 10) !== expectedN) return false;
  const rest = c0.text.slice(m[0].length);
  if (rest) c0.text = rest;
  else {
    first.children.shift();
    if (first.children.length === 0) blocks.shift();
  }
  return true;
}

/**
 * Smartly unwrap Word hard-wrapped mid-sentence lines while preserving ALL inline marks
 * (em / strong / underline) and inline latexFormula nodes!
 *
 * Example:
 *   ["In the figure, AOB and ", " COD are straight lines.", " Which of the following", " is/are true?"]
 * -> ["In the figure, AOB and COD are straight lines.", "Which of the following is/are true?"]
 */
function joinWrappedProseLines(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 2) return 0;
  let joined = 0;

  const isBoundaryStart = (t) => {
    if (!t) return true;
    return /^(?:\([a-h]\)|\([ivx]+\)|[IVX]+\.|[A-D]\.|Fig\.|Figure\s+\d|Hint\b|Remark\b|Note\b|Therefore\b|Since\b|Hence\b|Solution\b|Answer\b|Part\s+[A-Z]|Section\s+[A-Z]|Table\s+\d|Key\s*:|Stem\s*\(|∴|∵|\[|\|\s*)/i.test(t) ||
      /^\d{1,2}\.(?!\d)\s+/.test(t) ||
      /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s*:/.test(t);
  };

  const endsMidSentence = (b) => {
    if (!b || b._type !== 'block') return false;
    // Never merge after a block-level aligned equation
    if ((b.children || []).some(c => c._type === 'latexFormula' && (c.displayMode === 'block' || /\\begin\{(aligned|array|cases)/.test(c.latex || '')))) {
      return false;
    }
    const raw = (b.children || []).map(c => c._type === 'latexFormula' ? `$${c.latex}$` : (c.text || '')).join('');
    const t = raw.trim();
    if (!t || t.length < 6) return false;
    if (/[.?!:;]$/.test(t) && !/(?:e\.g\.|i\.e\.|cor\.|fig\.|st\.|opp\.|alt\.|corr\.|adj\.)$/i.test(t)) return false;
    // Must end with a comma, connector/preposition/verb, or lowercase mid-phrase word (not heading like "Level 1")
    return /[,]$/.test(t) ||
      /\b(?:and|or|of|to|the|is|are|was|were|in|on|at|by|for|with|from|than|that|which|whose|be|a|an|if|when|where|find|straight|parallel|following|must|equal|equals|between|perpendicular|intersect|intersects|represents?|consists?|formed|adding|subtracting|written|shown|given|passes|through|about|reflected|rotated|translated|contains|carry|carries|pairs?)$/i.test(t);
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < blocks.length - 1; i++) {
      const a = blocks[i], b = blocks[i + 1];
      if (!a || !b || a._type !== 'block' || b._type !== 'block') continue;
      if ((a.style && a.style !== 'normal') || (b.style && b.style !== 'normal')) continue;
      if ((b.children || []).some(c => c._type === 'latexFormula' && (c.displayMode === 'block' || /\\begin\{(aligned|array|cases)/.test(c.latex || '')))) continue;

      const ta = blockPlain(a);
      const tb = blockPlain(b);
      if (!ta || !tb || isBoundaryStart(tb)) continue;
      if (!endsMidSentence(a)) continue;
      // Avoid merging heading + prose ("Level 1" / "Types of angles") or caption lines after formula
      if (/^(?:Level|Section|Part|Chapter|Example|Multiple\s+Choice|Additional)/i.test(ta)) continue;
      if (/^\([a-h]\)\s+/i.test(ta) && !/,\s*$|\b(?:and|or|of|to|the|is|are|in|by|for|with|that|which|a|an)$/i.test(ta)) continue;

      // Trim trailing whitespace on last span of a, leading whitespace on first span of b, insert single space
      const ac = a.children || [];
      const bc = b.children || [];
      if (ac.length && ac[ac.length - 1]._type === 'span') ac[ac.length - 1].text = ac[ac.length - 1].text.replace(/\s+$/, '');
      if (bc.length && bc[0]._type === 'span') bc[0].text = bc[0].text.replace(/^\s+/, '');
      const lastA = ac[ac.length - 1];
      const firstB = bc[0];
      const lastChar = lastA?._type === 'span' ? (lastA.text.slice(-1) || '') : '';
      const firstChar = firstB?._type === 'span' ? (firstB.text[0] || '') : '';
      const needsSpace = !(lastChar === '(' || /^[.,;:?!)\]]/.test(firstChar));
      if (needsSpace) ac.push({ _type: 'span', _key: makeKey('sp'), text: ' ', marks: [] });
      ac.push(...bc);
      blocks.splice(i + 1, 1);
      joined++;
      changed = true;
      break;
    }
  }
  return joined;
}

/** Full layout normalization for a single question object */
function normalizeQuestion(q, opts = {}) {
  const rootDir = opts.rootDir || ROOT;
  const it = q?.data?.exercise?.item_list?.[0];
  if (!it) return { changed: false };
  const stats = {
    badges: 0, labels: 0, reordered: 0, pua: 0,
    shatteredMerged: 0, wrappedJoined: 0, scaffoldStripped: 0, marksStripped: 0, leadingQNumStripped: 0,
  };

  for (const arr of [it.text, it.answer, it.analysis, ...((it.options || []).map(o => o.text))]) {
    if (!Array.isArray(arr)) continue;
    stats.badges += stripDecorativeBadges(arr, rootDir);
    stats.pua += decodePuaInBlocks(arr);
    stats.shatteredMerged += mergeShatteredInlineBlocks(arr);
  }
  if (Array.isArray(it.text)) {
    stats.labels += removeDoubledLabelRuns(it.text);
    stats.scaffoldStripped += stripWorksheetScaffolding(it.text);
    if (opts.unwrapLines !== false) stats.wrappedJoined += joinWrappedProseLines(it.text);
    if (moveFloatingImagesBelowStem(it.text)) stats.reordered++;
    if (opts.stripLeadingQNum !== false && stripRedundantLeadingQNum(it.text, q.num)) {
      stats.leadingQNumStripped++;
    }
    it.plain_text = blocksToPlain(it.text);
  }
  if (Array.isArray(it.answer)) {
    stats.marksStripped += stripLeakedMarksInAnswer(it.answer);
  }
  if (Array.isArray(it.analysis)) {
    stats.marksStripped += stripLeakedMarksInAnswer(it.analysis);
  }

  return stats;
}

module.exports = {
  BADGE_HASHES,
  makeKey,
  blockPlain,
  blocksToPlain,
  tokensToPortableText,
  mergeShatteredInlineBlocks,
  joinWrappedProseLines,
  decodePuaInBlocks,
  stripDecorativeBadges,
  stripWorksheetScaffolding,
  stripLeakedMarksInAnswer,
  moveFloatingImagesBelowStem,
  removeDoubledLabelRuns,
  stripRedundantLeadingQNum,
  normalizeQuestion,
};
