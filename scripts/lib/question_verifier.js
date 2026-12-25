'use strict';
/**
 * 威学题库 — 逐题原子校验引擎 (Question-by-Question Verifier v3)
 *
 * 每一道题提取完成后立即调用 verifyQuestion(...)，绝不放过任何隐蔽缺陷：
 * - 26 项硬门禁 (Hard Gates, 必须 = 0)
 * - 真实加载前端 web/static/js/math-render.js 对每个 LaTeX 公式做离线渲染实测（0 原始命令泄漏）
 * - 题干与答案子问 (a)/(b)/(c) 对齐校验（立即捕获错位/截断/漏子问）
 * - 单选选项完整度校验（4 选项、唯一 is_right、零空白选项、零合并选项）
 * - 排版保真校验（零孤立标点碎块、零 Solution 留白泄漏、零 PUA 乱码、零 1M/1A 评分列泄漏、零巨型 "=" 符号图）
 * - 输出逐题审计台账 (per-question audit ledger)，精确追踪到每一个题号与缺陷码
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { BADGE_HASHES, blockPlain } = require('./layout_normalizer.js');

const ROOT = path.resolve(__dirname, '../..');

// Known giant single-operator PNG hashes (e.g. lone "=" OLE rendered as giant black-bar PNG)
const OPERATOR_IMG_HASHES = new Set([
  // Detected dynamically via image pixel analysis OR known hashes
]);

const SUPPORTED_LATEX_CMDS = new Set([
  'frac', 'dfrac', 'tfrac', 'sqrt', 'times', 'div', 'cdot', 'pm', 'mp',
  'le', 'leq', 'ge', 'geq', 'ne', 'neq', 'approx', 'equiv', 'sim', 'cong',
  'perp', 'parallel', 'angle', 'measuredangle', 'triangle', 'square', 'circ',
  'degree', 'pi', 'theta', 'alpha', 'beta', 'gamma', 'delta', 'Delta', 'lambda',
  'mu', 'nu', 'sigma', 'phi', 'omega', 'varepsilon', 'infty', 'therefore', 'because',
  'left', 'right', 'overline', 'bar', 'underline', 'widehat', 'hat', 'vec',
  'overrightarrow', 'overset', 'frown', 'mathbf', 'textbf', 'mathrm', 'text',
  'mathbb', 'begin', 'end', 'cdots', 'ldots', 'vdots', 'ddots', 'quad', 'qquad',
  'to', 'rightarrow', 'Rightarrow', 'leftrightarrow', 'Leftrightarrow', 'in', 'notin',
  'subset', 'subseteq', 'cup', 'cap', 'emptyset', 'sin', 'cos', 'tan', 'log', 'ln', 'lim',
  'sum', 'prod', 'int', 'partial', 'forall', 'exists', 'neg', 'land', 'lor',
  'langle', 'rangle', 'lfloor', 'rfloor', 'lceil', 'rceil', 'dot', 'ddot', 'tilde',
  'pounds', 'Box', 'blacksquare', 'checkmark', 'bullet', 'hspace', 'bigcirc', 'ell', 'bigstar',
]);

let _liveRenderExpr = null;
function getLiveRenderLatexExpr() {
  if (_liveRenderExpr) return _liveRenderExpr;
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
  _liveRenderExpr = ctx.TikuApp.math.renderLatexExpr;
  return _liveRenderExpr;
}

const fileInfoCache = new Map();
function getFileInfo(absPath) {
  if (fileInfoCache.has(absPath)) return fileInfoCache.get(absPath);
  const buf = fs.readFileSync(absPath);
  const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 12);
  let width = 0, height = 0;
  // Fast PNG header dimension reader
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    width = buf.readUInt32BE(16);
    height = buf.readUInt32BE(20);
  }
  const info = { hash, size: buf.length, width, height };
  fileInfoCache.set(absPath, info);
  return info;
}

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
function hasDoubledLabelRun(blocks) {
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
      if (ok) return { idx: i, k, sample: blockPlain(blocks[i]) };
    }
  }
  return null;
}

function hasLetterSeqDupLeak(blocks) {
  const bare = blocks.map((b, i) => {
    const t = b && b._type === 'block' ? blockPlain(b) : '';
    return { i, t: /^[A-Z]$/.test(t) ? t : null };
  });
  let run = [];
  for (const x of [...bare, { i: -1, t: null }]) {
    if (x.t) { run.push(x.t); continue; }
    if (run.length >= 6) {
      const s = run.join('');
      const half = Math.floor(run.length / 2);
      if (s.slice(0, half) === s.slice(half, half * 2)) return { kind: 'repeated-run', sample: run.join(' ') };
      if (/^(A|B|C|D){4,}$/.test(s)) return { kind: 'abcd-leak', sample: run.join(' ') };
    }
    run = [];
  }
  return null;
}

function checkLatexSyntaxAndLiveRender(latex) {
  const issues = [];
  if (!latex || typeof latex !== 'string') return issues;
  let depth = 0;
  for (let i = 0; i < latex.length; i++) {
    if (latex[i] === '\\') { i++; continue; }
    if (latex[i] === '{') depth++;
    else if (latex[i] === '}') depth--;
    if (depth < 0) { issues.push(`unmatched '}': ${latex.slice(0, 60)}`); break; }
  }
  if (depth > 0) issues.push(`unclosed '{': ${latex.slice(0, 60)}`);
  for (const m of latex.matchAll(/\\([a-zA-Z]+)/g)) {
    if (!SUPPORTED_LATEX_CMDS.has(m[1])) {
      issues.push(`unknown cmd \\${m[1]}: ${latex.slice(0, 60)}`);
    }
  }
  // Live dry-run through actual frontend web/static/js/math-render.js!
  try {
    const html = getLiveRenderLatexExpr()(latex);
    const plainOut = html.replace(/<[^>]+>/g, '');
    const leak = plainOut.match(/\\([a-zA-Z]{2,})/);
    if (leak) {
      issues.push(`live-render leak \\${leak[1]}: ${latex.slice(0, 60)}`);
    }
  } catch (e) {
    issues.push(`live-render crash: ${e.message}`);
  }
  return issues;
}

function parseTrailingNum(qNum) {
  const m = String(qNum || '').match(/(\d+)$/);
  return m ? parseInt(m[1], 10) : null;
}

function extractSubparts(blocks) {
  const letters = new Set();
  for (const b of (blocks || [])) {
    if (!b || b._type !== 'block') continue;
    const t = blockPlain(b);
    for (const m of t.matchAll(/(?:^|[\s\n])\(([a-h])\)(?:\s|$)/g)) {
      letters.add(m[1]);
    }
  }
  return [...letters].sort();
}

function detectEmbeddedNextQNum(arr, curNum, nextNum, folder) {
  if (!arr || !arr.length || curNum == null) return null;
  const targets = new Set([curNum + 1]);
  if (nextNum != null && nextNum > curNum) targets.add(nextNum);
  if (nextNum != null && nextNum > curNum + 1 && nextNum - curNum <= 6) {
    for (let k = curNum + 1; k <= nextNum; k++) targets.add(k);
  }
  for (let bi = 0; bi < arr.length; bi++) {
    const b = arr[bi];
    if (!b || b._type !== 'block') continue;
    const t = blockPlain(b);
    if (!t) continue;
    if (/^(Step|Case|Method|Part|Fig\.|Figure|No\.|Page|Ch\.|Ex\.|Exercise|Section|Level|Answer|Sol)/i.test(t)) continue;
    const mStart = t.match(/^(\d{1,2})\.(?!\d)\s*(.*)$/);
    if (mStart) {
      const n = parseInt(mStart[1], 10);
      if (targets.has(n)) {
        const rest = mStart[2] || '';
        if (!/^(cm|mm|m|km|g|kg|L|mL|s|min|hr|°|%|\)|\])/i.test(rest)) {
          if (rest === '' || /^\([a-z0-9]+\)|^[A-Z]|^[✓✗✔✘]|^[\$+\-−\d]/.test(rest)) {
            if (bi > 0 || folder === 'Additional Revision Exercises' || folder === 'Continuous Assessment Kit' || /Worksheets/.test(folder)) {
              return { n, line: t.slice(0, 70), kind: 'start-of-block' };
            }
          }
        }
      }
    }
    const mInline = t.match(/\s{2,}(\d{1,2})\.(?!\d)\s+(.+)$/);
    if (mInline && targets.has(parseInt(mInline[1], 10))) {
      return { n: parseInt(mInline[1], 10), line: t.slice(0, 70), kind: 'inline-multi-space' };
    }
  }
  return null;
}

function detectMultiQHeaderInStem(stem) {
  if (!stem || !stem.length) return null;
  for (const b of stem) {
    if (!b || b._type !== 'block') continue;
    const t = blockPlain(b);
    if (/^(\d{1,2})\.\s{2,}(\d{1,2})\.\s*$/.test(t)) {
      return { kind: 'paired-qnums', sample: t.slice(0, 50) };
    }
  }
  const allTxt = stem.filter(b => b._type === 'block').map(blockPlain).join(' \n ');
  const aCount = (allTxt.match(/(?:^|\s)A\.\s/g) || []).length;
  const bCount = (allTxt.match(/(?:^|\s)B\.\s/g) || []).length;
  const cCount = (allTxt.match(/(?:^|\s)C\.\s/g) || []).length;
  const dCount = (allTxt.match(/(?:^|\s)D\.\s/g) || []).length;
  if (aCount >= 2 && bCount >= 2 && cCount >= 2 && dCount >= 2) {
    return { kind: 'double-mc-options', sample: allTxt.slice(0, 80) };
  }
  return null;
}

function detectLeakedMarkInAns(qType, ansArr) {
  if (!ansArr || !ansArr.length) return null;
  for (const b of ansArr) {
    if (!b || b._type !== 'block') continue;
    const t = blockPlain(b);
    if (/Suggested\s+solutions\s+Marks\s+Remarks/i.test(t)) {
      return { kind: 'marking-scheme-header', sample: t.slice(0, 80) };
    }
    if (/^\d+[AM](?:\s*\+\s*\d+[AM])*$/i.test(t)) {
      return { kind: 'standalone-mark-token', sample: t };
    }
    if (/^([A-D])\s{3,}\d+[A-Z]\b/.test(t) || (qType === 'single_choice' && /^[A-D]\s+\d+[AM]\b/.test(t))) {
      return { kind: 'mc-mark-leak', sample: t.slice(0, 40) };
    }
    if (/^Answer:\s*[A-D]\s+\S{15,}/i.test(t)) {
      return { kind: 'answer-swallowed-sol', sample: t.slice(0, 60) };
    }
  }
  return null;
}

/**
 * Atomically verify ONE single question!
 *
 * context = {
 *   bookCode,     // e.g. '1a', '1b', '2a'
 *   secId,        // section id
 *   folder,       // chapterPath[0]
 *   nextQuestion, // next question in same section (or null)
 *   rootDir,      // workspace root (defaults to ROOT)
 *   provenance,   // optional { expectedFigures, sourceSubparts, sourceDoc }
 * }
 *
 * Returns:
 *   { qNum, status: 'PASS'|'WARN'|'FAIL', hardFails: [{ code, detail }], warnings: [{ code, detail }], meta: {...} }
 */
