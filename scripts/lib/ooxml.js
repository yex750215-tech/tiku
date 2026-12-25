'use strict';
/**
 * 威学题库 — 统一纯离线 OOXML (.docx) 解析核心库
 *
 * 解决旧版 6 套散装脚本的全部根因缺陷：
 * 1. 纯 Node 内置 zlib 读取 .docx（零临时解压残留、零外部依赖）
 * 2. 平衡标签扫描器（禁止贪婪正则误吞跨段 <w:pict>/<w:drawing> 题干，如 1A02D022/051/091）
 * 3. 完整 Symbol / Wingdings / MT Extra / PUA (0xF000..0xF0FF) 解码（同时覆盖 <w:sym> 与 <w:t>）
 * 4. 原生 OMML (<m:oMath>) -> LaTeX 转换（覆盖 Book 3B 等文档）
 * 5. 智能 <w:txbxContent> 分类：剥离图形内嵌标注文本框，保留独立题干/对话框文本框
 * 6. 智能「公式 vs 截图」分级判别：
 *    - 单运算符 OLE (=, +, -, ×, ÷, ≤, ≥, °, ∴ 等) -> 原生行内文本（彻底杜绝巨型 "=" PNG！）
 *    - 可无损解码的 MathType v5 / Equation 3.0 v3 -> 行内/独立 LaTeX（保持段落行内流，不拆碎句子！）
 *    - 2D 特殊排版（短除梯形、删除线约分、横大括号、填空横线框、矩阵、未知模板）-> 保留高清 PNG
 * 7. 有序 Token 流解析（text+marks / latex / image / vector / break / tab）与精确 A./B./C./D. 选项切分
 *    （彻底杜绝 2×2 图表选项串位或空白选项，如 TSA1A05-A-03、QZ1B10S1-01）
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { decodeMathTypeOleToLatex } = require('../mtef_decoder.js');

// --- Symbol / Wingdings / MT Extra / PUA mapping ---
const SYM_FONT_MAP = {
  'Symbol:F020': ' ', 'Symbol:F021': '!', 'Symbol:F022': '∀', 'Symbol:F023': '#',
  'Symbol:F024': '∃', 'Symbol:F025': '%', 'Symbol:F026': '&', 'Symbol:F027': '∋',
  'Symbol:F028': '(', 'Symbol:F029': ')', 'Symbol:F02A': '∗', 'Symbol:F02B': '+',
  'Symbol:F02C': ',', 'Symbol:F02D': '−', 'Symbol:F02E': '.', 'Symbol:F02F': '/',
  'Symbol:F03A': ':', 'Symbol:F03B': ';', 'Symbol:F03C': '<', 'Symbol:F03D': '=',
  'Symbol:F03E': '>', 'Symbol:F03F': '?', 'Symbol:F040': '≅', 'Symbol:F044': 'Δ',
  'Symbol:F050': 'Π', 'Symbol:F053': 'Σ', 'Symbol:F057': 'Ω',
  'Symbol:F05B': '[', 'Symbol:F05C': '∴', 'Symbol:F05D': ']', 'Symbol:F05E': '⊥',
  'Symbol:F05F': '_', 'Symbol:F061': 'α', 'Symbol:F062': 'β', 'Symbol:F063': 'χ',
  'Symbol:F064': 'δ', 'Symbol:F065': 'ε', 'Symbol:F066': 'φ', 'Symbol:F067': 'γ',
  'Symbol:F068': 'η', 'Symbol:F06C': 'λ', 'Symbol:F06D': 'μ', 'Symbol:F06E': 'ν',
  'Symbol:F070': 'π', 'Symbol:F071': 'θ', 'Symbol:F072': 'ρ', 'Symbol:F073': 'σ',
  'Symbol:F074': 'τ', 'Symbol:F077': 'ω', 'Symbol:F07B': '{', 'Symbol:F07C': '|',
  'Symbol:F07D': '}', 'Symbol:F07E': '~',
  'Symbol:F0A2': '′', 'Symbol:F0A3': '≤', 'Symbol:F0A4': '/', 'Symbol:F0A5': '∞',
  'Symbol:F0AB': '↔', 'Symbol:F0AC': '←', 'Symbol:F0AD': '↑', 'Symbol:F0AE': '→',
  'Symbol:F0AF': '↓', 'Symbol:F0B0': '°', 'Symbol:F0B1': '±', 'Symbol:F0B2': '″',
  'Symbol:F0B3': '≥', 'Symbol:F0B4': '×', 'Symbol:F0B5': '∝', 'Symbol:F0B6': '∂',
  'Symbol:F0B7': '•', 'Symbol:F0B8': '÷', 'Symbol:F0B9': '≠', 'Symbol:F0BA': '≡',
  'Symbol:F0BB': '≈', 'Symbol:F0BC': '…', 'Symbol:F0C5': '⊕', 'Symbol:F0C6': '∅',
  'Symbol:F0C7': '∩', 'Symbol:F0C8': '∪', 'Symbol:F0CC': '⊂', 'Symbol:F0CD': '⊆',
  'Symbol:F0CE': '∈', 'Symbol:F0CF': '∉', 'Symbol:F0D0': '∠', 'Symbol:F0D1': '∇',
  'Symbol:F0D5': '∏', 'Symbol:F0D6': '√', 'Symbol:F0D7': '·', 'Symbol:F0D8': '¬',
  'Symbol:F0D9': '∧', 'Symbol:F0DA': '∨', 'Symbol:F0DB': '⇔', 'Symbol:F0DC': '⇐',
  'Symbol:F0DE': '⇒', 'Symbol:F0E5': '∑',
  'MT Extra:F02F': '⋯', 'MT Extra:F043': '⋯', 'MT Extra:F06C': '⋯', 'MT Extra:F02E': '∵',
  'MT Extra:F044': '△', 'MT Extra:F031': '∥', 'MT Extra:F068': 'ℏ',
  'Wingdings:F041': '', 'Wingdings:F047': '', 'Wingdings:F06E': '■',
  'Wingdings:F09F': '•', 'Wingdings:F0A1': '○', 'Wingdings:F0A8': '□',
  'Wingdings:F0AB': '★', 'Wingdings:F0AC': '✶', 'Wingdings:F0DC': '→',
  'Wingdings:F0E0': '→', 'Wingdings:F0FB': '✗', 'Wingdings:F0FC': '✓',
  'Wingdings 2:F04F': '✗', 'Wingdings 2:F050': '✓', 'Wingdings 2:F051': '✗',
  'Wingdings 2:F052': '✓', 'Wingdings 2:F0A2': '□', 'Wingdings 2:F0BF': '◆',
  'Wingdings 2:F0C0': '⬟', 'Wingdings 2:F0CE': '□',
  'Wingdings 3:F070': '▲', 'Wingdings 3:F072': '△', 'Wingdings 3:F083': '→',
  'Webdings:F063': '□', 'Webdings:F061': '✓',
  'tci2:F0B0': '°',
};

// Direct PUA (0xF000..0xF0FF) fallback map when Symbol/Wingdings font chars appear verbatim inside <w:t>
const PUA_DIRECT_MAP = {
  0xF020: ' ', 0xF021: '!', 0xF025: '%', 0xF028: '(', 0xF029: ')',
  0xF02A: '×', 0xF02B: '+', 0xF02C: ',', 0xF02D: '−', 0xF02E: '.',
  0xF02F: '/', 0xF03A: ':', 0xF03B: ';', 0xF03C: '<', 0xF03D: '=',
  0xF03E: '>', 0xF03F: '?', 0xF044: 'Δ', 0xF05B: '[', 0xF05C: '∴',
  0xF05D: ']', 0xF05E: '⊥', 0xF061: 'α', 0xF062: 'β', 0xF064: 'δ',
  0xF067: 'γ', 0xF06C: '⋯', 0xF070: 'π', 0xF071: 'θ', 0xF07B: '{',
  0xF07C: '|', 0xF07D: '}', 0xF0A1: '○', 0xF0A2: '′', 0xF0A3: '≤',
  0xF0A5: '∞', 0xF0A8: '□', 0xF0AE: '→', 0xF0B0: '°', 0xF0B1: '±',
  0xF0B2: '″', 0xF0B3: '≥', 0xF0B4: '×', 0xF0B7: '•', 0xF0B8: '÷',
  0xF0B9: '≠', 0xF0BA: '≡', 0xF0BB: '≈', 0xF0BC: '…', 0xF0D0: '∠',
  0xF0D6: '√', 0xF0D7: '·', 0xF0DB: '⇔', 0xF0DE: '⇒', 0xF0E0: '→',
  0xF0E5: '∑', 0xF0FB: '✗', 0xF0FC: '✓',
};

function xmlDecode(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}

function decodePuaChars(str, fontHint = '') {
  if (!str || !/[\uE000-\uF8FF]/.test(str)) return str;
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const cp = str.charCodeAt(i);
    if (cp >= 0xF000 && cp <= 0xF0FF) {
      const hex = cp.toString(16).toUpperCase();
      if (fontHint && SYM_FONT_MAP[`${fontHint}:${hex}`] !== undefined) {
        out += SYM_FONT_MAP[`${fontHint}:${hex}`];
      } else if (PUA_DIRECT_MAP[cp] !== undefined) {
        out += PUA_DIRECT_MAP[cp];
      } else if (cp >= 0xF030 && cp <= 0xF039) {
        out += String.fromCharCode(cp - 0xF000);
      } else {
        out += ''; // strip unknown private-use glyph rather than leaking tofu box
      }
    } else if (cp >= 0xE000 && cp <= 0xF8FF) {
      // Other PUA (e.g., MathType spacing 0xEB04 / 0xEB05)
      if (cp === 0xEB01 || cp === 0xEB02 || cp === 0xEB04 || cp === 0xEB05) out += ' ';
      else out += '';
    } else {
      out += str[i];
    }
  }
  return out;
}

// --- Pure-Node zero-dependency ZIP reader ---
function openDocx(filePath) {
  const buf = fs.readFileSync(filePath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error(`Invalid .docx ZIP (no EOCD): ${filePath}`);
  const cdCount = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    entries.set(name, { method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }

  function read(name) {
    const norm = name.replace(/\\/g, '/').replace(/^\/+/, '');
    const e = entries.get(norm);
    if (!e) return null;
    const lfh = e.localOff;
    if (buf.readUInt32LE(lfh) !== 0x04034b50) return null;
    const nLen = buf.readUInt16LE(lfh + 26);
    const eLen = buf.readUInt16LE(lfh + 28);
    const raw = buf.subarray(lfh + 30 + nLen + eLen, lfh + 30 + nLen + eLen + e.compSize);
    if (e.method === 0) return raw;
    if (e.method === 8) return zlib.inflateRawSync(raw);
    return null;
  }

  function readText(name) {
    const b = read(name);
    return b ? b.toString('utf8') : '';
  }

  const rels = {};
  const relsXml = readText('word/_rels/document.xml.rels');
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = m[0].match(/\bId="([^"]+)"/)?.[1];
    const target = m[0].match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) rels[id] = target.replace(/^\/+/, '');
  }

  const xml = readText('word/document.xml');
  return { filePath, entries, read, readText, rels, xml };
}

// --- Balanced XML Element Scanner (NEVER greedy-swallows sibling tags!) ---
function extractBalancedElements(xml, tagName) {
  const results = [];
  const openToken = `<${tagName}`;
  const re = new RegExp(`<(/?)${tagName.replace(':', '\\:')}\\b[^>]*?(/?)>`, 'g');
  let pos = 0;
  while (pos < xml.length) {
    const idx = xml.indexOf(openToken, pos);
    if (idx < 0) break;
    const nextCh = xml[idx + openToken.length];
    if (nextCh !== ' ' && nextCh !== '>' && nextCh !== '/' && nextCh !== '\t' && nextCh !== '\r' && nextCh !== '\n') {
      pos = idx + openToken.length;
      continue;
    }
    re.lastIndex = idx;
    let depth = 0, end = -1, m;
    while ((m = re.exec(xml))) {
      if (m[2] === '/') {
        if (depth === 0) { end = re.lastIndex; break; }
        continue;
      }
      if (m[1] === '/') depth--;
      else depth++;
      if (depth === 0) { end = re.lastIndex; break; }
    }
    if (end < 0) break;
    results.push({ start: idx, end, xml: xml.slice(idx, end) });
    pos = end;
  }
  return results;
}

function stripBalancedTag(xml, tagName) {
  const elems = extractBalancedElements(xml, tagName);
  if (!elems.length) return xml;
  let out = '', prev = 0;
  for (const e of elems) {
    out += xml.slice(prev, e.start);
    prev = e.end;
  }
  return out + xml.slice(prev);
}

/** Iterate top-level <w:p> and <w:tbl> inside <w:body> using balanced nesting */
function iterTopLevelBlocks(docXml) {
  const bodyOpen = docXml.indexOf('<w:body');
  if (bodyOpen < 0) return [];
  const bodyStart = docXml.indexOf('>', bodyOpen) + 1;
  const bodyEnd = docXml.lastIndexOf('</w:body>');
  if (bodyEnd <= bodyStart) return [];
  const body = docXml.slice(bodyStart, bodyEnd);

  const blocks = [];
  let i = 0;
  while (i < body.length) {
    const np = body.indexOf('<w:p', i);
    const nt = body.indexOf('<w:tbl', i);
    if (np < 0 && nt < 0) break;
    let tag, start;
    if (np >= 0 && (nt < 0 || np < nt)) { tag = 'w:p'; start = np; }
    else { tag = 'w:tbl'; start = nt; }
    const ac = body[start + tag.length + 1];
    if (ac !== '>' && ac !== ' ' && ac !== '/' && ac !== '\t' && ac !== '\r' && ac !== '\n') {
      i = start + 1;
      continue;
    }
    const re = new RegExp(`<(/?)${tag.replace(':', '\\:')}(?=[\\s>/])[^>]*?(/?)>`, 'g');
    re.lastIndex = start;
    let depth = 0, end = body.length, m;
    while ((m = re.exec(body))) {
      if (m[2] === '/') {
        if (depth === 0) { end = re.lastIndex; break; }
        continue;
      }
      if (m[1] === '/') depth--;
      else depth++;
      if (depth === 0) { end = re.lastIndex; break; }
    }
    blocks.push({ tag, xml: body.slice(start, end) });
    i = end;
  }
  return blocks;
}

