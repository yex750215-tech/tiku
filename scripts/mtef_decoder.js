'use strict';

/**
 * Pure-Node CFB (OLE2 Compound File Binary) reader + MathType MTEF v3 & v5 -> LaTeX decoder.
 * Zero external dependencies. 100% deterministic offline parsing.
 *
 * Key fidelity guarantees:
 * - Preserves double underlines (`TM_UBAR` var=1 -> `\underline{\underline{...}}`).
 * - Aligns multi-line `PILE` equations cleanly on `&` when lines contain top-level `=`.
 * - Decodes both MathType MTEF v5 (`Equation.DSMT4`) and Equation Editor 3.0 MTEF v3 (`Equation.3`).
 * - Marks long division, matrices/arrays, strikes/cancels, and any unknown record/char/template
 *   so callers keep those safely as crisp WMF->PNG screenshots instead of guessing.
 */

// --- CFB / OLE2 reader ---
function readEquationNativeFromCFB(buf) {
  if (!buf || buf.length < 512) return null;
  if (buf.readUInt32BE(0) !== 0xD0CF11E0 || buf.readUInt32BE(4) !== 0xA1B11AE1) return null;
  const secShift = buf.readUInt16LE(30);
  const miniSecShift = buf.readUInt16LE(32);
  const secSize = 1 << secShift;
  const miniSecSize = 1 << miniSecShift;
  const numFatSectors = buf.readUInt32LE(44);
  const firstDirSector = buf.readUInt32LE(48);
  const miniStreamCutoff = buf.readUInt32LE(56);
  const firstMiniFatSector = buf.readUInt32LE(60);
  const numMiniFatSectors = buf.readUInt32LE(64);
  const firstDifatSector = buf.readUInt32LE(68);
  const numDifatSectors = buf.readUInt32LE(72);

  const fatSectorIndices = [];
  for (let i = 0; i < 109 && fatSectorIndices.length < numFatSectors; i++) {
    const s = buf.readUInt32LE(76 + i * 4);
    if (s >= 0xFFFFFFFC) break;
    fatSectorIndices.push(s);
  }
  let difatSec = firstDifatSector;
  for (let d = 0; d < numDifatSectors && difatSec < 0xFFFFFFFA; d++) {
    const off = (difatSec + 1) * secSize;
    const count = secSize / 4 - 1;
    for (let i = 0; i < count && fatSectorIndices.length < numFatSectors; i++) {
      const s = buf.readUInt32LE(off + i * 4);
      if (s >= 0xFFFFFFFC) break;
      fatSectorIndices.push(s);
    }
    difatSec = buf.readUInt32LE(off + count * 4);
  }

  const fat = [];
  for (const s of fatSectorIndices) {
    const off = (s + 1) * secSize;
    if (off + secSize > buf.length) break;
    for (let j = 0; j < secSize / 4; j++) fat.push(buf.readUInt32LE(off + j * 4));
  }

  function readChain(startSec) {
    const chunks = [];
    const seen = new Set();
    let s = startSec;
    while (s < 0xFFFFFFFA && !seen.has(s)) {
      seen.add(s);
      const off = (s + 1) * secSize;
      if (off + secSize > buf.length) break;
      chunks.push(buf.subarray(off, off + secSize));
      s = fat[s];
      if (s === undefined) break;
    }
    return Buffer.concat(chunks);
  }

  const dirData = readChain(firstDirSector);
  let rootStart = 0, rootSize = 0;
  let eqEntry = null;
  for (let i = 0; i * 128 + 128 <= dirData.length; i++) {
    const e = dirData.subarray(i * 128, i * 128 + 128);
    const nameLen = e.readUInt16LE(64);
    if (nameLen < 2 || nameLen > 64) continue;
    const name = e.subarray(0, nameLen - 2).toString('utf16le');
    const objType = e[66];
    const startSec = e.readUInt32LE(116);
    const size = e.readUInt32LE(120);
    if (objType === 5) { rootStart = startSec; rootSize = size; }
    else if (name === 'Equation Native' && objType === 2) eqEntry = { startSec, size };
  }
  if (!eqEntry) return null;

  let stream;
  if (eqEntry.size < miniStreamCutoff && numMiniFatSectors > 0) {
    const miniStream = readChain(rootStart).subarray(0, rootSize);
    const miniFatBuf = readChain(firstMiniFatSector);
    const mfat = [];
    for (let j = 0; j + 4 <= miniFatBuf.length; j += 4) mfat.push(miniFatBuf.readUInt32LE(j));
    const chunks = [];
    const seen = new Set();
    let s = eqEntry.startSec;
    while (s < 0xFFFFFFFA && !seen.has(s)) {
      seen.add(s);
      const off = s * miniSecSize;
      chunks.push(miniStream.subarray(off, off + miniSecSize));
      s = mfat[s];
      if (s === undefined) break;
    }
    stream = Buffer.concat(chunks).subarray(0, eqEntry.size);
  } else {
    stream = readChain(eqEntry.startSec).subarray(0, eqEntry.size);
  }

  if (stream.length < 28) return null;
  const hdrSize = stream.readUInt16LE(0);
  if (hdrSize >= stream.length) return null;
  return stream.subarray(hdrSize);
}