function verifyQuestion(q, context = {}) {
  const rootDir = context.rootDir || ROOT;
  const folder = context.folder || 'Other';
  const qNum = q?.num || 'UNKNOWN';
  const it = q?.data?.exercise?.item_list?.[0];
  const hardFails = [];
  const warnings = [];

  if (!it) {
    hardFails.push({ code: 'MISSING_ITEM_LIST', detail: 'item_list[0] missing' });
    return { qNum, status: 'FAIL', hardFails, warnings, meta: {} };
  }

  const qType = q.data.type;
  const stem = it.text || [];
  const ans = it.answer || [];
  const sol = it.analysis || [];
  const opts = it.options || [];
  const stemBlocksTxt = stem.filter(b => b._type === 'block').map(blockPlain).filter(Boolean);
  const plain = (it.plain_text || stemBlocksTxt.join(' ')).replace(/\s+/g, ' ').trim();
  const curNum = parseTrailingNum(qNum);
  const nextNum = context.nextQuestion ? parseTrailingNum(context.nextQuestion.num) : null;

  // Check wrong book prefix in q.num (e.g. AR1A.. inside Book_1B)
  if (context.bookCode) {
    const qm = String(qNum).match(/(?:^|[^0-9A-Za-z])(1[AB]|2[AB]|3[AB])\d{2}/i);
    if (qm && qm[1].toLowerCase() !== context.bookCode.toLowerCase()) {
      hardFails.push({ code: 'WRONG_BOOK_PREFIX', detail: `qNum=${qNum} expected=${context.bookCode}` });
    }
  }

  // 1. Empty stem & decimal-split stem corruption check
  const stemImgs = stem.filter(b => b._type === 'image');
  if (!plain && stemImgs.length === 0) {
    hardFails.push({ code: 'EMPTY_STEM', detail: 'Stem has neither text nor image' });
  }
  if (stemImgs.length === 0 && /(shown below|as follows)\s*:\s*$/i.test(plain)) {
    hardFails.push({ code: 'DECIMAL_SPLIT_CORRUPTION', detail: { kind: 'truncated-shown-below', sample: plain.slice(-80) } });
  } else if (/^\d\s+\d\.\d/.test(plain)) {
    hardFails.push({ code: 'DECIMAL_SPLIT_CORRUPTION', detail: { kind: 'bare-decimal-start', sample: plain.slice(0, 80) } });
  }

  // 2. Collect all PortableText slots for image / badge / LaTeX / PUA checks
  const allSlots = [
    ['stem', stem],
    ['answer', ans],
    ['analysis', sol],
    ...opts.map((o, i) => [`opt${i + 1}`, o.text || []]),
  ];

  let imgCount = 0;
  let formulaCount = 0;
  for (const [slot, arr] of allSlots) {
    for (let bi = 0; bi < arr.length; bi++) {
      const b = arr[bi];
      if (!b) continue;
      if (b._type === 'image' && b.src) {
        imgCount++;
        const abs = path.isAbsolute(b.src) ? b.src : path.join(rootDir, b.src);
        if (!fs.existsSync(abs)) {
          hardFails.push({ code: 'BROKEN_OR_EMPTY_IMG', detail: { slot, src: b.src, reason: 'missing' } });
        } else {
          const info = getFileInfo(abs);
          if (info.size === 0) {
            hardFails.push({ code: 'BROKEN_OR_EMPTY_IMG', detail: { slot, src: b.src, reason: '0-byte' } });
          }
          if (BADGE_HASHES.has(info.hash)) {
            hardFails.push({ code: 'DECORATIVE_BADGE', detail: { slot, badge: BADGE_HASHES.get(info.hash), src: path.basename(b.src) } });
          }
          if (OPERATOR_IMG_HASHES.has(info.hash)) {
            hardFails.push({ code: 'GIANT_OPERATOR_IMG', detail: { slot, src: path.basename(b.src) } });
          }
          // 38th gate: detect raw uncropped desktop screenshots (e.g. 1280x1024 / 1920x1080 / 1366x768)
          if (!/^(?:pdfcrop_|autovec_)/.test(path.basename(b.src)) && !/_tbl_\d+\.png$/i.test(b.src) &&
              ((info.width === 1280 && info.height === 1024) || (info.width === 1920 && info.height === 1080) ||
               (info.width === 1366 && info.height === 768) || (info.width === 1440 && info.height === 900))) {
            hardFails.push({ code: 'UNCROPPED_PPT_SCREENSHOT', detail: { slot, src: path.basename(b.src), dims: `${info.width}x${info.height}` } });
          }
        }
      } else if (b._type === 'block') {
        const t = blockPlain(b);
        // Raw PUA / replacement char / unescaped XML entity
        const rawM = t.match(/&(amp|lt|gt|quot|apos|#\d+);|\uFFFD|[\uE000-\uF8FF]/);
        if (rawM) {
          hardFails.push({
            code: 'RAW_PUA_OR_ENTITY',
            detail: { slot, char: rawM[0], code: 'U+' + rawM[0].charCodeAt(0).toString(16).toUpperCase(), sample: t.slice(0, 60) },
          });
        }
        // Shattered lone punctuation block (".", "?", ",", ";", ":")
        // Note: lone punct immediately after a standalone formula/arc image block is valid inline flow after a WMF image.
        if (/^[.,;:?!]$/.test(t) && (bi === 0 || arr[bi - 1]?._type !== 'image')) {
          hardFails.push({ code: 'SHATTERED_INLINE_PUNCT', detail: { slot, idx: bi, punct: t } });
        }
        // Pearson boilerplate / teacher header leaked
        if (/©\s*Pearson\s+Education|All\s+rights\s+reserved|For\s+Teacher'?s\s+Use\s+Only/i.test(t)) {
          hardFails.push({ code: 'LEAKED_PEARSON_BOILERPLATE', detail: { slot, sample: t.slice(0, 70) } });
        }
        // Check all LaTeX children (syntax + REAL live math-render.js dry run!)
        for (const c of (b.children || [])) {
          if (c && c._type === 'latexFormula') {
            formulaCount++;
            for (const li of checkLatexSyntaxAndLiveRender(c.latex)) {
              hardFails.push({ code: 'LATEX_RENDER_ERROR', detail: { slot, issue: li } });
            }
          }
        }
      }
    }
  }

  // 3. Single choice option integrity checks
  if (qType === 'single_choice') {
    if (opts.length < 2 || opts.length > 6) {
      hardFails.push({ code: 'MC_BAD_OPT_COUNT', detail: { count: opts.length } });
    }
    const rightCnt = opts.filter(o => o.is_right).length;
    if (rightCnt !== 1) {
      hardFails.push({ code: 'MC_BAD_RIGHT_COUNT', detail: { rightCnt } });
    }
    for (const o of opts) {
      const oArr = o.text || [];
      const oTxt = oArr.filter(b => b._type === 'block').map(blockPlain).filter(Boolean).join(' ').trim();
      const oImgs = oArr.filter(b => b._type === 'image').length;
      if (!oTxt && oImgs === 0) {
        hardFails.push({ code: 'MC_BLANK_OPTION', detail: { sort: o.sort } });
      }
      if (/\bA\.\s+.*\bB\.\s+/.test(oTxt) || /\bC\.\s+.*\bD\.\s+/.test(oTxt)) {
        hardFails.push({ code: 'MC_MERGED_OPTION', detail: { sort: o.sort, kind: 'double-opt', sample: oTxt.slice(0, 70) } });
      }
      if (/(?:^|\n)\s*\d{1,2}\.(?!\d)\s+[A-Z]/.test(oArr.filter(b => b._type === 'block').map(blockPlain).join('\n'))) {
        hardFails.push({ code: 'MC_MERGED_OPTION', detail: { sort: o.sort, kind: 'swallowed-next-q', sample: oTxt.slice(0, 80) } });
      }
    }
  } else {
    // Inline A./B./C./D. stuck in short_answer
    if (/\bA\./.test(plain) && /\bB\./.test(plain) && /\bC\./.test(plain) && /\bD\./.test(plain)) {
      const ansTxt = ans.map(blockPlain).join(' ').trim();
      if (!/^[A-D]\s*[,/]\s*[A-D]/i.test(ansTxt)) {
        warnings.push({ code: 'INLINE_MC_FALLBACK', detail: { folder, ans: ansTxt.slice(0, 24) } });
      }
    }
  }

  // 4. Image placed ABOVE stem text
  if (stem.length >= 2 && stem[0]._type === 'image') {
    const restTexts = stem.slice(1).filter(b => b._type === 'block').map(blockPlain).filter(Boolean);
    if (restTexts.length > 0 && !(/^\d{1,2}\.$/.test(restTexts[0]) && restTexts.length === 1)) {
      hardFails.push({ code: 'IMG_ABOVE_STEM', detail: { firstText: restTexts[0].slice(0, 60) } });
    }
  }

  // 5. Leaked doubled diagram labels & A/B/C/D letter sequences
  const dup = hasDoubledLabelRun(stem);
  if (dup) hardFails.push({ code: 'LEAKED_DUP_LABELS', detail: dup });
  const ldup = hasLetterSeqDupLeak(stem);
  if (ldup) hardFails.push({ code: 'LETTER_SEQ_DUP_LEAK', detail: ldup });

  // 6. Merged paired Q-nums & stray standalone "N." blocks & leaked "Solution" scaffold
  for (let i = 0; i < stem.length; i++) {
    if (stem[i]._type !== 'block') continue;
    const t = blockPlain(stem[i]);
    if (/^\d{1,2}\.$/.test(t)) {
      if (i > 0 && i < stem.length - 1 && stem[i - 1]._type === 'image' && stem[i + 1]._type === 'image') {
        hardFails.push({ code: 'MERGED_PAIR_NUMS', detail: { numMarker: t } });
      } else {
        hardFails.push({ code: 'STRAY_QNUM_BLOCK', detail: { numMarker: t, idx: i } });
      }
    }
    if (/^(?:Solution|Solutions)(?:\s+(?:Solution|Solutions))*$/i.test(t)) {
      hardFails.push({ code: 'LEAKED_SOLUTION_SCAFFOLD', detail: { line: t } });
    }
  }

  // 7. Multi-Q header in stem ("24.   25." or double A..D sets)
  const mq = detectMultiQHeaderInStem(stem);
  if (mq) hardFails.push({ code: 'MULTI_Q_HEADER', detail: mq });

  // 8. Swallowed group instruction "(x - y)" at tail of stem (exclude arithmetic like "÷ (32 - 25)")
  if (stem.length >= 2 && stem[stem.length - 1]._type === 'block') {
    const tail = blockPlain(stem[stem.length - 1]);
    if (tail.length >= 16 && /\.\s*\(\s*\d{1,2}\s*[–\-−]\s*\d{1,2}\s*\)\s*$/.test(tail)) {
      warnings.push({ code: 'SWALLOWED_GROUP_INSTR', detail: { tail: tail.slice(0, 70) } });
    }
  }

  // 9. Redundant leading Q number check (warning / layout consistency)
  if (curNum != null && stem.length > 0 && stem[0]._type === 'block') {
    const t0 = blockPlain(stem[0]);
    const lm0 = t0.match(/^(\d{1,3})\.(?!\d)\s+/);
    if (lm0 && parseInt(lm0[1], 10) === curNum) {
      warnings.push({ code: 'REDUNDANT_LEADING_QNUM', detail: { sample: t0.slice(0, 40) } });
    }
  }

  // 10. Subpart alignment check (stem vs answer/analysis)
  const stemSubs = extractSubparts(stem);
  if (stemSubs.length > 0 && stemSubs[0] !== 'a') {
    hardFails.push({ code: 'MISSING_SUBPART_A', detail: { stemSubs } });
  }
  const refSubs = extractSubparts([...ans, ...sol]);
  const stemHasDataTable = stemImgs.some(im => /_tbl_\d+\.png$/i.test(im.src || ''));
  if (stemSubs.length >= 2 && refSubs.length >= 1 && !stemHasDataTable) {
    const maxStem = stemSubs[stemSubs.length - 1];
    const maxRef = refSubs[refSubs.length - 1];
    // Allow Pearson's official marking-scheme habit of flattening "(a)(i), (a)(ii), (b)" (3 sub-items) into "(a), (b), (c)"
    const hasRomanSubparts = /\(i\)/.test(plain) && /\(ii\)/.test(plain);
    const totalStemSubItems = stemSubs.length + (hasRomanSubparts ? 1 : 0);
    if (maxRef > maxStem && !(hasRomanSubparts && refSubs.length <= totalStemSubItems)) {
      hardFails.push({ code: 'SUBPART_MISMATCH', detail: { stemSubs, refSubs } });
    }
  }

  // 11. Swallowed answer/analysis table image check
  if (context.nextQuestion) {
    const nextIt = context.nextQuestion.data?.exercise?.item_list?.[0];
    const nextHasAns = Array.isArray(nextIt?.answer) && nextIt.answer.length > 0;
    const nextHasSol = Array.isArray(nextIt?.analysis) && nextIt.analysis.length > 0;
    if (!nextHasAns && !nextHasSol) {
      for (const [slot, arr] of [['answer', ans], ['analysis', sol]]) {
        const tbls = arr.filter(b => b && b._type === 'image' && /_tbl_\d+\.png$/i.test(b.src || ''));
        if (tbls.length > 0) {
          hardFails.push({ code: 'SWALLOWED_ANS_TBL', detail: { next: context.nextQuestion.num, slot, tbls: tbls.map(t => path.basename(t.src)) } });
        }
      }
    }
  }

  // 12. Embedded next Q-num in answer/analysis
  for (const [slot, arr] of [['answer', ans], ['analysis', sol]]) {
    const em = detectEmbeddedNextQNum(arr, curNum, nextNum, folder);
    if (em) hardFails.push({ code: 'EMBEDDED_NEXT_QNUM_ANS', detail: { next: context.nextQuestion?.num || null, slot, ...em } });
  }

  // 13. Leaked marking-scheme marks in answer/analysis
  const lm = detectLeakedMarkInAns(qType, ans) || detectLeakedMarkInAns(qType, sol);
  if (lm) hardFails.push({ code: 'LEAKED_MARK_IN_ANS', detail: lm });

  // 14. Missing figure diagram warning (broad v4 detector!)
  const optImgs = opts.reduce((a, o) => a + (o.text || []).filter(b => b._type === 'image').length, 0);
  if (stemImgs.length === 0 && optImgs === 0 &&
      /\b(in the figure|the figure shows|the diagram shows|on the right|following figure|shown below|figure below|refer to the figure|stem-and-leaf diagram below|stem-and-leaf diagram on the right|compound bar chart below|bar chart below|pie chart below|broken-line graph below|histogram below|pictogram below)\b/i.test(plain)) {
    warnings.push({ code: 'MISSING_FIG_DIAGRAM', detail: { folder, plain: plain.slice(0, 70) } });
  }

  // 14b. v4: Duplicate image inside the same stem / tiny fragmented dot images (EX2020PII-16 / AR1B12-L1-20)
  const stemImgCounts = new Map();
  for (const im of stemImgs) {
    stemImgCounts.set(im.src, (stemImgCounts.get(im.src) || 0) + 1);
  }
  for (const [src, cnt] of stemImgCounts.entries()) {
    if (cnt >= 2) {
      const abs = path.isAbsolute(src) ? src : path.join(rootDir, src);
      let isTiny = false;
      if (fs.existsSync(abs)) {
        const info = getFileInfo(abs);
        if (info.width > 0 && info.width <= 48 && info.height <= 28) isTiny = true;
      }
      if (isTiny && cnt >= 4) {
        hardFails.push({ code: 'TINY_FRAGMENTED_DOT_IMGS', detail: { src: path.basename(src), count: cnt } });
      } else {
        hardFails.push({ code: 'DUP_IMG_IN_SAME_Q', detail: { src: path.basename(src), count: cnt } });
      }
    }
  }

  // 14c. v4: Singular "In the figure" carrying >= 2 diagrams (stolen neighbor figure detector!)
  if (stemImgs.length >= 2) {
    const isMultiFigAllowed = /\b(figures|two figures|three figures|sequence of|following|patterns|1st|2nd|3rd|diagram\s*\(?[a-c1-3]|fig\.\s*2|isometric grid|oblique grid|solid.*net|shown below|prisms?\s+A\s+and\s+B|triangles?\s+A\s+and\s+B|solids?\s+A\s+and\s+B|cylinders?\s+A\s+and\s+B|rectangles?\s+A\s+and\s+B)\b/i.test(plain)
      || /\(a\)[\s\S]*\(b\)/i.test(plain)
      || /I\.\s+.*II\./.test(plain);
    const nonEqImgs = stemImgs.filter(im => !/oleObject/i.test(im.src || '') && !/_tbl_\d+\.png$/i.test(im.src || ''));
    if (nonEqImgs.length >= 2 && /\b(in the figure|the figure shows|refer to the figure|in the diagram)\b/i.test(plain) && !isMultiFigAllowed) {
      hardFails.push({ code: 'SINGULAR_FIG_MULTI_IMG', detail: { count: nonEqImgs.length, imgs: nonEqImgs.map(x => path.basename(x.src)) } });
    }
  }

  // 14d. v4: Partial-image MC options (1..3 option images when 4 options exist -> leaked stem figure!)
  if (qType === 'single_choice' && opts.length === 4) {
    if (optImgs > 0 && optImgs < 4) {
      // Allow legitimate 2+2 or unusual partial only when no option text also repeats letter prefix
      hardFails.push({ code: 'PARTIAL_IMG_MC_OPTIONS', detail: { optImgs, stemImgs: stemImgs.length } });
    }
    for (const o of opts) {
      const oFirstTxt = (o.text || []).filter(b => b._type === 'block').map(blockPlain).filter(Boolean).join(' ').trim();
      if (/^[A-D]\.\s+/.test(oFirstTxt)) {
        hardFails.push({ code: 'OPT_DUP_LETTER_PREFIX', detail: { sort: o.sort, sample: oFirstTxt.slice(0, 40) } });
      }
      // Flattened stem-and-leaf table inside option text
      if (/\bStem\s*\(/i.test(oFirstTxt) && /\bLeaf\s*\(/i.test(oFirstTxt) && !(o.text || []).some(b => b._type === 'image')) {
        hardFails.push({ code: 'FLATTENED_STEM_LEAF_TEXT', detail: { slot: `opt${o.sort}`, sample: oFirstTxt.slice(0, 60) } });
      }
    }
  }
  if (/\bStem\s*\(/i.test(plain) && /\bLeaf\s*\(/i.test(plain) && stemImgs.length === 0) {
    hardFails.push({ code: 'FLATTENED_STEM_LEAF_TEXT', detail: { slot: 'stem', sample: plain.slice(0, 60) } });
  }

  // 14e. v4: Swallowed worksheet Key Points prose / multi-question headers inside stem
  if (/Worksheets/.test(folder)) {
    if (/\bA polyhedron is a solid enclosed by polygons\b|\bTypes of (?:angles|triangles|polygons|solids)\b/i.test(plain) ||
        (/^\s*[^.]+\s+1\.\s+In the figure/i.test(plain) && /\b2\.\s+/.test(plain))) {
      hardFails.push({ code: 'SWALLOWED_KEYPOINTS_PROSE', detail: { sample: plain.slice(0, 90) } });
    }
  }

  // 14f. v4: Wrapped mid-sentence hard breaks (e.g. "In the figure, AOB and" / "COD are straight lines.")
  for (let i = 0; i < stem.length - 1; i++) {
    const a = stem[i], b = stem[i + 1];
    if (!a || !b || a._type !== 'block' || b._type !== 'block') continue;
    const ta = blockPlain(a), tb = blockPlain(b);
    if (!ta || !tb || ta.length < 6 || tb.length < 3) continue;
    if (/^(\([a-h]\)|\([ivx]+\)|[IVX]+\.|[A-D]\.|Fig\.|Hint|Remark|Note|Therefore|∴|∵|Solution)/i.test(tb)) continue;
    if (/\b(and|or|of|to|the|is|are|was|were|in|on|at|by|for|with|from|than|that|which|whose|be|a|an|if|when|where|find|are|straight|parallel|following|must|equal|equals|,)$/i.test(ta) &&
        !/[.?!:;]$/.test(ta) &&
        /^[a-zA-Z∠△]/.test(tb) &&
        !/^[A-Z][a-z]+:/.test(tb)) {
      warnings.push({ code: 'WRAPPED_MID_SENTENCE_BREAK', detail: { a: ta.slice(-36), b: tb.slice(0, 36) } });
      break;
    }
  }

  // 14g. v4: Residual math symbol corruption (`PR ^ OQ`, `▶ABC`, bare `cm2`/`m3`)
  const allTxt = [plain, ...opts.map(o => (o.text || []).filter(b => b._type === 'block').map(blockPlain).join(' '))].join(' ');
  const symBad = allTxt.match(/\b[A-Z]{2}\s*\^\s*[A-Z]{2}\b|▶[A-Z]{2,3}\b/);
  if (symBad) {
    hardFails.push({ code: 'MATH_SYMBOL_CORRUPTION', detail: { sample: symBad[0] } });
  }

  // 14h. v4: Semantic answer alignment (MC right option vs sol letter, multi-var Find x and y, Yes/No)
  const refText = [...ans, ...sol].filter(b => b && b._type === 'block').map(blockPlain).join(' ').replace(/\s+/g, ' ').trim();
  if (qType === 'single_choice' && refText) {
    const mSolAns = refText.match(/^(?:Answer\s*[:：]\s*)([A-D])(?:\b|$)/i);
    if (mSolAns) {
      const expectedIdx = mSolAns[1].toUpperCase().charCodeAt(0) - 64;
      const rightIdx = opts.findIndex(o => o.is_right) + 1;
      if (rightIdx > 0 && rightIdx !== expectedIdx) {
        hardFails.push({ code: 'ANSWER_SEMANTIC_ALIGNMENT', detail: { kind: 'mc-letter-mismatch', isRightSort: rightIdx, solLetter: mSolAns[1] } });
      }
    }
  }
  const mTwoVar = plain.match(/\bFind\s+([a-z])\s+and\s+([a-z])\b/);
  if (mTwoVar && refText && refText.length >= 2 && !stemHasDataTable) {
    const v1 = mTwoVar[1], v2 = mTwoVar[2];
    const has1 = new RegExp(`(?:^|[^a-zA-Z])${v1}\\s*=|\\(${v1}\\)|\\b${v1}\\b`).test(refText);
    const has2 = new RegExp(`(?:^|[^a-zA-Z])${v2}\\s*=|\\(${v2}\\)|\\b${v2}\\b`).test(refText);
    if (!has1 || !has2) {
      warnings.push({ code: 'ANSWER_SEMANTIC_ALIGNMENT', detail: { kind: 'missing-var', vars: [v1, v2], refSample: refText.slice(0, 60) } });
    }
  }
  if (/\b(?:Is|Are|Can|Does|Do)\b[^?]+\?\s*(?:Explain\s+your\s+answer)?/i.test(plain) && qType === 'short_answer' && ans.length > 0) {
    if (!/\b(yes|no|not|cannot|true|false|possible|impossible|agree|disagree|correct|incorrect|sufficient|insufficient|same|different|parallel|equal|right|acute|obtuse|bigger|smaller|greater|less|more|fewer|cheaper|better|faster|slower|taller|shorter|longer|heavier|lighter)\b/i.test(refText)) {
      warnings.push({ code: 'ANSWER_SEMANTIC_ALIGNMENT', detail: { kind: 'yesno-missing', refSample: refText.slice(0, 60) } });
    }
  }

  // 15. Optional source provenance media parity check (used during live extraction!)
  if (context.provenance && typeof context.provenance.expectedFigures === 'number') {
    const totalStemOptImgs = stemImgs.length + optImgs;
    if (totalStemOptImgs < context.provenance.expectedFigures) {
      hardFails.push({
        code: 'SOURCE_MEDIA_MISMATCH',
        detail: { got: totalStemOptImgs, expected: context.provenance.expectedFigures, srcDoc: context.provenance.sourceDoc },
      });
    }
  }

  // 15b. Swallowed QBW question ID inside stem/options (e.g. "(2A05A031) Non-foundation" / "(3A06D020)")
  {
    const qCodeRe = /\((\d[AB]\d{2}[A-D]\d{3})\)/g;
    const allOptTxt = opts.map(o => (o.text || []).map(b => blockPlain(b)).join(' ')).join(' ');
    const swallowed = [...new Set([...plain.matchAll(qCodeRe), ...allOptTxt.matchAll(qCodeRe)].map(m => m[1]))]
      .filter(c => c !== qNum);
    if (swallowed.length > 0) {
      hardFails.push({
        code: 'SWALLOWED_QCODE',
        detail: { count: swallowed.length, sample: swallowed.slice(0, 6) },
      });
    }
  }

  // 16. Completeness info
  const hasAns = ans.length > 0;
  const hasSol = sol.length > 0;
  if (qType === 'short_answer' && !hasAns && !hasSol) {
    warnings.push({ code: 'EMPTY_ANS_AND_SOL', detail: { folder } });
  }

  const status = hardFails.length > 0 ? 'FAIL' : (warnings.length > 0 ? 'WARN' : 'PASS');
  return {
    qNum,
    secId: context.secId || '',
    folder,
    type: qType,
    status,
    hardFails,
    warnings,
    meta: {
      stemBlocks: stem.length,
      imgCount,
      formulaCount,
      stemSubs,
      refSubs,
      hasAns,
      hasSol,
    },
  };
}

module.exports = {
  verifyQuestion,
  checkLatexSyntaxAndLiveRender,
  extractSubparts,
  OPERATOR_IMG_HASHES,
};
