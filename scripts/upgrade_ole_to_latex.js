'use strict';
/**
 * 威学题库 — 纯离线 MathType / Equation 3.0 截图 → 原生 LaTeX 公式精准升级脚本
 *
 * 原则（该用公式用公式，该截图的保留截图）：
 * - 仅对源 .docx 中 <w:object> 且 ProgID 为 Equation.DSMT4 / Equation.3 且预览图为 .wmf 的图片尝试解码
 * - 解码必须通过全部严格校验：无未识别记录/字符/模板、无矩阵/长除法/竖式/删除线/大括号跨行、花括号配对、
 *   全部 \command 均被 math-render.js 支持、无空 \frac{}{} 或 \sqrt{}
 * - 所有几何图、统计图、表格 PNG (*_tbl_*.png)、矢量裁剪图 (*_vec_*.png)、非 OLE 图片、删除线约分、
 *   大括号注释 (\underbrace)、竖式长除法、填空分式等 100% 保留为高清 PNG 截图！
 * - 零外网请求，直接用 Node 内置 zlib 读取原 .docx ZIP，不产生临时解压文件。
 *
 * 用法:
 *   node scripts/upgrade_ole_to_latex.js --dry-run
 *   node scripts/upgrade_ole_to_latex.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { decodeMathTypeOleToLatex } = require('./mtef_decoder.js');
const { classifyMathTypeOle } = require('./lib/ooxml.js');
const { mergeShatteredInlineBlocks, blocksToPlain } = require('./lib/layout_normalizer.js');

const ROOT = path.resolve(__dirname, '..');
const LIB = path.join(ROOT, '题目/DSE/必修数学/培生 初中數學與生活【教师资源 英文版】');
const BASE = path.join(ROOT, 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）');

// --- Minimal zero-dependency ZIP reader (reads EOCD + Central Directory + inflateRawSync) ---
function readZipEntries(filePath) {
  const buf = fs.readFileSync(filePath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error(`Invalid zip (no EOCD): ${filePath}`);
  const cdCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let off = cdOffset;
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
  return {
    entries,
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const lfh = e.localOff;
      if (buf.readUInt32LE(lfh) !== 0x04034b50) return null;
      const nameLen = buf.readUInt16LE(lfh + 26);
      const extraLen = buf.readUInt16LE(lfh + 28);
      const dataStart = lfh + 30 + nameLen + extraLen;
      const raw = buf.subarray(dataStart, dataStart + e.compSize);
      if (e.method === 0) return raw;
      if (e.method === 8) return zlib.inflateRawSync(raw);
      return null;
    },
  };
}

function listDocxRecursive(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) listDocxRecursive(p, out);
    else if (ent.isFile() && /\.docx$/i.test(ent.name) && !ent.name.startsWith('~$')) out.push(p);
  }
  return out;
}

const oleMapCache = new Map();
/**
 * For a given .docx path, return:
 *   byImgName: Map<imageBaseNameNoExt, { latex, ver, oleName, wmfName }>  (only verified OK equations!)
 *   byOleName: Map<oleBaseNameNoExt, { latex, ver, oleName, wmfName }>
 *   stats: { totalEq, okEq, keptAsPng, nonEqWmf, reasons }
 */
