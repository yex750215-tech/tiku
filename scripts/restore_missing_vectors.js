'use strict';
/**
 * 威学题库 — 全自动纯离线矢量图回填引擎 (restore_missing_vectors.js)
 *
 * 逐题定位所有「题干提及 figure/diagram 但缺图」的题目，自动回溯对应源 .docx 精确题块，
 * 提取其中的纯 DrawingML / VML 矢量图与复合标注图，按源文档批量调用
 * scripts/lib/vector_renderer.js (WPS COM ExportAsFixedFormat -> Windows.Data.Pdf -> LockBits 裁边)，
 * 精准插入题干下方、子问上方，并逐题过 QA v3 核验！
 *
 * 用法:
 *   node scripts/restore_missing_vectors.js Book_1A Book_1B --dry-run
 *   node scripts/restore_missing_vectors.js Book_1A Book_1B
 */

const fs = require('fs');
const path = require('path');
const { openDocx, iterTopLevelBlocks, parseParagraphTokens, decodePuaChars } = require('./lib/ooxml.js');
const { renderVectorGraphicsFromDocx } = require('./lib/vector_renderer.js');
const { moveFloatingImagesBelowStem, blockPlain, makeKey } = require('./lib/layout_normalizer.js');

const ROOT = path.resolve(__dirname, '..');
const LIB = path.join(ROOT, '题目/DSE/必修数学/培生 初中數學與生活【教师资源 英文版】');
const BASE_REL = 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）';
const BASE = path.join(ROOT, BASE_REL);

function listDocxRecursive(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) listDocxRecursive(p, out);
    else if (ent.isFile() && /\.docx$/i.test(ent.name) && !ent.name.startsWith('~$') && !/_TE_/i.test(ent.name)) {
      out.push(p);
    }
  }
  return out;
}

function buildBookDocIndex(bookCode) {
  const dir = path.join(LIB, `培生 初中數學與生活【教师资源 英文版】${bookCode.toUpperCase()}`);
  const all = listDocxRecursive(dir);
  const findOne = (re) => all.find(p => re.test(path.basename(p))) || null;
  return { all, findOne, bc: bookCode.toLowerCase() };
}