// --- Shared character maps ---
const MT_CHAR_TO_LATEX = {
  0x00D7: '\\times ', 0x00F7: '\\div ', 0x00B1: '\\pm ', 0x2213: '\\mp ',
  0x2212: '-', 0x2215: '/', 0x22C5: '\\cdot ', 0x00B7: '\\cdot ',
  0x2260: '\\ne ', 0x2264: '\\le ', 0x2265: '\\ge ', 0x2248: '\\approx ',
  0x2261: '\\equiv ', 0x2234: '\\therefore ', 0x2235: '\\because ', 0x221E: '\\infty ',
  0x00B0: '^{\\circ}', 0x2032: "'", 0x2033: "''",
  0x2220: '\\angle ', 0x25B3: '\\triangle ', 0x22A5: '\\perp ', 0x2225: '\\parallel ',
  0x2245: '\\cong ', 0x223C: '\\sim ',
  0x03C0: '\\pi ', 0x03B1: '\\alpha ', 0x03B2: '\\beta ', 0x03B3: '\\gamma ',
  0x03B4: '\\delta ', 0x03B8: '\\theta ', 0x03BB: '\\lambda ', 0x03BC: '\\mu ',
  0x03C3: '\\sigma ', 0x03C6: '\\phi ', 0x03C9: '\\omega ',
  0x0394: '\\Delta ', 0x03A3: '\\Sigma ',
  0x2026: '\\ldots ', 0x22EF: '\\cdots ', 0x22EE: '\\vdots ', 0x22F1: '\\ddots ',
  0x2192: '\\rightarrow ', 0x21D2: '\\Rightarrow ', 0x21D4: '\\Leftrightarrow ',
  0x2190: '\\leftarrow ', 0x2194: '\\leftrightarrow ',
  0x2208: '\\in ', 0x2209: '\\notin ', 0x2282: '\\subset ', 0x2286: '\\subseteq ',
  0x222A: '\\cup ', 0x2229: '\\cap ', 0x2205: '\\emptyset ',
  0x00A0: ' ', 0x2009: ' ', 0x2002: ' ', 0x2003: ' ',
  0xEF00: ' ', 0xEF01: ' ', 0xEF02: ' ', 0xEF03: ' ', 0xEF04: ' ',
  0xEF05: ' ', 0xEF06: ' ', 0xEF07: ' ', 0xEF08: ' ', 0xEF09: ' ',
  0xEB01: ' ', 0xEB02: ' ', 0xEB03: ' ', 0xEB04: ' ', 0xEB05: ' ',
  0xEB06: ' ', 0xEB07: ' ', 0xEB08: ' ', 0xEB09: ' ',
  0xEC00: '\\Box', 0x25A1: '\\Box', 0x25A0: '\\blacksquare', 0xF700: '\\blacksquare ',
  0x25CB: '\\bigcirc ', 0x2113: '\\ell ', 0x2605: '\\bigstar ',
  0x2713: '\\checkmark', 0x2717: '\\times',
  0xF020: ' ', 0xF0B4: '\\times ', 0xF0B8: '\\div ',
  0xF02B: '+', 0xF02D: '-', 0xF03D: '=',
  0x2013: '-', 0x2014: '-', 0x2018: "'", 0x2019: "'", 0x201C: '"', 0x201D: '"',
  0xFF1D: '=', 0xFF0B: '+', 0xFF0D: '-', 0x00A3: '\\pounds ', 0x212E: 'e',
};

const SYMBOL_8BIT = {
  0x20: ' ', 0x22: '\\forall ', 0x24: '\\exists ', 0x25: '\\%', 0x26: '\\&',
  0x28: '(', 0x29: ')', 0x2A: '*', 0x2B: '+', 0x2C: ',', 0x2D: '-', 0x2E: '.', 0x2F: '/',
  0x3A: ':', 0x3B: ';', 0x3C: '<', 0x3D: '=', 0x3E: '>', 0x3F: '?',
  0x5B: '[', 0x5D: ']', 0x5E: '\\perp ', 0x5F: '\\_',
  0x61: '\\alpha ', 0x62: '\\beta ', 0x64: '\\delta ', 0x67: '\\gamma ',
  0x70: '\\pi ', 0x71: '\\theta ', 0x7B: '\\{', 0x7C: '|', 0x7D: '\\}',
  0xA3: '\\le ', 0xA5: '\\infty ', 0xB0: '^{\\circ}', 0xB1: '\\pm ',
  0xB3: '\\ge ', 0xB4: '\\times ', 0xB7: '\\bullet ', 0xB8: '\\div ',
  0xB9: '\\ne ', 0xBA: '\\equiv ', 0xBB: '\\approx ', 0xBC: '\\ldots ',
  0xD0: '\\angle ', 0xD7: '\\cdot ', 0xD8: '\\neg ', 0xDC: '\\Leftrightarrow ',
  0xDE: '\\Rightarrow ', 0xDF: '\\Leftarrow ', 0xE5: '\\sum ',
  0x5C: '\\therefore ', 0x44: '\\Delta ',
};