function parseDocxOleMap(docxPath) {
  if (oleMapCache.has(docxPath)) return oleMapCache.get(docxPath);
  const byImgName = new Map();
  const byOleName = new Map();
  const allWmfEqs = new Set();
  const stats = { totalEq: 0, okEq: 0, keptAsPng: 0, nonEqWmf: 0, reasons: {} };
  try {
    const zip = readZipEntries(docxPath);
    const relsBuf = zip.read('word/_rels/document.xml.rels');
    const xmlBuf = zip.read('word/document.xml');
    if (!relsBuf || !xmlBuf) {
      const empty = { byImgName, byOleName, allWmfEqs, stats };
      oleMapCache.set(docxPath, empty);
      return empty;
    }
    const rels = relsBuf.toString('utf8');
    const relMap = {};
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = m[0].match(/\bId="([^"]+)"/)?.[1];
      const tgt = m[0].match(/\bTarget="([^"]+)"/)?.[1];
      if (id && tgt) relMap[id] = tgt.replace(/^\//, '');
    }
    const xml = xmlBuf.toString('utf8');
    for (const m of xml.matchAll(/<w:object\b[^>]*>([\s\S]*?)<\/w:object>/g)) {
      const inner = m[1];
      const progId = inner.match(/\bProgID="([^"]+)"/i)?.[1] || '';
      const imgRid = inner.match(/<v:imagedata\b[^>]*\br:id="([^"]+)"/)?.[1];
      const oleRid = inner.match(/<o:OLEObject\b[^>]*\br:id="([^"]+)"/)?.[1];
      const imgTgt = imgRid ? relMap[imgRid] : null;
      const oleTgt = oleRid ? relMap[oleRid] : null;
      if (!imgTgt || !oleTgt) continue;
      if (!/^Equation\.(DSMT\d+|3)$/i.test(progId)) {
        if (/\.wmf$/i.test(imgTgt)) stats.nonEqWmf++;
        continue;
      }
      if (!/\.wmf$/i.test(imgTgt)) continue; // Safety: only WMF previews, never raster PNG/JPG diagrams!
      const imgKey = path.basename(imgTgt, path.extname(imgTgt)).toLowerCase(); // e.g. "image1"
      const oleKey = path.basename(oleTgt, path.extname(oleTgt)).toLowerCase(); // e.g. "oleobject1"
      allWmfEqs.add(imgKey);
      stats.totalEq++;

      const oleBuf = zip.read(oleTgt.startsWith('word/') ? oleTgt : `word/${oleTgt}`);
      if (!oleBuf) { stats.keptAsPng++; continue; }
      const cls = classifyMathTypeOle(oleBuf);
      if (cls.kind === 'latex' || cls.kind === 'text' || cls.kind === 'empty') {
        const rec = {
          kind: cls.kind,
          latex: cls.kind === 'latex' ? cls.latex : null,
          text: cls.kind === 'text' ? cls.text : null,
          ver: cls.ver,
          oleName: oleKey,
          wmfName: imgKey,
        };
        byImgName.set(imgKey, rec);
        byOleName.set(oleKey, rec);
        stats.okEq++;
      } else {
        stats.keptAsPng++;
        stats.reasons[cls.reason] = (stats.reasons[cls.reason] || 0) + 1;
      }
    }
  } catch (err) {
    stats.error = err.message;
  }
  const out = { byImgName, byOleName, allWmfEqs, stats };
  oleMapCache.set(docxPath, out);
  return out;
}

/** Build a fast lookup of all .docx files for a given book (1A or 1B) */
function buildDocxIndex(bookCode) {
  const bookDir = path.join(LIB, `培生 初中數學與生活【教师资源 英文版】${bookCode.toUpperCase()}`);
  const all = listDocxRecursive(bookDir);
  const find = (re) => all.filter(p => re.test(path.basename(p)) && !/_TE_/i.test(path.basename(p)));
  const findOne = (re) => {
    const hits = find(re);
    return hits.length === 1 ? hits[0] : (hits[0] || null);
  };
  return { all, find, findOne, bookCode: bookCode.toLowerCase() };
}