// --- Native Word OMML (<m:oMath>) -> LaTeX converter ---
function ommlToLatex(ommlXml) {
  function walk(x) {
    let out = '';
    let i = 0;
    while (i < x.length) {
      const lt = x.indexOf('<', i);
      if (lt < 0) break;
      const m = x.slice(lt).match(/^<m:(f|sSup|sSub|sSubSup|rad|d|nary|t|r|eqArr|m|bar|acc|box|groupChr)\b/);
      if (!m) { i = lt + 1; continue; }
      const tag = `m:${m[1]}`;
      const [elem] = extractBalancedElements(x.slice(lt), tag);
      if (!elem) { i = lt + 1; continue; }
      const body = elem.xml;
      const child = (ctag) => {
        const found = extractBalancedElements(body, ctag);
        return found.length ? walk(found[0].xml.slice(found[0].xml.indexOf('>') + 1, found[0].xml.lastIndexOf('<'))) : '';
      };
      switch (m[1]) {
        case 't': {
          const inner = body.slice(body.indexOf('>') + 1, body.lastIndexOf('<'));
          out += decodePuaChars(xmlDecode(inner));
          break;
        }
        case 'r':
          out += child('m:t') || walk(body.slice(body.indexOf('>') + 1, body.lastIndexOf('<')));
          break;
        case 'f': {
          const num = child('m:num').trim();
          const den = child('m:den').trim();
          out += `\\frac{${num}}{${den}}`;
          break;
        }
        case 'sSup':
          out += `${child('m:e').trim()}^{${child('m:sup').trim()}}`;
          break;
        case 'sSub':
          out += `${child('m:e').trim()}_{${child('m:sub').trim()}}`;
          break;
        case 'sSubSup':
          out += `${child('m:e').trim()}_{${child('m:sub').trim()}}^{${child('m:sup').trim()}}`;
          break;
        case 'rad': {
          const deg = child('m:deg').trim();
          const e = child('m:e').trim();
          out += deg ? `\\sqrt[${deg}]{${e}}` : `\\sqrt{${e}}`;
          break;
        }
        case 'd': {
          const beg = body.match(/<m:begChr\b[^>]*m:val="([^"]+)"/)?.[1] || '(';
          const end = body.match(/<m:endChr\b[^>]*m:val="([^"]+)"/)?.[1] || ')';
          const parts = extractBalancedElements(body, 'm:e').map(e => walk(e.xml.slice(e.xml.indexOf('>') + 1, e.xml.lastIndexOf('<'))));
          out += `\\left${beg === '{' ? '\\{' : beg}${parts.join(',')}\\right${end === '}' ? '\\}' : end}`;
          break;
        }
        case 'bar': {
          const pos = body.match(/<m:pos\b[^>]*m:val="([^"]+)"/)?.[1] || 'top';
          const e = child('m:e').trim();
          out += pos === 'bot' ? `\\underline{${e}}` : `\\overline{${e}}`;
          break;
        }
        default:
          out += walk(body.slice(body.indexOf('>') + 1, body.lastIndexOf('<')));
      }
      i = lt + elem.end;
    }
    return out;
  }
  return walk(ommlXml)
    .replace(/×/g, '\\times ')
    .replace(/÷/g, '\\div ')
    .replace(/±/g, '\\pm ')
    .replace(/≤/g, '\\le ')
    .replace(/≥/g, '\\ge ')
    .replace(/≠/g, '\\ne ')
    .replace(/≈/g, '\\approx ')
    .replace(/°/g, '^{\\circ}')
    .trim();
}