// MTEF v5 flags
const MTEF_OPT_NUDGE = 0x08;
const MTEF_OPT_CHAR_EMBELL = 0x01;
const MTEF_OPT_CHAR_FUNC_START = 0x02;
const MTEF_OPT_CHAR_ENC_CHAR_8 = 0x04;
const MTEF_OPT_CHAR_ENC_CHAR_16 = 0x10;
const MTEF_OPT_CHAR_ENC_NO_MTCODE = 0x20;
const MTEF_OPT_LINE_NULL = 0x01;
const MTEF_OPT_LINE_LSPACE = 0x04;
const MTEF_OPT_LP_RULER = 0x02;
const FN_SYMBOL = 6;

// MTEF v5 template selectors
const V5_TM = {
  ANGLE: 0, PAREN: 1, BRACE: 2, BRACK: 3, BAR: 4, DBAR: 5, FLOOR: 6, CEILING: 7,
  ROOT: 10, FRACT: 11, UBAR: 12, OBAR: 13, HBRACE: 24, LDIV: 26,
  SUB: 27, SUP: 28, SUBSUP: 29, VEC: 31, TILDE: 32, HAT: 33, STRIKE: 36, BOX: 37,
};

// MTEF v3 template selectors (Equation Editor 3.0 — verified directly against source WMFs!)
const V3_TM = {
  0: 'ANGLE', 1: 'PAREN', 2: 'BRACE', 3: 'BRACK', 4: 'BAR', 5: 'DBAR',
  6: 'FLOOR', 7: 'CEILING', 8: 'OBRACK', 9: 'INTERVAL',
  13: 'ROOT', 14: 'FRACT', 15: 'SCRIPT', 16: 'UBAR', 17: 'OBAR',
  21: 'INTEG', 22: 'SUM', 23: 'PROD', 24: 'COPROD', 25: 'UNION', 26: 'INTER',
  28: 'LIM', 29: 'HBRACE', 30: 'LDIV', 31: 'SUB', 32: 'SUP', 33: 'SUBSUP',
};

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
  'pounds', 'Box', 'blacksquare', 'checkmark', 'bullet', 'bigcirc', 'ell', 'bigstar',
]);

function alignPileLines(renderedLines) {
  const clean = renderedLines.map(l => l.trim()).filter(l => l.length > 0);
  if (clean.length === 0) return '';
  if (clean.length === 1) return clean[0];

  // Insert `&` before the first top-level `=` if >=2 lines have a top-level `=`
  function findTopLevelEq(str) {
    let brace = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '\\') { i++; continue; }
      if (ch === '{') brace++;
      else if (ch === '}') brace = Math.max(0, brace - 1);
      else if (ch === '=' && brace === 0) return i;
    }
    return -1;
  }

  const eqIndices = clean.map(findTopLevelEq);
  const eqCount = eqIndices.filter(idx => idx >= 0).length;
  if (eqCount >= 2 && eqCount === clean.length) {
    const aligned = clean.map((l, i) => {
      const idx = eqIndices[i];
      const lhs = l.slice(0, idx).trim();
      const rhs = l.slice(idx).trim(); // starts with '='
      return `${lhs} &${rhs}`;
    });
    return `\\begin{aligned} ${aligned.join(' \\\\ ')} \\end{aligned}`;
  }
  return `\\begin{aligned} ${clean.join(' \\\\ ')} \\end{aligned}`;
}