/** Resolve any image src inside Book_1A / Book_1B to { docxPath, imgKey?, oleKey? } */
function resolveImageToDocx(src, idx) {
  const fn = path.basename(src);
  // Skip tables, cropped vector diagrams, auto-rendered vector diagrams, raster photos
  if (/_tbl_\d+\.png$/i.test(fn) || /_tbl\.png$/i.test(fn) || /_table\.png$/i.test(fn) || /_vec_/i.test(fn) || /^autovec_/i.test(fn)) return null;
  if (/\.(jpe?g|gif)$/i.test(fn)) return null;
  const subDir = path.basename(path.dirname(path.dirname(src))); // e.g. Challenging_1B07, WS_1B, CAK_1A, Chapter_04_QBW
  const bc = idx.bookCode; // "1a" or "1b"

  // 0. Legacy AddRev manually re-exported WMF solutions: AR1A04_fixs_image5.png -> Add_Rev_1A04_Sol_e.docx
  const mFixs = fn.match(/^AR(1[AB])(\d{2})_fixs_(image\d+)\.png$/i);
  if (mFixs) {
    const docx = idx.findOne(new RegExp(`^Add_Rev_${mFixs[1]}${mFixs[2]}_Sol_e\\.docx$`, 'i'));
    return docx ? { docx, imgKey: mFixs[3].toLowerCase(), oleKey: null } : null;
  }

  // Extract trailing imageN / oleObjectN
  const mOle = fn.match(/^(.*?)_?(oleObject\d+)\.png$/i);
  const mImg = fn.match(/^(.*?)_?(image\d+)\.png$/i);
  if (!mOle && !mImg) return null;

  const prefix = (mOle ? mOle[1] : mImg[1]).replace(/_+$/, '');
  const imgKey = mImg ? mImg[2].toLowerCase() : null;
  const oleKey = mOle ? mOle[2].toLowerCase() : null;
  const wrap = (docx) => docx ? { docx, imgKey, oleKey } : null;

  // 1. Challenging Exercises: chal07_q_image3 / chal07_s_image1
  let m = prefix.match(/^chal(\d{2})_([qs])$/i);
  if (m) {
    const ch = m[1], kind = m[2].toLowerCase();
    const re = kind === 'q'
      ? new RegExp(`^Challenging_${bc}${ch}_e(-\\d+)?\\.docx$`, 'i')
      : new RegExp(`^Challenging_${bc}${ch}_Sol_e(-\\d+)?\\.docx$`, 'i');
    return wrap(idx.findOne(re));
  }

  // 2. TSA-type Questions: tsa07_image1
  m = prefix.match(/^tsa(\d{2})$/i);
  if (m) {
    return wrap(idx.findOne(new RegExp(`^${bc}${m[1]}_TSA_e(-\\d+)?\\.docx$`, 'i')));
  }

  // 3. Additional Revision Exercises: ar1b08_q_image1 / addrev1a01_s_oleObject5
  m = prefix.match(/^(?:ar|addrev)(?:1a|1b)(\d{2})_([qas])$/i);
  if (m) {
    const ch = m[1], k = m[2].toLowerCase();
    const re = k === 'q'
      ? new RegExp(`^Add_Rev_${bc}${ch}_e(-\\d+)?\\.docx$`, 'i')
      : k === 'a'
        ? new RegExp(`^Add_Rev_${bc}${ch}_Ans_e(-\\d+)?\\.docx$`, 'i')
        : new RegExp(`^Add_Rev_${bc}${ch}_Sol_e(-\\d+)?\\.docx$`, 'i');
    return wrap(idx.findOne(re));
  }

  // 4. Question Bank Word Files: qbw_1a04_qs_image11 / qbw_1b09_sol_image1 / qs_oleObject11 / sol_oleObject11
  m = prefix.match(/^qbw_(?:1a|1b)(\d{2})_(qs|sol)$/i);
  if (m) {
    const ch = m[1], k = m[2].toLowerCase();
    const re = k === 'qs'
      ? new RegExp(`^QBW_${bc}Ch${ch}_Qs_ENG\\.docx$`, 'i')
      : new RegExp(`^QBW_${bc}Ch${ch}_SOL_ENG\\.docx$`, 'i');
    return wrap(idx.findOne(re));
  }
  if (/^Chapter_01_QBW|^Chapter_01_Pilot/i.test(subDir)) {
    if (prefix === 'qs') return wrap(idx.findOne(new RegExp(`^QBW_${bc}Ch01_Qs_ENG\\.docx$`, 'i')));
    if (prefix === 'sol') return wrap(idx.findOne(new RegExp(`^QBW_${bc}Ch01_SOL_ENG\\.docx$`, 'i')));
  }

  // 5. Worksheets: BWS07_sol_image4, EWS10_sol_image4, BWS10_4_image2, EWS02_3_image6, BWS02_1A_image2
  m = prefix.match(/^(BWS|EWS)(\d{2})_(sol|ans|[0-9]+[AB]?)$/i);
  if (m) {
    const kind = m[1].toUpperCase() === 'BWS' ? 'BasicWS' : 'EnhancedWS';
    const ch = m[2], part = m[3];
    if (/^sol$/i.test(part)) return wrap(idx.findOne(new RegExp(`^${kind}_${bc}${ch}_Sol_e\\.docx$`, 'i')));
    if (/^ans$/i.test(part)) return wrap(idx.findOne(new RegExp(`^${kind}_${bc}${ch}_Ans_e\\.docx$`, 'i')));
    const pPad = /^\d$/.test(part) ? '0' + part : part.replace(/^(\d)([AB])$/i, '0$1$2');
    return wrap(idx.findOne(new RegExp(`^${kind}_${bc}${ch}_${pPad}e\\.docx$`, 'i')));
  }

  // 6. CAK Quizzes: QZ1A01S1_q_image2 / QZ1B10S2_m_image3 (spaces OR underscores in filename!)
  m = prefix.match(/^QZ(1[AB])(\d{2})S(\d+)_([qm])$/i);
  if (m) {
    const b = m[1], ch = m[2], s = m[3], k = m[4].toLowerCase();
    const re = k === 'q'
      ? new RegExp(`^${b}${ch}[_ ]Section[_ ]${s}[_ ]Quiz[_ ]E\\.docx$`, 'i')
      : new RegExp(`^${b}${ch}[_ ]Section[_ ]${s}[_ ]Quiz[_ ]E[_ ]Marking\\.docx$`, 'i');
    return wrap(idx.findOne(re));
  }

  // 7. CAK Tests: TS1B10_q_image2 / TS1B12_m_image10
  m = prefix.match(/^TS(1[AB])(\d{2})_([qm])$/i);
  if (m) {
    const b = m[1], ch = m[2], k = m[3].toLowerCase();
    const re = k === 'q'
      ? new RegExp(`^${b}${ch}[_ ]Test[_ ]E\\.docx$`, 'i')
      : new RegExp(`^${b}${ch}[_ ]Test[_ ]E[_ ]Marking\\.docx$`, 'i');
    return wrap(idx.findOne(re));
  }

  // 8. CAK Exams: EX2020PI_m_image1 / EX2023PII_q_image1 / EX2020EI_m_image1 / EX2020EII_q_image1
  m = prefix.match(/^EX(\d{4})(PI|PII|EI|EII)_([qm])$/i);
  if (m) {
    const yr = m[1];
    const pCode = m[2].toUpperCase();
    const paperRe = pCode === 'PII' ? 'PaperII' : pCode === 'PI' ? 'PaperI' : pCode === 'EII' ? 'ExtraII' : 'ExtraI';
    const k = m[3].toLowerCase();
    const termRe = bc === '1a' ? 'First[_ ]Term[_ ]Exam' : 'Final[_ ]Exam';
    const re = yr === '2020'
      ? (k === 'q'
          ? new RegExp(`^${bc}[_ ]${termRe}[_ ]${paperRe}[_ ]E\\.docx$`, 'i')
          : new RegExp(`^${bc}[_ ]${termRe}[_ ]${paperRe}[_ ]E[_ ]Marking\\.docx$`, 'i'))
      : (k === 'q'
          ? new RegExp(`^${bc}[_ ]${termRe}[_ ]${paperRe}[_ ]${yr}[_ ]E\\.docx$`, 'i')
          : new RegExp(`^${bc}[_ ]${termRe}[_ ]${paperRe}[_ ]${yr}[_ ]E[_ ]Marking\\.docx$`, 'i'));
    return wrap(idx.findOne(re));
  }

  return null;
}