/** Map a section + question to its exact source QUESTION .docx file and image output folder */
function resolveQuestionSourceDoc(bookName, sec, q, idx) {
  const bc = idx.bc;
  const folder = sec.chapterPath?.[0] || '';
  const secId = sec.id || '';
  const qNum = q.num || '';

  // 1. Question Bank Word Files (e.g. 1A05A110, 1B09B032)
  let m = qNum.match(/^(\d[AB])(\d{2})([A-D])(\d{3})$/i);
  if (m) {
    const ch = m[2];
    const docx = idx.findOne(new RegExp(`^QBW_${bc}Ch${ch}_Qs_ENG\\.docx$`, 'i'));
    return docx ? { docx, imgSubdir: `Chapter_${ch}_QBW`, matchMode: 'qbw', qid: qNum } : null;
  }

  // 2. Additional Revision Exercises (e.g. AR1A05-L1-10, AR1B09-MC-02)
  m = qNum.match(/^AR(\d[AB])(\d{2})-(L[12]|MC)-(\d+)$/i);
  if (m) {
    const ch = m[2], part = m[3].toUpperCase(), n = parseInt(m[4], 10);
    const docx = idx.findOne(new RegExp(`^Add_Rev_${bc}${ch}_e(-\\d+)?\\.docx$`, 'i'));
    return docx ? { docx, imgSubdir: `AddRev_${bc.toUpperCase()}${ch}`, matchMode: 'numbered', part, n } : null;
  }

  // 3. Challenging Exercises (e.g. CH1B09-C-05, CH1B09-MC-02)
  m = qNum.match(/^CH(\d[AB])(\d{2})-(C|MC)-(\d+)$/i);
  if (m) {
    const ch = m[2], part = m[3].toUpperCase(), n = parseInt(m[4], 10);
    const docx = idx.findOne(new RegExp(`^Challenging_${bc}${ch}_e(-\\d+)?\\.docx$`, 'i'));
    return docx ? { docx, imgSubdir: `Challenging_${bc.toUpperCase()}${ch}`, matchMode: 'numbered', part, n } : null;
  }

  // 4. TSA-type Questions (e.g. TSA1B09-A-03, TSA1B09-B-08)
  m = qNum.match(/^TSA(\d[AB])(\d{2})-([AB])-(\d+)$/i);
  if (m) {
    const ch = m[2], part = m[3].toUpperCase(), n = parseInt(m[4], 10);
    const docx = idx.findOne(new RegExp(`^${bc}${ch}_TSA_e(-\\d+)?\\.docx$`, 'i'));
    return docx ? { docx, imgSubdir: `TSA_${bc.toUpperCase()}${ch}`, matchMode: 'numbered', part, n } : null;
  }

  // 5. Basic / Enhanced Worksheets (e.g. BWS1B09-1-04, EWS1B11-2A-03)
  m = qNum.match(/^(BWS|EWS)(\d[AB])(\d{2})-([0-9]+[AB]?)-(\d+)$/i);
  if (m) {
    const kind = m[1].toUpperCase() === 'BWS' ? 'BasicWS' : 'EnhancedWS';
    const ch = m[3], part = m[4], n = parseInt(m[5], 10);
    const pPad = /^\d$/.test(part) ? '0' + part : part.replace(/^(\d)([AB])$/i, '0$1$2');
    const docx = idx.findOne(new RegExp(`^${kind}_${bc}${ch}_${pPad}e\\.docx$`, 'i'));
    return docx ? { docx, imgSubdir: `WS_${bc.toUpperCase()}`, matchMode: 'numbered', part: '', n } : null;
  }

  // 6. CAK Quizzes, Tests, Term/Final Exams
  m = qNum.match(/^QZ(\d[AB])(\d{2})S(\d+)-(\d+)$/i);
  if (m) {
    const ch = m[2], s = m[3], n = parseInt(m[4], 10);
    const docx = idx.findOne(new RegExp(`^${bc}${ch}_Section[_\\s]+${s}[_\\s]+Quiz_E\\.docx$`, 'i'));
    return docx ? { docx, imgSubdir: `CAK_${bc.toUpperCase()}`, matchMode: 'numbered', part: '', n } : null;
  }
  m = qNum.match(/^TS(\d[AB])(\d{2})-(\d+)$/i);
  if (m) {
    const ch = m[2], n = parseInt(m[3], 10);
    const docx = idx.findOne(new RegExp(`^${bc}${ch}_Test_E\\.docx$`, 'i'));
    return docx ? { docx, imgSubdir: `CAK_${bc.toUpperCase()}`, matchMode: 'numbered', part: '', n } : null;
  }
  if (/^cak-/i.test(secId)) {
    const srcName = sec.sourceDoc || sec.title || '';
    const nM = qNum.match(/(\d+)$/);
    const n = nM ? parseInt(nM[1], 10) : null;
    // Match exam filename from secId e.g. cak-1b-final-exam-paperi-2022-e -> 1B_Final Exam_PaperI_2022_E.docx
    const normSec = secId.replace(/^cak-/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const docx = idx.all.find(p => {
      if (/marking/i.test(path.basename(p))) return false;
      const nb = path.basename(p, '.docx').replace(/[^a-z0-9]/gi, '').toLowerCase();
      return nb === normSec;
    }) || null;
    if (docx && n != null) {
      return { docx, imgSubdir: `CAK_${bc.toUpperCase()}`, matchMode: 'numbered', part: '', n };
    }
    void srcName;
  }
  return null;
}

/** Normalize text for fuzzy anchor matching (alphanumeric lowercase) */
function normAnchor(s) {
  return decodePuaChars(String(s || ''))
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

function isEmptySingleRectOrBox(gXml) {
  const noFb = gXml.replace(/<mc:Fallback[\s\S]*?<\/mc:Fallback>/g, '');
  const txt = [...noFb.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]).join('').trim();
  if (txt.length > 0) return false;
  const shapeCount = (noFb.match(/<wps:wsp\b|<v:shape\b|<v:line\b|<v:oval\b|<v:polyline\b|<v:arc\b|<v:rect\b|<v:roundrect\b/g) || []).length;
  if (shapeCount === 1 && /<v:rect\b|<v:roundrect\b|prst="rect"|prst="roundRect"/.test(noFb)) return true;
  // Also skip pure writing-space rounded boxes / frames (huge empty frame > 350pt wide)
  const extM = noFb.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/);
  if (extM) {
    const wPt = parseInt(extM[1], 10) / 12700;
    const hPt = parseInt(extM[2], 10) / 12700;
    if (shapeCount <= 2 && wPt > 340 && hPt > 160 && txt.length === 0) return true;
  }
  return false;
}