// --- Smart Formula vs Screenshot Classifier ---
const LONE_OPERATOR_TEXT = new Map([
  ['=', '='], ['+', '+'], ['-', '−'], ['−', '−'],
  ['\\times', '×'], ['\\div', '÷'], ['\\pm', '±'], ['\\mp', '∓'],
  ['\\le', '≤'], ['\\leq', '≤'], ['\\ge', '≥'], ['\\geq', '≥'],
  ['\\ne', '≠'], ['\\neq', '≠'], ['\\approx', '≈'], ['\\equiv', '≡'],
  ['\\therefore', '∴'], ['\\because', '∵'], ['\\angle', '∠'],
  ['\\triangle', '△'], ['\\perp', '⊥'], ['\\parallel', '∥'],
  ['\\rightarrow', '→'], ['\\Rightarrow', '⇒'], ['\\Leftrightarrow', '⇔'],
  ['^{\circ}', '°'], ['^{\\circ}', '°'], ['\\%', '%'], ['\\pi', 'π'],
]);

function classifyMathTypeOle(oleBuf) {
  if (!oleBuf) return { kind: 'screenshot', reason: 'missing-ole-buf' };
  const res = decodeMathTypeOleToLatex(oleBuf);
  if (res && res.isEmpty) {
    return { kind: 'empty', ver: res.ver };
  }
  if (!res || !res.ok || !res.latex || !res.latex.trim()) {
    const rk = (res?.unsupportedTemplates || []).concat(res?.unknownRecords || []).concat(res?.unknownChars || []).slice(0, 1)[0] || res?.reason || 'decode-failed';
    return { kind: 'screenshot', reason: rk };
  }
  const latex = res.latex.trim();

  // 1. Lone operator / symbol (e.g. "=" that was previously kept as a giant black-bar PNG!)
  if (LONE_OPERATOR_TEXT.has(latex)) {
    return { kind: 'text', text: LONE_OPERATOR_TEXT.get(latex), ver: res.ver };
  }
  // Bare punctuation/sign sequences like "= " or "+ "
  if (/^[=+\-−×÷<>.,;:\s]+$/.test(latex)) {
    const clean = latex.replace(/-/g, '−').trim();
    if (clean) return { kind: 'text', text: clean, ver: res.ver };
    return { kind: 'empty', ver: res.ver };
  }

  // 2. Keep true 2D visual layouts as crisp PNG screenshots!
  if (/\\underline\{\s*[)）]/.test(latex)) return { kind: 'screenshot', reason: 'visual:division-ladder' };
  if (/\\underline\{\s*(?:[+\-−]|\\times)\s*[)）]/.test(latex)) return { kind: 'screenshot', reason: 'visual:vertical-grid' };
  if (/\\underline\{\s{3,}\}/.test(latex)) return { kind: 'screenshot', reason: 'visual:blank-box' };
  if (/\\begin\{aligned\}/.test(latex) && !latex.includes('=') && /\s{2,}/.test(latex)) {
    return { kind: 'screenshot', reason: 'visual:vertical-grid' };
  }
  // Column-aligned prime factorization stacks with a horizontal rule over H.C.F. / L.C.M. (relies on 2D horizontal column alignment)
  if (/\\begin\{aligned\}/.test(latex) && /\\overline\{[^}]*(?:H\.C\.F|L\.C\.M)/i.test(latex)) {
    return { kind: 'screenshot', reason: 'visual:column-factor-stack' };
  }

  const displayMode = /\\begin\{(aligned|array|cases|pmatrix|bmatrix)/.test(latex) ? 'block' : 'inline';
  return { kind: 'latex', latex, displayMode, ver: res.ver };
}

// --- Pure-Vector Diagram Detection (DrawingML / VML without raster blip) ---
function isRealVectorDiagram(gXml) {
  const noFb = stripBalancedTag(gXml, 'mc:Fallback');
  const hasVec = /<wpg:wgp\b|<wps:wsp\b|<v:group\b|<v:shape\b|<v:rect\b|<v:oval\b|<v:line\b|<v:polyline\b|<v:arc\b|<v:roundrect\b/.test(noFb);
  if (!hasVec) return false;
  // Exclude raster images and OLE equation previews
  if (/<a:blip\b|<v:imagedata\b|<o:OLEObject\b/.test(noFb)) return false;

  const extM = noFb.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/);
  if (extM) {
    const wPt = parseInt(extM[1], 10) / 12700;
    const hPt = parseInt(extM[2], 10) / 12700;
    if (wPt < 24 || hPt < 18) return false;
    if (hPt > 580 || wPt > 520) return false;
    if (wPt > 220 && hPt < 28) return false; // horizontal divider rule
  } else {
    const wm = noFb.match(/width\s*:\s*([\d.]+)\s*pt/i);
    const hm = noFb.match(/height\s*:\s*([\d.]+)\s*pt/i);
    if (wm && hm) {
      const wPt = parseFloat(wm[1]), hPt = parseFloat(hm[1]);
      if (wPt < 24 || hPt < 18 || hPt > 580 || wPt > 520) return false;
      if (wPt > 220 && hPt < 28) return false;
    }
  }

  // Exclude pure section title banners / exercise headers / worksheet name boxes / single question numbers / marking-scheme annotations
  const txt = [...noFb.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
    .map(m => decodePuaChars(xmlDecode(m[1]))).join('').replace(/\s+/g, ' ').trim();
  if (/^(Additional\s+Revision|Revision\s+Exercise|Level\s+[123]|Multiple\s+Choice|Challenging\s+Exercise|TSA|EYA|Hint|Example|Solution|Full\s+Solutions|Basic\s+Worksheet|Enhanced\s+Worksheet|Key\s+Points|MSS\d|KS\d|Name:|Class:|Date:|Marks|Bonus\s+Question|Alternative|Areas\s+and\s+Volumes|Chapter\s+\d)/i.test(txt)) {
    return false;
  }
  if (/^\d{1,2}\.$/.test(txt) || /^\d+[AM](?:\s*\+\s*\d+[AM])*$/i.test(txt)) return false;
  // Exclude marking-scheme curly braces (rightBrace / leftBrace / bracket)
  if (/prst="(?:rightBrace|leftBrace|rightBracket|leftBracket|bracePair|bracketPair)"/.test(noFb)) return false;
  // Exclude pure single wide empty writing box (wPt > 200), keeping geometric square/rectangle diagrams!
  const shapeCount = (noFb.match(/<wps:wsp\b|<v:shape\b|<v:line\b|<v:oval\b|<v:polyline\b|<v:arc\b|<v:rect\b/g) || []).length;
  const _wM = noFb.match(/<wp:extent\s+cx="(\d+)"/) || noFb.match(/width\s*:\s*([\d.]+)\s*pt/i);
  const _wPt = _wM ? (_wM[0].startsWith('<') ? parseInt(_wM[1], 10) / 12700 : parseFloat(_wM[1])) : 0;
  if (shapeCount === 1 && /<v:rect\b|prst="rect"/.test(noFb) && txt.length === 0 && _wPt > 200) return false;
  // Exclude pure straight-line writing rules (only <v:line> or prst="line" with 0 text and 0 curves/shapes)
  const lineCount = (noFb.match(/<v:line\b|prst="line"|prst="straightConnector1"/g) || []).length;
  if (lineCount > 0 && lineCount === shapeCount && txt.length === 0 && shapeCount <= 2) return false;

  return true;
}

/**
 * Determine whether a standalone <w:drawing> / <w:pict> is a pure prose textbox
 * (e.g. a boxed dialogue/statement/word-problem callout) vs a graphic/diagram.
 */
function extractProseFromTextbox(gXml) {
  const noFb = stripBalancedTag(gXml, 'mc:Fallback');
  if (/<wpg:wgp\b|<v:group\b|<a:blip\b|<v:imagedata\b/.test(noFb)) return null;
  const txbxs = extractBalancedElements(noFb, 'w:txbxContent');
  if (txbxs.length !== 1) return null;
  const txt = [...txbxs[0].xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
    .map(m => decodePuaChars(xmlDecode(m[1]))).join('').replace(/\s+/g, ' ').trim();
  // Only treat as prose callout if it has real sentences (>= 35 chars, >= 6 words, not a banner/header)
  if (txt.length >= 35 && txt.split(/\s+/).length >= 6 &&
      !/^(Additional\s+Revision|Level\s+[123]|Basic\s+Worksheet|Enhanced\s+Worksheet|Key\s+Points|Name:|Class:|©\s*Pearson)/i.test(txt)) {
    return txt;
  }
  return null;
}

/**
 * Parse a single <w:p> into an exact ordered token stream!
 *
 * ctx = {
 *   docx,            // from openDocx()
 *   sourceTag,       // unique prefix for saved media files
 *   onRasterImage,   // (relTarget, widthPt, isInline) => webSrc | null
 *   onWmfFallback,   // (relTarget, widthPt, isInline) => webSrc | null
 *   onVectorDiagram, // (gXml, isFloating) => { vecId, webSrc } | null
 * }
 */
function parseParagraphTokens(rawPXml, ctx) {
  const tokens = [];
  const pushText = (text, marks = []) => {
    if (!text) return;
    const clean = decodePuaChars(text);
    if (!clean) return;
    const mKey = marks.slice().sort().join(',');
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === 'text' && (prev.marks || []).slice().sort().join(',') === mKey) {
      prev.text += clean;
    } else {
      tokens.push({ type: 'text', text: clean, marks: marks.slice() });
    }
  };

  const pushSupSub = (raw, op) => {
    const clean = decodePuaChars(raw).trim();
    if (!clean) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === 'text' && /[A-Za-z0-9)\]]$/.test(prev.text)) {
      const m = prev.text.match(/([A-Za-z0-9)\]]+)$/);
      if (m) {
        const base = m[1];
        prev.text = prev.text.slice(0, -base.length);
        if (!prev.text) tokens.pop();
        tokens.push({ type: 'latex', latex: `${base}${op}{${clean}}`, displayMode: 'inline' });
        return;
      }
    }
    if (prev && prev.type === 'latex' && prev.displayMode === 'inline') {
      prev.latex = `${prev.latex}${op}{${clean}}`;
      return;
    }
    tokens.push({ type: 'latex', latex: `${op}{${clean}}`, displayMode: 'inline' });
  };

  // Strip top-level <w:pPr> before scanning children
  const pStart = rawPXml.indexOf('>') + 1;
  const pEnd = rawPXml.lastIndexOf('</w:p>');
  if (pEnd <= pStart) return tokens;
  let inner = rawPXml.slice(pStart, pEnd);
  inner = stripBalancedTag(inner, 'w:pPr');

  // Scan direct child chunks in exact document order: <w:r>, <m:oMath>, <m:oMathPara>, <mc:AlternateContent>, <w:hyperlink>
  let pos = 0;
  const childRe = /<(w:r|m:oMathPara|m:oMath|mc:AlternateContent|w:hyperlink|w:smartTag|w:ins)(?=[\s>/])/g;
  while (pos < inner.length) {
    childRe.lastIndex = pos;
    const m = childRe.exec(inner);
    if (!m) break;
    const tag = m[1];
    const [elem] = extractBalancedElements(inner.slice(m.index), tag);
    if (!elem) { pos = m.index + 1; continue; }
    const absEnd = m.index + elem.end;

    if (tag === 'm:oMathPara' || tag === 'm:oMath') {
      const ltx = ommlToLatex(elem.xml);
      if (ltx) tokens.push({ type: 'latex', latex: ltx, displayMode: tag === 'm:oMathPara' ? 'block' : 'inline' });
    } else if (tag === 'w:hyperlink' || tag === 'w:smartTag' || tag === 'w:ins') {
      // Recurse into wrapper's inner runs
      const sub = parseParagraphTokens(`<w:p>${elem.xml.slice(elem.xml.indexOf('>') + 1, elem.xml.lastIndexOf('<'))}</w:p>`, ctx);
      tokens.push(...sub);
    } else if (tag === 'mc:AlternateContent') {
      handleGraphicElement(elem.xml, ctx, tokens, pushText);
    } else if (tag === 'w:r') {
      parseRunXml(elem.xml, ctx, tokens, pushText, pushSupSub);
    }
    pos = absEnd;
  }
  return tokens;
}