class MtefReader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
    this.ver = 5;
    this.unsupportedTemplates = [];
    this.unknownRecords = [];
    this.unknownChars = [];
    this.hasMatrixOrComplex = false;
    this.typefaceMap = {};
    this.fontCount = 0;
  }

  eof() { return this.pos >= this.buf.length; }
  u8() { return this.buf[this.pos++]; }
  i8() { const v = this.buf.readInt8(this.pos); this.pos += 1; return v; }
  u16() { const v = this.buf.readUInt16LE(this.pos); this.pos += 2; return v; }
  i16() { const v = this.buf.readInt16LE(this.pos); this.pos += 2; return v; }
  cstr() {
    const start = this.pos;
    while (this.pos < this.buf.length && this.buf[this.pos] !== 0) this.pos++;
    const s = this.buf.subarray(start, this.pos).toString('latin1');
    if (this.pos < this.buf.length) this.pos++;
    return s;
  }

  readNudge() {
    const dx = this.i8();
    const dy = this.i8();
    if (dx === -128 && dy === -128) { this.i16(); this.i16(); }
  }

  readDimArrays(count) {
    let arraysRead = 0, hiPhase = true;
    while (arraysRead < count && !this.eof()) {
      const nib = hiPhase ? ((this.buf[this.pos] >> 4) & 0x0F) : (this.buf[this.pos] & 0x0F);
      hiPhase = !hiPhase;
      if (hiPhase) this.pos++;
      if (nib === 0x0F) arraysRead++;
    }
    if (!hiPhase && !this.eof()) this.pos++;
  }

  skipDimensionList() {
    const numSizes = this.u8(); this.readDimArrays(numSizes);
    const numSpaces = this.u8(); this.readDimArrays(numSpaces);
    const numStyles = this.u8();
    for (let i = 0; i < numStyles && !this.eof(); i++) {
      const tdef = this.u8();
      if (tdef !== 0) this.u8();
    }
  }

  parse() {
    if (this.buf.length < 5) return { ok: false, reason: 'buffer too short' };
    const mtefVer = this.u8();
    this.ver = mtefVer;
    this.u8(); // platform
    this.u8(); // product
    this.u8(); // prodVer
    this.u8(); // prodSub

    if (mtefVer === 5) {
      this.cstr(); // application key
      this.u8();   // eqnOptions
      const nodes = this.readObjectListV5(true);
      const latex = this.renderNodes(nodes).trim();
      return {
        ok: this.unsupportedTemplates.length === 0 && this.unknownRecords.length === 0 && this.unknownChars.length === 0 && !this.hasMatrixOrComplex,
        ver: 5,
        latex,
        unsupportedTemplates: this.unsupportedTemplates,
        unknownRecords: this.unknownRecords,
        unknownChars: this.unknownChars,
        hasMatrixOrComplex: this.hasMatrixOrComplex,
      };
    }

    if (mtefVer === 3) {
      const nodes = this.readObjectListV3(true);
      const latex = this.renderNodes(nodes).trim();
      return {
        ok: this.unsupportedTemplates.length === 0 && this.unknownRecords.length === 0 && this.unknownChars.length === 0 && !this.hasMatrixOrComplex,
        ver: 3,
        latex,
        unsupportedTemplates: this.unsupportedTemplates,
        unknownRecords: this.unknownRecords,
        unknownChars: this.unknownChars,
        hasMatrixOrComplex: this.hasMatrixOrComplex,
      };
    }

    return { ok: false, ver: mtefVer, reason: `unsupported MTEF version ${mtefVer}` };
  }

  readRulerRecord(isV3 = false) {
    if (this.eof()) return;
    if (isV3) {
      const raw = this.u8();
      if ((raw & 0x0F) !== 7) { this.pos--; return; }
      const nStops = this.u8();
      for (let i = 0; i < nStops && !this.eof(); i++) { this.u8(); this.u16(); }
      return;
    }
    // MTEF v5: inline ruler after LINE/PILE (opts & LP_RULER) normally begins directly with nStops
    // (no redundant tag=7 prefix), though older writers may include tag=7. Disambiguate cleanly:
    const peek = this.buf[this.pos];
    if (peek === 7 && this.pos + 1 < this.buf.length) {
      const nWith7 = this.buf[this.pos + 1];
      const after7 = this.pos + 2 + nWith7 * 3;
      const afterNo7 = this.pos + 1 + 7 * 3;
      const t7 = after7 < this.buf.length ? this.buf[after7] : -1;
      const tNo7 = afterNo7 < this.buf.length ? this.buf[afterNo7] : -1;
      if (nWith7 <= 20 && t7 >= 0 && t7 <= 19 && !(tNo7 >= 0 && tNo7 <= 19)) {
        this.pos++; // consume tag=7
      }
    }
    const nStops = this.u8();
    for (let i = 0; i < nStops && !this.eof(); i++) { this.u8(); this.u16(); }
  }

  readEmbellList(isV3 = false) {
    const emb = [];
    while (!this.eof()) {
      const raw = this.u8();
      const tag = isV3 ? (raw & 0x0F) : raw;
      if (tag === 0) break;
      if (tag === 6) {
        const opts = isV3 ? (raw >> 4) : this.u8();
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        emb.push(this.u8());
      } else {
        this.unknownRecords.push(`EMBELL_INNER(${raw})`);
        break;
      }
    }
    return emb;
  }

  readObjectListV3(isRoot = false) {
    const items = [];
    while (!this.eof()) {
      const raw = this.u8();
      const tag = raw & 0x0F;
      const opts = (raw >> 4) & 0x0F;

      if (tag === 0) {
        if (!isRoot) return items;
        break;
      }
      if (tag >= 10 && tag <= 14) continue; // FULL, SUB, SUB2, SYM, SUBSYM
      if (tag === 8) { // FONT (v3)
        const enc = this.u8();
        const name = this.cstr();
        this.fontCount++;
        this.typefaceMap[enc & 0x7F] = name;
        continue;
      }
      if (tag === 9) { // SIZE (v3)
        const lsize = this.u8();
        if (lsize === 100) { this.u8(); this.i16(); }
        else if (lsize === 101) { this.i16(); }
        else { this.u8(); }
        continue;
      }
      if (tag === 7) { // RULER
        const nStops = this.u8();
        for (let i = 0; i < nStops && !this.eof(); i++) { this.u8(); this.u16(); }
        continue;
      }
      if (tag === 1) { // LINE
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        if (opts & MTEF_OPT_LP_RULER) this.readRulerRecord(true);
        if (opts & MTEF_OPT_LINE_NULL) items.push({ kind: 'line', children: [] });
        else items.push({ kind: 'line', children: this.readObjectListV3(false) });
        continue;
      }
      if (tag === 2) { // CHAR (v3: typeface + uint16 charcode; embell list ONLY when opts & 0x04? Wait: in real v3 files opts=0x01 has NO embell!)
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const typefaceRaw = this.u8();
        const typeface = typefaceRaw & 0x7F;
        const mtcode = this.u16();
        let embell = [];
        // In Equation Editor 3.0 real streams: opts=0x01 is italic/var flag, NOT embell (embell list has tag 6 after)
        if (opts & 0x04) embell = this.readEmbellList(true);
        items.push({ kind: 'char', typeface, mtcode, enc8: mtcode <= 0xFF ? mtcode : null, enc16: null, embell });
        continue;
      }
      if (tag === 3) { // TMPL (v3)
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const selector = this.u8();
        let variation = this.u8();
        if (variation & 0x80) { const v2 = this.u8(); variation = (variation & 0x7F) | (v2 << 7); }
        const tmplOpts = this.u8();
        const slots = this.readObjectListV3(false);
        items.push({ kind: 'tmpl', ver: 3, selector, variation, tmplOpts, slots });
        continue;
      }
      if (tag === 4) { // PILE (v3)
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const halign = this.u8();
        const valign = this.u8();
        if (opts & MTEF_OPT_LP_RULER) this.readRulerRecord(true);
        const lines = this.readObjectListV3(false);
        items.push({ kind: 'pile', halign, valign, lines });
        continue;
      }
      if (tag === 5) { // MATRIX (v3)
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        this.u8(); this.u8(); this.u8();
        const rows = this.u8();
        const cols = this.u8();
        const rowPartBytes = Math.ceil((rows + 1) / 4);
        const colPartBytes = Math.ceil((cols + 1) / 4);
        this.pos += rowPartBytes + colPartBytes;
        const cells = this.readObjectListV3(false);
        this.hasMatrixOrComplex = true;
        items.push({ kind: 'matrix', rows, cols, cells });
        continue;
      }
      if (tag === 6) { // EMBELL (v3)
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const embellType = this.u8();
        items.push({ kind: 'embell', embellType });
        continue;
      }
      this.unknownRecords.push(`V3_TAG(${raw})@${this.pos - 1}`);
      break;
    }
    return items;
  }

  readObjectListV5(isRoot = false) {
    const items = [];
    while (!this.eof()) {
      const rawTag = this.u8();
      const tag = rawTag;
      if (tag === 0) { if (!isRoot) return items; break; }
      if (tag === 19) { this.cstr(); continue; }
      if (tag === 17) {
        this.u8();
        const fontName = this.cstr();
        this.fontCount++;
        this.typefaceMap[this.fontCount] = fontName;
        continue;
      }
      if (tag === 18) { this.u8(); this.skipDimensionList(); continue; }
      if (tag === 15) {
        // MTEF v5 COLOR record: color_def_index (unsigned int: 1 byte if <255 else 2 bytes)
        const idx = this.u8();
        if (idx === 255) this.u16();
        continue;
      }
      if (tag === 16) {
        // MTEF v5 COLOR_DEF record: options + 3x16-bit RGB (or 4x16-bit CMYK if opt&1) + optional cstr name (if opt&4)
        const opts = this.u8();
        this.pos += (opts & 0x01) ? 8 : 6;
        if (opts & 0x04) this.cstr();
        continue;
      }
      if (tag >= 10 && tag <= 14) continue;
      if (tag === 8) { this.u8(); this.u8(); continue; }
      if (tag === 9) {
        const lsize = this.u8();
        if (lsize === 100) { this.u8(); this.i16(); }
        else if (lsize === 101) { this.i16(); }
        else { this.u8(); }
        continue;
      }
      if (tag === 7) {
        const nStops = this.u8();
        for (let i = 0; i < nStops && !this.eof(); i++) { this.u8(); this.u16(); }
        continue;
      }
      if (tag === 4) {
        const opts = this.u8();
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const halign = this.u8();
        const valign = this.u8();
        if (opts & MTEF_OPT_LP_RULER) this.readRulerRecord(false);
        const lines = this.readObjectListV5(false);
        items.push({ kind: 'pile', halign, valign, lines });
        continue;
      }
      if (tag === 5) {
        const opts = this.u8();
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        this.u8(); this.u8(); this.u8();
        const rows = this.u8();
        const cols = this.u8();
        const rowPartBytes = Math.ceil((rows + 1) / 4);
        const colPartBytes = Math.ceil((cols + 1) / 4);
        this.pos += rowPartBytes + colPartBytes;
        const cells = this.readObjectListV5(false);
        this.hasMatrixOrComplex = true;
        items.push({ kind: 'matrix', rows, cols, cells });
        continue;
      }
      if (tag === 1) {
        const opts = this.u8();
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        if (opts & MTEF_OPT_LINE_LSPACE) this.u16();
        if (opts & MTEF_OPT_LP_RULER) this.readRulerRecord(false);
        if (opts & MTEF_OPT_LINE_NULL) items.push({ kind: 'line', children: [] });
        else items.push({ kind: 'line', children: this.readObjectListV5(false) });
        continue;
      }
      if (tag === 2) {
        const opts = this.u8();
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const typefaceRaw = this.u8();
        const typeface = typefaceRaw & 0x7F;
        let mtcode = null;
        if (!(opts & MTEF_OPT_CHAR_ENC_NO_MTCODE)) mtcode = this.u16();
        let enc8 = null, enc16 = null;
        if (opts & MTEF_OPT_CHAR_ENC_CHAR_8) enc8 = this.u8();
        if (opts & MTEF_OPT_CHAR_ENC_CHAR_16) enc16 = this.u16();
        let embell = [];
        if (opts & MTEF_OPT_CHAR_EMBELL) embell = this.readEmbellList(false);
        items.push({
          kind: 'char', typeface, mtcode, enc8, enc16, embell,
          isFuncStart: (opts & MTEF_OPT_CHAR_FUNC_START) !== 0,
        });
        continue;
      }
      if (tag === 3) {
        const opts = this.u8();
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const selector = this.u8();
        let variation = this.u8();
        if (variation & 0x80) { const v2 = this.u8(); variation = (variation & 0x7F) | (v2 << 7); }
        const tmplOpts = this.u8();
        const slots = this.readObjectListV5(false);
        items.push({ kind: 'tmpl', ver: 5, selector, variation, tmplOpts, slots });
        continue;
      }
      if (tag === 6) {
        const opts = this.u8();
        if (opts & MTEF_OPT_NUDGE) this.readNudge();
        const embellType = this.u8();
        items.push({ kind: 'embell', embellType });
        continue;
      }
      if (tag >= 100) {
        this.unknownRecords.push(`FUTURE(${tag})`);
        break;
      }
      this.unknownRecords.push(`TAG(${rawTag})@${this.pos - 1}`);
      break;
    }
    return items;
  }

  charToLatex(c) {
    const fontName = (this.typefaceMap[c.typeface] || '').toLowerCase();
    if (fontName.includes('symbol') || c.typeface === FN_SYMBOL) {
      if (c.mtcode !== null && MT_CHAR_TO_LATEX[c.mtcode] !== undefined) return MT_CHAR_TO_LATEX[c.mtcode];
      if (c.enc8 !== null && SYMBOL_8BIT[c.enc8] !== undefined) return SYMBOL_8BIT[c.enc8];
    }
    let ch = '';
    if (c.mtcode !== null) {
      if (MT_CHAR_TO_LATEX[c.mtcode] !== undefined) {
        ch = MT_CHAR_TO_LATEX[c.mtcode];
      } else if (c.mtcode >= 0x20 && c.mtcode <= 0x7E) {
        ch = String.fromCharCode(c.mtcode);
        if (ch === '{' || ch === '}' || ch === '%' || ch === '_' || ch === '&' || ch === '#' || ch === '$') {
          ch = '\\' + ch;
        }
      } else if (c.mtcode >= 0x80 && c.mtcode <= 0xFF) {
        ch = String.fromCharCode(c.mtcode);
      } else if (c.mtcode === 0x0009) {
        ch = ' ';
      } else if (c.mtcode >= 0xE000 && c.mtcode <= 0xF8FF) {
        if (c.enc8 !== null && SYMBOL_8BIT[c.enc8] !== undefined) ch = SYMBOL_8BIT[c.enc8];
        else { this.unknownChars.push(`PUA(0x${c.mtcode.toString(16)},tf=${c.typeface},fn=${fontName})`); return ''; }
      } else {
        this.unknownChars.push(`U+${c.mtcode.toString(16)}(tf=${c.typeface},fn=${fontName})`);
        return '';
      }
    } else if (c.enc8 !== null) {
      ch = String.fromCharCode(c.enc8);
    }

    for (const eb of c.embell || []) {
      switch (eb) {
        case 2: ch = `\\dot{${ch}}`; break;
        case 3: ch = `\\ddot{${ch}}`; break;
        case 5: ch = `${ch}'`; break;
        case 6: ch = `${ch}''`; break;
        case 8: ch = `\\tilde{${ch}}`; break;
        case 9: ch = `\\hat{${ch}}`; break;
        case 11: ch = `\\vec{${ch}}`; break;
        case 17: ch = `\\overline{${ch}}`; break;
        case 19: ch = `\\underline{${ch}}`; break;
        default: break;
      }
    }
    return ch;
  }

  renderNodes(nodes) {
    let out = '';
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      // Check for trailing EMBELL record attached to previous char in v3
      if (n.kind === 'embell') {
        if (n.embellType === 5) out += "'";
        else if (n.embellType === 6) out += "''";
        else this.unknownRecords.push(`STANDALONE_EMBELL(${n.embellType})`);
        continue;
      }
      out += this.renderNode(n);
    }
    return out;
  }

  renderNode(n) {
    if (!n) return '';
    if (n.kind === 'char') return this.charToLatex(n);
    if (n.kind === 'line') return this.renderNodes(n.children);
    if (n.kind === 'pile') return alignPileLines(n.lines.map(l => this.renderNode(l)));
    if (n.kind === 'matrix') { this.hasMatrixOrComplex = true; return ''; }
    if (n.kind === 'tmpl') return this.renderTemplate(n);
    return '';
  }

  renderTemplate(t) {
    // Filter out pure line/slot nodes vs trailing fence chars
    const slotNodes = t.slots.filter(sl => sl.kind === 'line' || sl.kind === 'pile' || sl.kind === 'tmpl');
    const s = slotNodes.map(sl => this.renderNode(sl));

    if (t.ver === 3) {
      const name = V3_TM[t.selector];
      if (!name) { this.unsupportedTemplates.push(`V3_TMPL(${t.selector},var=${t.variation})`); return ''; }
      switch (name) {
        case 'FRACT': return (t.variation & 0x02) ? `${(s[0] || '').trim()}/${(s[1] || '').trim()}` : `\\frac{${(s[0] || '').trim()}}{${(s[1] || '').trim()}}`;
        case 'SCRIPT': {
          // v3 TM_SCRIPT (15): slot[0]=sub, slot[1]=sup (either may be empty LINE_NULL)
          const sub = (s[0] || '').trim();
          const sup = (s[1] || '').trim();
          if (sub && sup) return `_{${sub}}^{${sup}}`;
          if (sup) return `^{${sup}}`;
          if (sub) return `_{${sub}}`;
          return '';
        }
        case 'SUB': return `_{${(s[0] || '').trim()}}`;
        case 'SUP': return `^{${(s[1] || s[0] || '').trim()}}`;
        case 'SUBSUP': return `_{${(s[0] || '').trim()}}^{${(s[1] || '').trim()}}`;
        case 'ROOT': {
          const body = (s[0] || '').trim();
          const idx = (s[1] || '').trim();
          return (t.variation === 1 && idx) ? `\\sqrt[${idx}]{${body}}` : `\\sqrt{${body}}`;
        }
        case 'PAREN': return `\\left(${s[0] || ''}\\right)`;
        case 'BRACK': return `\\left[${s[0] || ''}\\right]`;
        case 'BRACE': return `\\left\\{${s[0] || ''}\\right\\}`;
        case 'BAR': return `\\left|${s[0] || ''}\\right|`;
        case 'DBAR': return `\\left\\|${s[0] || ''}\\right\\|`;
        case 'ANGLE': return `\\left\\langle ${s[0] || ''}\\right\\rangle `;
        case 'FLOOR': return `\\left\\lfloor ${s[0] || ''}\\right\\rfloor `;
        case 'CEILING': return `\\left\\lceil ${s[0] || ''}\\right\\rceil `;
        case 'UBAR': return (t.variation & 0x01) ? `\\underline{\\underline{${s[0] || ''}}}` : `\\underline{${s[0] || ''}}`;
        case 'OBAR': return (t.variation & 0x01) ? `\\overline{\\overline{${s[0] || ''}}}` : `\\overline{${s[0] || ''}}`;
        case 'LDIV': this.hasMatrixOrComplex = true; this.unsupportedTemplates.push(`V3_LDIV(var=${t.variation})`); return '';
        default: this.unsupportedTemplates.push(`V3_TMPL_${name}(var=${t.variation})`); return '';
      }
    }

    // MTEF v5
    switch (t.selector) {
      case V5_TM.FRACT: return (t.variation & 0x02) ? `${(s[0] || '').trim()}/${(s[1] || '').trim()}` : `\\frac{${(s[0] || '').trim()}}{${(s[1] || '').trim()}}`;
      case V5_TM.SUP: return `^{${(s[1] || s[0] || '').trim()}}`;
      case V5_TM.SUB: return `_{${(s[0] || '').trim()}}`;
      case V5_TM.SUBSUP: return `_{${(s[0] || '').trim()}}^{${(s[1] || '').trim()}}`;
      case V5_TM.ROOT: {
        const body = (s[0] || '').trim();
        const idx = (s[1] || '').trim();
        return (t.variation === 1 && idx) ? `\\sqrt[${idx}]{${body}}` : `\\sqrt{${body}}`;
      }
      case V5_TM.PAREN: return `\\left(${s[0] || ''}\\right)`;
      case V5_TM.BRACK: return `\\left[${s[0] || ''}\\right]`;
      case V5_TM.BRACE: return `\\left\\{${s[0] || ''}\\right\\}`;
      case V5_TM.BAR: return `\\left|${s[0] || ''}\\right|`;
      case V5_TM.DBAR: return `\\left\\|${s[0] || ''}\\right\\|`;
      case V5_TM.ANGLE: return `\\left\\langle ${s[0] || ''}\\right\\rangle `;
      case V5_TM.FLOOR: return `\\left\\lfloor ${s[0] || ''}\\right\\rfloor `;
      case V5_TM.CEILING: return `\\left\\lceil ${s[0] || ''}\\right\\rceil `;
      case V5_TM.UBAR: return (t.variation & 0x01) ? `\\underline{\\underline{${s[0] || ''}}}` : `\\underline{${s[0] || ''}}`;
      case V5_TM.OBAR: return (t.variation & 0x01) ? `\\overline{\\overline{${s[0] || ''}}}` : `\\overline{${s[0] || ''}}`;
      case V5_TM.VEC: return `\\vec{${s[0] || ''}}`;
      case V5_TM.HAT: return `\\hat{${s[0] || ''}}`;
      case V5_TM.TILDE: return `\\tilde{${s[0] || ''}}`;
      case V5_TM.HBRACE:
        // Keep underbrace/overbrace as PNG for faithful horizontal brace rendering
        this.hasMatrixOrComplex = true;
        this.unsupportedTemplates.push(`HBRACE(var=${t.variation})`);
        return '';
      case V5_TM.STRIKE:
        // Keep crossed-out cancellations as PNG for faithful visual appearance
        this.hasMatrixOrComplex = true;
        this.unsupportedTemplates.push(`STRIKE(var=${t.variation})`);
        return '';
      case V5_TM.BOX:
        this.hasMatrixOrComplex = true;
        this.unsupportedTemplates.push(`BOX(var=${t.variation})`);
        return '';
      case V5_TM.LDIV:
        this.hasMatrixOrComplex = true;
        this.unsupportedTemplates.push(`LDIV(var=${t.variation})`);
        return '';
      default:
        this.unsupportedTemplates.push(`TMPL(${t.selector},var=${t.variation})`);
        return '';
    }
  }
}