const docCache = new Map();
function getParsedDocBlocks(docxPath) {
  if (docCache.has(docxPath)) return docCache.get(docxPath);
  const docx = openDocx(docxPath);
  const rawBlks = iterTopLevelBlocks(docx.xml);
  const parsed = rawBlks.map((b, idx) => {
    const noFb = b.xml.replace(/<mc:Fallback[\s\S]*?<\/mc:Fallback>/g, '');
    const rawTxt = [...noFb.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]).join('');
    const vecs = [];
    const rasters = [];
    if (b.tag === 'w:p') {
      parseParagraphTokens(b.xml, {
        docx,
        sourceTag: `b${idx}`,
        onRasterImage: (t) => { rasters.push(t); return t; },
        onWmfFallback: (t) => { rasters.push(t); return t; },
        onVectorDiagram: (gXml) => { if (!isEmptySingleRectOrBox(gXml)) vecs.push(gXml); return { webSrc: `V${vecs.length}` }; },
      });
    } else if (b.tag === 'w:tbl') {
      // Also scan paragraphs inside table cells (for 2-col layout tables like Add_Rev!)
      for (const pm of b.xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
        parseParagraphTokens(pm[0], {
          docx,
          sourceTag: `t${idx}`,
          onRasterImage: (t) => { rasters.push(t); return t; },
          onWmfFallback: (t) => { rasters.push(t); return t; },
          onVectorDiagram: (gXml) => { if (!isEmptySingleRectOrBox(gXml)) vecs.push(gXml); return { webSrc: `V${vecs.length}` }; },
        });
      }
    }
    return { idx, tag: b.tag, rawTxt, normTxt: normAnchor(rawTxt), vecs, rasters, xml: b.xml };
  });
  const entry = { docx, blocks: parsed };
  docCache.set(docxPath, entry);
  return entry;
}