function handleGraphicElement(gXml, ctx, tokens, pushText) {
  const noFb = stripBalancedTag(gXml, 'mc:Fallback');
  const isFloating = /<wp:anchor\b/.test(noFb) || (/position\s*:\s*absolute/i.test(noFb) && /<v:/.test(noFb));

  // 0. Composite diagram check: a group (<wpg:wgp> or <v:group>) that combines a raster image
  //    WITH vector shapes/textboxes (e.g. number line with overlay labels A, +1, +2) MUST be rendered
  //    via vector_renderer so overlay labels/arrows are never lost!
  const hasGroup = /<wpg:wgp\b|<wpc:wpc\b|<v:group\b/.test(noFb);
  const hasOverlayVec = /<w:txbxContent\b|<wps:wsp\b|<v:line\b|<v:oval\b|<v:polyline\b/.test(noFb);
  const blips = [...noFb.matchAll(/(?:r:embed|r:id)="([^"]+)"/g)]
    .map(m => ctx.docx.rels[m[1]])
    .filter(t => t && /\.(png|jpe?g|gif|bmp|wmf|emf)$/i.test(t));

  if (hasGroup && hasOverlayVec && blips.length > 0 && ctx.onVectorDiagram) {
    const vec = ctx.onVectorDiagram(gXml, isFloating);
    if (vec && vec.webSrc) {
      tokens.push({ type: 'image', src: vec.webSrc, alt: `${ctx.sourceTag} diagram`, inline: !isFloating, isFloating, isVector: true });
      return;
    }
  }

  // 1. Check for pure raster image (<a:blip> or <v:imagedata>)
  if (blips.length > 0) {
    const extM = noFb.match(/<wp:extent\s+cx="(\d+)"/);
    const wm = noFb.match(/width\s*:\s*([\d.]+)\s*pt/i);
    const widthPt = extM ? parseInt(extM[1], 10) / 12700 : (wm ? parseFloat(wm[1]) : 160);
    const seen = new Set();
    for (const target of blips) {
      if (seen.has(target)) continue;
      seen.add(target);
      const isWmf = /\.(wmf|emf)$/i.test(target);
      const src = isWmf
        ? ctx.onWmfFallback?.(target, widthPt, !isFloating)
        : ctx.onRasterImage?.(target, widthPt, !isFloating);
      if (src) {
        tokens.push({ type: 'image', src, alt: `${ctx.sourceTag} figure`, inline: !isFloating, isFloating });
      }
    }
    return;
  }

  // 2. Check for pure prose textbox callout (rare word-problem dialogue box)
  const prose = extractProseFromTextbox(gXml);
  if (prose) {
    pushText(prose);
    return;
  }

  // 3. Check for pure DrawingML / VML vector math diagram!
  if (isRealVectorDiagram(gXml)) {
    const vec = ctx.onVectorDiagram?.(gXml, isFloating);
    if (vec && vec.webSrc) {
      tokens.push({ type: 'image', src: vec.webSrc, alt: `${ctx.sourceTag} diagram`, inline: !isFloating, isFloating, isVector: true });
    }
  }
}