function isSafeLatex(latex) {
  if (!latex || !latex.trim()) return false;
  if (latex.includes('\uFFFD')) return false;
  // Balanced braces check
  let depth = 0;
  for (let i = 0; i < latex.length; i++) {
    if (latex[i] === '\\') { i++; continue; }
    if (latex[i] === '{') depth++;
    else if (latex[i] === '}') depth--;
    if (depth < 0) return false;
  }
  if (depth !== 0) return false;
  // Every \command must be supported by math-render.js
  for (const m of latex.matchAll(/\\([a-zA-Z]+)/g)) {
    if (!SUPPORTED_LATEX_CMDS.has(m[1])) return false;
  }
  // Empty \frac{}{} or \sqrt{} check
  if (/\\frac\{\s*\}\{/.test(latex) || /\\frac\{[^{}]*\}\{\s*\}/.test(latex)) return false;
  if (/\\sqrt\{\s*\}/.test(latex)) return false;
  return true;
}

function decodeMathTypeOleToLatex(binBuf) {
  try {
    const mtef = readEquationNativeFromCFB(binBuf);
    if (!mtef) return { ok: false, reason: 'no Equation Native stream' };
    const reader = new MtefReader(mtef);
    const res = reader.parse();
    if (res.ok && (!res.latex || !res.latex.trim())) {
      res.ok = false;
      res.isEmpty = true;
      res.reason = 'empty-equation';
      return res;
    }
    if (res.ok && !isSafeLatex(res.latex)) {
      res.ok = false;
      res.reason = 'failed safety check';
    }
    return res;
  } catch (e) {
    return { ok: false, reason: `decode-error: ${e.message}` };
  }
}

module.exports = { readEquationNativeFromCFB, decodeMathTypeOleToLatex, isSafeLatex, MtefReader };