function mkLatexBlock(latex) {
  const isBlock = latex.includes('\\begin{aligned}');
  return {
    _type: 'block',
    _key: 'b_' + Math.random().toString(36).slice(2, 9),
    style: 'normal',
    markDefs: [],
    children: [
      {
        _type: 'latexFormula',
        _key: 'lf_' + Math.random().toString(36).slice(2, 9),
        latex,
        displayMode: isBlock ? 'block' : 'inline',
        subject: 'math',
        title: '',
        source: 'mtef',
        styles: {},
      },
    ],
  };
}

function upgradeBook(bookName, dryRun) {
  const bookCode = bookName.replace(/^Book_/i, '').toLowerCase();
  const idx = buildDocxIndex(bookCode);
  const dsPath = path.join(BASE, bookName, 'questions.json');
  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf8'));

  let converted = 0, convertedV3 = 0, convertedV5 = 0;
  let keptNonEq = 0, keptDecodeFail = 0, unresolved = 0;
  const convertedByFolder = new Map();
  const keptReasons = {};
  const unresolvedSamples = [];
  const referencedSrcs = new Set();
  const convertedSrcs = new Set();
  const sampleConversions = [];

  for (const s of ds.sections) {
    const folder = s.chapterPath?.[0] || 'Other';
    for (const q of s.questions) {
      const it = q.data?.exercise?.item_list?.[0];
      if (!it) continue;
      const slots = [
        ['stem', it.text],
        ['answer', it.answer],
        ['analysis', it.analysis],
        ...((it.options || []).map((o, i) => [`opt${i}`, o.text])),
      ];
      for (const [slotName, arr] of slots) {
        if (!Array.isArray(arr)) continue;
        let slotModified = false;
        for (let bi = 0; bi < arr.length; bi++) {
          const b = arr[bi];
          if (!b || b._type !== 'image' || !b.src) continue;
          const res = resolveImageToDocx(b.src, idx);
          if (!res) {
            keptNonEq++;
            const fn = path.basename(b.src);
            if (!/_tbl|_table|_vec_|^autovec_|\.(jpe?g|gif)$/i.test(fn)) {
              if (unresolvedSamples.length < 6) unresolvedSamples.push(`${folder}:${fn}`);
              unresolved++;
            }
            referencedSrcs.add(b.src);
            continue;
          }
          const oleMap = parseDocxOleMap(res.docx);
          const rec = res.oleKey ? oleMap.byOleName.get(res.oleKey) : oleMap.byImgName.get(res.imgKey);
          if (rec) {
            convertedSrcs.add(b.src);
            slotModified = true;
            if (!dryRun) {
              if (rec.kind === 'empty') {
                arr.splice(bi, 1);
                bi--;
              } else {
                arr[bi] = rec.kind === 'text'
                  ? {
                      _type: 'block',
                      _key: 'b_' + Math.random().toString(36).slice(2, 9),
                      style: 'normal',
                      markDefs: [],
                      children: [{ _type: 'span', _key: 's_' + Math.random().toString(36).slice(2, 9), text: rec.text, marks: [] }],
                    }
                  : mkLatexBlock(rec.latex);
              }
            }
            converted++;
            if (rec.ver === 3) convertedV3++; else convertedV5++;
            convertedByFolder.set(folder, (convertedByFolder.get(folder) || 0) + 1);
            if (sampleConversions.length < 20) {
              sampleConversions.push(`[${q.num}/${slotName}/v${rec.ver}/${rec.kind}] ${path.basename(b.src)} => ${rec.latex || rec.text || '(removed empty OLE)'}`);
            }
          } else {
            // Check whether it was a failed equation or simply a real diagram/photo!
            const wasEq = res.oleKey ? true : oleMap.allWmfEqs.has(res.imgKey);
            if (wasEq) {
              keptDecodeFail++;
              for (const [rk, rv] of Object.entries(oleMap.stats.reasons)) {
                keptReasons[rk] = (keptReasons[rk] || 0) + 1;
              }
            } else {
              keptNonEq++;
            }
            referencedSrcs.add(b.src);
          }
        }
        if (!dryRun && slotModified) {
          mergeShatteredInlineBlocks(arr);
          if (slotName === 'stem') it.plain_text = blocksToPlain(it.text);
        }
      }
    }
  }

  console.log(`\n==================== ${bookName} (${dryRun ? 'DRY-RUN' : 'APPLIED'}) ====================`);
  console.log(`Converted PNG -> LaTeX: ${converted} (MTEF v5=${convertedV5}, MTEF v3=${convertedV3})`);
  console.log(`Kept as PNG: non-equation/diagram/table/vec=${keptNonEq}, complex/unsafe OLE=${keptDecodeFail}, unresolvedPrefix=${unresolved}`);
  console.log('Converted by folder:');
  for (const [f, c] of convertedByFolder.entries()) console.log(`  ${f.padEnd(32)} +${c} formulas`);
  if (sampleConversions.length) {
    console.log('Sample conversions:');
    for (const sc of sampleConversions) console.log(' ', sc);
  }
  if (unresolvedSamples.length) console.log('Unresolved prefix samples:', unresolvedSamples);

  if (!dryRun) {
    fs.writeFileSync(dsPath, JSON.stringify(ds, null, 2) + '\n', 'utf8');
    // Delete orphaned converted PNGs safely (only if never referenced anywhere else in this book)
    let deleted = 0;
    for (const src of convertedSrcs) {
      if (referencedSrcs.has(src)) continue;
      const abs = path.join(ROOT, src);
      if (fs.existsSync(abs)) {
        fs.unlinkSync(abs);
        deleted++;
      }
    }
    console.log(`Saved ${bookName}/questions.json | Deleted ${deleted} orphaned converted formula PNGs`);
  }
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  upgradeBook('Book_1A', dryRun);
  upgradeBook('Book_1B', dryRun);
}
main();