function parseRunXml(rXml, ctx, tokens, pushText, pushSupSub) {
  const rStart = rXml.indexOf('>') + 1;
  const rEnd = rXml.lastIndexOf('</w:r>');
  if (rEnd <= rStart) return;
  let rInner = rXml.slice(rStart, rEnd);

  // Extract run formatting (<w:rPr>)
  const rPrList = extractBalancedElements(rInner, 'w:rPr');
  const rPr = rPrList.length ? rPrList[0].xml : '';
  if (rPrList.length) rInner = stripBalancedTag(rInner, 'w:rPr');

  const isSup = /<w:vertAlign\b[^>]*w:val="superscript"/.test(rPr);
  const isSub = /<w:vertAlign\b[^>]*w:val="subscript"/.test(rPr);
  const isBold = /<w:b(?:\s*\/>|\s+w:val="(?:true|1)")/.test(rPr);
  const isItalic = /<w:i(?:\s*\/>|\s+w:val="(?:true|1)")/.test(rPr);
  const isUnderline = /<w:u\b/.test(rPr) && !/<w:u\b[^>]*w:val="none"/.test(rPr);
  const fontHint = rPr.match(/<w:rFonts\b[^>]*w:ascii="([^"]+)"/)?.[1] || '';

  const marks = [];
  if (isBold) marks.push('strong');
  if (isItalic) marks.push('em');
  if (isUnderline) marks.push('underline');

  // Scan children of <w:r> in exact order using balanced element extraction!
  let pos = 0;
  const tokRe = /<(w:t|w:sym|w:tab|w:br|w:cr|w:object|w:drawing|w:pict|mc:AlternateContent)(?=[\s>/])/g;
  while (pos < rInner.length) {
    tokRe.lastIndex = pos;
    const m = tokRe.exec(rInner);
    if (!m) break;
    const tag = m[1];
    const [elem] = extractBalancedElements(rInner.slice(m.index), tag);
    if (!elem) { pos = m.index + 1; continue; }
    const absEnd = m.index + elem.end;

    if (tag === 'w:tab') {
      tokens.push({ type: 'tab' });
    } else if (tag === 'w:br' || tag === 'w:cr') {
      tokens.push({ type: 'break' });
    } else if (tag === 'w:t') {
      const gt = elem.xml.indexOf('>');
      const lt = elem.xml.lastIndexOf('<');
      const raw = lt > gt ? xmlDecode(elem.xml.slice(gt + 1, lt)) : '';
      if (raw) {
        if (isSup) pushSupSub(raw, '^');
        else if (isSub) pushSupSub(raw, '_');
        else pushText(decodePuaChars(raw, fontHint), marks);
      }
    } else if (tag === 'w:sym') {
      const f = elem.xml.match(/\bw:font="([^"]+)"/)?.[1] || fontHint;
      const ch = (elem.xml.match(/\bw:char="([^"]+)"/)?.[1] || '').toUpperCase();
      const mapped = SYM_FONT_MAP[`${f}:${ch}`];
      if (mapped !== undefined) {
        pushText(mapped, marks);
      } else {
        const cp = parseInt(ch, 16);
        if (PUA_DIRECT_MAP[cp] !== undefined) pushText(PUA_DIRECT_MAP[cp], marks);
      }
    } else if (tag === 'w:object') {
      const progId = elem.xml.match(/\bProgID="([^"]+)"/i)?.[1] || '';
      const oleRid = elem.xml.match(/<o:OLEObject\b[^>]*\br:id="([^"]+)"/)?.[1];
      const imgRid = elem.xml.match(/<v:imagedata\b[^>]*\br:id="([^"]+)"/)?.[1];
      const oleTarget = oleRid ? ctx.docx.rels[oleRid] : null;
      const imgTarget = imgRid ? ctx.docx.rels[imgRid] : null;
      const wm = elem.xml.match(/width\s*:\s*([\d.]+)\s*pt/i);
      const widthPt = wm ? parseFloat(wm[1]) : 120;

      let handled = false;
      if (/^Equation\.(DSMT\d+|3)$/i.test(progId) && oleTarget && (!imgTarget || /\.wmf$/i.test(imgTarget))) {
        const oleBuf = ctx.docx.read(oleTarget.startsWith('word/') ? oleTarget : `word/${oleTarget}`);
        const cls = classifyMathTypeOle(oleBuf);
        if (cls.kind === 'text') {
          pushText(` ${cls.text} `);
          handled = true;
        } else if (cls.kind === 'latex') {
          tokens.push({ type: 'latex', latex: cls.latex, displayMode: cls.displayMode });
          handled = true;
        }
      }
      if (!handled && imgTarget) {
        const isWmf = /\.(wmf|emf)$/i.test(imgTarget);
        const src = isWmf
          ? ctx.onWmfFallback?.(imgTarget, widthPt, true)
          : ctx.onRasterImage?.(imgTarget, widthPt, true);
        if (src) {
          tokens.push({ type: 'image', src, alt: `${ctx.sourceTag} formula`, inline: true, isFloating: false });
        }
      }
    } else if (tag === 'mc:AlternateContent' || tag === 'w:drawing' || tag === 'w:pict') {
      handleGraphicElement(elem.xml, ctx, tokens, pushText);
    }

    pos = absEnd;
  }
}