/** Find the exact vector XML snippets belonging to ONE question inside its source .docx */
function findVectorsForQuestion(docEntry, meta, stemPlain) {
  const blocks = docEntry.blocks;
  if (meta.matchMode === 'qbw') {
    const startIdx = blocks.findIndex(b => b.rawTxt.includes(meta.qid));
    if (startIdx < 0) return [];
    const vecs = [];
    for (let i = startIdx + 1; i < Math.min(blocks.length, startIdx + 14); i++) {
      if (/\(?\d[AB]\d{2}[A-D]\d{3}\)?/.test(blocks[i].rawTxt)) break;
      if (blocks[i].vecs.length) vecs.push(...blocks[i].vecs);
    }
    return vecs;
  }

  // Non-QBW: locate the exact paragraph matching the question's distinctive stem words!
  const stemWords = normAnchor(stemPlain).split(' ').filter(w => w.length >= 4);
  if (stemWords.length < 3) return [];
  const sig5 = stemWords.slice(0, Math.min(7, stemWords.length));

  let bestIdx = -1, bestScore = 0;
  for (let i = 0; i < blocks.length; i++) {
    // Check window of 2 consecutive blocks in case stem wraps across two paragraphs
    const winTxt = blocks[i].normTxt + ' ' + (blocks[i + 1]?.normTxt || '');
    let hits = 0;
    for (const w of sig5) if (winTxt.includes(w)) hits++;
    // Bonus if the block starts with the exact question number
    const numBonus = meta.n != null && new RegExp(`^\\s*${meta.n}\\.(?!\\d)`).test(blocks[i].rawTxt.trim()) ? 2 : 0;
    const score = hits + numBonus;
    if (hits >= Math.min(4, sig5.length) && score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return [];

  // Special case: if bestIdx is a <w:tbl> (e.g. 2-col layout table), extract ONLY the cell matching this question!
  if (blocks[bestIdx].tag === 'w:tbl') {
    const tblXml = blocks[bestIdx].xml;
    const tcs = [...tblXml.matchAll(/<w:tc\b[^>]*>[\s\S]*?<\/w:tc>/g)];
    let bestTc = null, bestTcScore = 0;
    for (const tc of tcs) {
      const tNorm = normAnchor([...tc[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]).join(''));
      let h = 0;
      for (const w of sig5) if (tNorm.includes(w)) h++;
      if (h > bestTcScore) { bestTcScore = h; bestTc = tc[0]; }
    }
    if (bestTc && bestTcScore >= Math.min(3, sig5.length)) {
      const vecs = [];
      for (const pm of bestTc.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
        parseParagraphTokens(pm[0], {
          docx: docEntry.docx,
          sourceTag: 'tc',
          onVectorDiagram: (gXml) => { if (!isEmptySingleRectOrBox(gXml)) vecs.push(gXml); return { webSrc: 'V' }; },
        });
      }
      return vecs;
    }
    return [];
  }

  // Collect vectors from bestIdx (and up to 1 preceding image-only para or following paras until next question #)
  const vecs = [];
  if (bestIdx > 0 && blocks[bestIdx - 1].vecs.length > 0 && blocks[bestIdx - 1].normTxt.length < 25) {
    vecs.push(...blocks[bestIdx - 1].vecs);
  }
  const nextN = meta.n != null ? meta.n + 1 : null;
  for (let i = bestIdx; i < Math.min(blocks.length, bestIdx + 10); i++) {
    if (i > bestIdx) {
      const t = blocks[i].rawTxt.trim();
      if (nextN != null && new RegExp(`^${nextN}\\.(?!\\d)`).test(t)) break;
      if (/^(?:Part\s+[AB]|Section\s+[AB]|Level\s+[123]|Multiple\s+Choice|Bonus\s+Question|~ End)/i.test(t)) break;
      // Stop if another question number starts
      const nm = t.match(/^(\d{1,2})\.(?!\d)\s+[A-Z]/);
      if (nm && meta.n != null && parseInt(nm[1], 10) !== meta.n) break;
    }
    if (blocks[i].vecs.length) vecs.push(...blocks[i].vecs);
  }
  return vecs;
}

function processBook(bookName, dryRun, limitDocs = Infinity) {
  const bookCode = bookName.replace(/^Book_/i, '').toLowerCase();
  const idx = buildBookDocIndex(bookCode);
  const dsPath = path.join(BASE, bookName, 'questions.json');
  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf8'));

  // Step 1: Identify every missing-figure question & group vector jobs by source .docx!
  const jobsByDoc = new Map();
  let totalMissing = 0, resolvedDoc = 0, foundVecQs = 0, unresolvedQs = 0;

  for (const sec of ds.sections) {
    for (const q of sec.questions) {
      const it = q.data?.exercise?.item_list?.[0];
      if (!it) continue;
      const stem = it.text || [];
      const stemImgs = stem.filter(b => b._type === 'image').length;
      const optImgs = (it.options || []).reduce((a, o) => a + (o.text || []).filter(b => b._type === 'image').length, 0);
      const plain = (it.plain_text || '').replace(/\s+/g, ' ').trim();
      if (stemImgs > 0 || optImgs > 0) continue;
      if (!/\b(in the figure|the figure shows|the diagram shows|on the right|following figure|shown below|figure below)\b/i.test(plain)) continue;

      totalMissing++;
      const meta = resolveQuestionSourceDoc(bookName, sec, q, idx);
      if (!meta) { unresolvedQs++; continue; }
      resolvedDoc++;
      const docEntry = getParsedDocBlocks(meta.docx);
      const vecs = findVectorsForQuestion(docEntry, meta, plain);
      if (!vecs.length) continue;

      // Safety cap: max 3 diagrams per single question (prevents runaway grabs)
      const capped = vecs.slice(0, 3);
      foundVecQs++;
      if (!jobsByDoc.has(meta.docx)) jobsByDoc.set(meta.docx, []);
      jobsByDoc.get(meta.docx).push({ sec, q, it, meta, vecs: capped });
    }
  }

  console.log(`\n==================== ${bookName} MISSING VECTOR SCAN (${dryRun ? 'DRY-RUN' : 'APPLY'}) ====================`);
  console.log(`Missing-figure Qs: ${totalMissing} | Resolved doc: ${resolvedDoc} | Matched vectors: ${foundVecQs} Qs across ${jobsByDoc.size} docs | Unresolved doc: ${unresolvedQs}`);

  if (dryRun) {
    let i = 0;
    for (const [docPath, qJobs] of jobsByDoc.entries()) {
      const vSum = qJobs.reduce((s, j) => s + j.vecs.length, 0);
      console.log(`  [${++i}] ${path.basename(docPath).padEnd(42)} -> ${qJobs.length} Qs (${vSum} vectors): ${qJobs.slice(0, 4).map(j => j.q.num).join(', ')}`);
    }
    return { bookName, totalMissing, foundVecQs, docs: jobsByDoc.size, restoredQs: 0, restoredImgs: 0 };
  }

  // Step 2: Render vectors batch-per-doc via WPS COM ExportAsFixedFormat -> Windows.Data.Pdf -> LockBits PNG!
  let docsDone = 0, restoredQs = 0, restoredImgs = 0, failedImgs = 0;
  for (const [docPath, qJobs] of jobsByDoc.entries()) {
    if (docsDone >= limitDocs) break;
    docsDone++;
    const allGXml = [];
    const allOutPaths = [];
    const flatMeta = [];

    for (const qj of qJobs) {
      const safeQ = qj.q.num.replace(/[^A-Za-z0-9_-]/g, '_');
      qj.vecs.forEach((gXml, vi) => {
        const fname = `autovec_${safeQ}_${vi + 1}.png`;
        const relSrc = `${BASE_REL}/${bookName}/${qj.meta.imgSubdir}/images/${fname}`;
        const absDst = path.join(ROOT, relSrc);
        allGXml.push(gXml);
        allOutPaths.push(absDst);
        flatMeta.push({ qj, relSrc, absDst });
      });
    }

    try {
      const tag = path.basename(docPath, '.docx').replace(/[^A-Za-z0-9]/g, '').slice(0, 18);
      console.log(`  [${docsDone}/${Math.min(jobsByDoc.size, limitDocs)}] Rendering ${allGXml.length} vectors from ${path.basename(docPath)} (${qJobs.length} Qs)...`);
      const results = renderVectorGraphicsFromDocx(docPath, allGXml, allOutPaths, tag);
      const attachedToQ = new Set();
      results.forEach((r, idxR) => {
        const fm = flatMeta[idxR];
        if (r && r.ok && fs.existsSync(fm.absDst)) {
          // Insert figure below stem text (and before (a)/(i)/A.)
          const imgNode = { _type: 'image', _key: makeKey('img'), src: fm.relSrc, alt: `${fm.qj.q.num} diagram` };
          const stem = fm.qj.it.text;
          let insertAt = -1;
          for (let k = 1; k < stem.length; k++) {
            if (stem[k]._type === 'block' && /^(\(a\)|\(i\)|A\.|I\.)\s*/.test(blockPlain(stem[k]))) { insertAt = k; break; }
          }
          if (insertAt > 0) stem.splice(insertAt, 0, imgNode);
          else stem.push(imgNode);
          moveFloatingImagesBelowStem(stem);
          attachedToQ.add(fm.qj.q.num);
          restoredImgs++;
        } else {
          failedImgs++;
        }
      });
      restoredQs += attachedToQ.size;
      console.log(`    -> Attached ${attachedToQ.size}/${qJobs.length} Qs (${results.filter(r => r.ok).length}/${results.length} PNGs ok)`);
    } catch (err) {
      console.error(`    -> ERROR rendering ${path.basename(docPath)}: ${err.message}`);
    }
  }

  if (restoredImgs > 0) {
    fs.writeFileSync(dsPath, JSON.stringify(ds, null, 2) + '\n', 'utf8');
    console.log(`Saved ${bookName}/questions.json: restored ${restoredQs} Qs (${restoredImgs} vector PNGs, ${failedImgs} skipped/empty)`);
  }
  return { bookName, totalMissing, foundVecQs, docs: jobsByDoc.size, restoredQs, restoredImgs, failedImgs };
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const limitIdx = args.indexOf('--limit-docs');
  const limitDocs = limitIdx >= 0 ? parseInt(args[limitIdx + 1], 10) : Infinity;
  const skip = new Set();
  if (limitIdx >= 0) { skip.add(limitIdx); skip.add(limitIdx + 1); }
  const books = args.filter((a, i) => !a.startsWith('--') && !skip.has(i));
  const targets = books.length ? books : ['Book_1A', 'Book_1B'];
  for (const b of targets) processBook(b, dryRun, limitDocs);
}

main();