/**
 * Split an ordered paragraph token stream on inline MC option markers (A. / B. / C. / D. or ○ A. / ○ B. / ○ C. / ○ D.)
 * while preserving EVERY image, vector, and formula attached to its exact option letter!
 *
 * Returns null if no MC option markers are detected, else:
 *   { prefixTokens: [...], options: [ { letter: 'A', tokens: [...] }, ... ] }
 */
function splitTokensOnOptionMarkers(tokens) {
  const flat = [];
  for (const tok of tokens) {
    if (tok.type === 'text') {
      // Split text at option marker boundaries: start-of-string or after whitespace/tab/circle `○`
      // Matches e.g. "○ A. ", "A. ", "\tB. "
      const re = /(?:^|(?<=[\s\t]))(?:[○◯]\s*)?([A-D])\.(?=\s|$)/g;
      let last = 0, m;
      while ((m = re.exec(tok.text))) {
        const before = tok.text.slice(last, m.index);
        if (before) flat.push({ type: 'text', text: before, marks: tok.marks || [] });
        flat.push({ type: 'opt_marker', letter: m[1] });
        last = m.index + m[0].length;
      }
      const tail = tok.text.slice(last);
      if (tail) flat.push({ type: 'text', text: tail, marks: tok.marks || [] });
    } else {
      flat.push(tok);
    }
  }

  const markers = flat.filter(t => t.type === 'opt_marker');
  if (markers.length === 0) return null;

  const prefixTokens = [];
  const options = [];
  let cur = null;
  for (const item of flat) {
    if (item.type === 'opt_marker') {
      cur = { letter: item.letter, tokens: [] };
      options.push(cur);
    } else if (cur) {
      cur.tokens.push(item);
    } else {
      prefixTokens.push(item);
    }
  }
  return { prefixTokens, options };
}

function md5Prefix(buf, len = 12) {
  return crypto.createHash('md5').update(buf).digest('hex').slice(0, len);
}

module.exports = {
  SYM_FONT_MAP,
  PUA_DIRECT_MAP,
  xmlDecode,
  decodePuaChars,
  openDocx,
  extractBalancedElements,
  stripBalancedTag,
  iterTopLevelBlocks,
  ommlToLatex,
  classifyMathTypeOle,
  isRealVectorDiagram,
  extractProseFromTextbox,
  parseParagraphTokens,
  splitTokensOnOptionMarkers,
  md5Prefix,
};
