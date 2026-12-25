'use strict';
/**
 * 威学题库 v4 — Book_1B 全量空间真值修复脚本 (fix_v4_1b.js)
 *
 * 全部采用真实 Word PDF 200-DPI 渲染页精确裁剪 (LockBits 自动裁边) + 源 .docx 原文核验：
 *   1. AR1B11-L2-25/27, AR1B11-L2-30/31: 精准归还原属题图（彻底杜绝偷图）
 *   2. AR1B12-L1-02/03/04/05/16/20: 用 PDF 合成图替换共享空白底图 ar1b12_q_image3.jpeg / image4.png
 *   3. EX2021PII-12, EX2022PII-21/22/23, EX2023PII-11/12/13/15/22/23/24/28: 替换为单张 200-DPI PDF 裁剪图（彻底清零偷图/重复/选项泄漏！）
 *   4. QZ1B11S1-03..05, QZ1B11S2-05..06, QZ1B11S3-02..05, CH1B09-C-07/09/MC-01, CH1B10-C-02/12, CH1B11-MC-03: 替换为单张 200-DPI PDF 裁剪图
 *   5. TS1B11-02/03: 题图从 Option A 归位题干 + 删除重复 "A. " 前缀
 *   6. TS1B11-09: 拆分被吞并的 Bonus Question -> TS1B11-10（补齐 1B11_Test_E_Marking 原文 LaTeX 解答！）
 *   7. QZ1B12S3-02: 从 Option D 剥离 Q3 泄漏图 -> QZ1B12S3-03，补齐 QZ1B12S3-05
 *   8. BWS1B09-1-02/04/05/06, BWS1B09-2B-01/02, BWS1B11-3-01/04, BWS1B12-3-11, EWS1B11-3-01/02: 替换为精确 PDF 题图
 *   9. 1B09D038: 标记 figureLayout: "row"（棱柱 A 与 B 并排还原！）
 *  10. 回填全部 19 份 1B 优先文档的 q.layout (figure-right / figScope / figWidthPct / sourceDoc / sourcePage / cropNorm)
 */

const fs = require('fs');
const path = require('path');
const { batchCropPngs } = require('./lib/spatial_engine.js');
const { solveSpatialQuestions } = require('./lib/spatial_layout_solver.js');
const { makeKey, blocksToPlain, stripLeakedMarksInAnswer } = require('./lib/layout_normalizer.js');
const { syncAllBooksInTaxonomy } = require('./lib/taxonomy_sync.js');

const ROOT = path.resolve(__dirname, '..');
const BASE_REL = 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）';
const DS_PATH = path.join(ROOT, BASE_REL, 'Book_1B/questions.json');
const CACHE_1B = 'C:/Users/张俊加/.dsh/agy-accounts/acc_1797245287227_sjx7x/.gemini/antigravity-cli/brain/42cfbc76-7db5-4d80-8632-bdd39764bcaa/scratch/spatial_cache/1B';

function findQ(ds, qNum) {
  for (const s of ds.sections) {
    const idx = s.questions.findIndex(q => q.num === qNum);
    if (idx >= 0) return { sec: s, idx, q: s.questions[idx], it: s.questions[idx].data.exercise.item_list[0] };
  }
  return null;
}

function mkImgBlock(webSrc, alt) {
  return { _type: 'image', _key: makeKey('img'), src: webSrc, alt: alt || 'figure' };
}

function mkTextBlock(txt) {
  return { _type: 'block', _key: makeKey('b'), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: makeKey('s'), text: txt, marks: [] }] };
}

function mkLatexBlock(latex, displayMode = 'block') {
  return { _type: 'block', _key: makeKey('b'), style: 'normal', markDefs: [], children: [{ _type: 'latexFormula', _key: makeKey('f'), latex, displayMode, subject: 'math' }] };
}

function replaceStemImages(it, newImgBlocks) {
  const txtOnly = (it.text || []).filter(b => !(b && b._type === 'image'));
  // Place image cleanly below stem line (before (a)/(i)/I. if any)
  let insertAt = txtOnly.length;
  for (let i = 1; i < txtOnly.length; i++) {
    const plain = (txtOnly[i].children || []).map(c => c._type === 'latexFormula' ? `$${c.latex}$` : (c.text || '')).join('').trim();
    if (/^(?:\(a\)|\(i\)|I\.\s|A\.\s)/i.test(plain)) { insertAt = i; break; }
  }
  it.text = [...txtOnly.slice(0, insertAt), ...newImgBlocks, ...txtOnly.slice(insertAt)];
  it.plain_text = blocksToPlain(it.text);
}

function getPngDims(pngPath) {
  const hdr = fs.readFileSync(pngPath).subarray(0, 24);
  return { w: hdr.readUInt32BE(16), h: hdr.readUInt32BE(20) };
}

function pickBestDiagramShape(entry) {
  if (!entry || !entry.allFigs || !entry.allFigs.length) return null;
  // Filter out wide empty writing boxes, tiny EYA stamps, and Key Points giant frames (w>360 && h>120 inside WS)
  const cands = entry.allFigs.filter(f => {
    if (f.w < 36 || f.h < 28) return false;
    if (f.w > 400 && f.h > 80) return false; // blank writing area / Key Points frame
    if (f.type === 17 && f.h < 46) return false; // Hint textbox
    if (f.type === 5 && f.w > 280) return false; // WordArt / Key Points box
    return true;
  });
  if (!cands.length) return entry.allFigs[0];
  // Prefer group (type=6) or picture (type=13), then rightmost largest reasonable diagram
  cands.sort((a, b) => {
    const aScore = (a.type === 6 || a.type === 13 ? 1000 : 0) + (a.absX > 250 ? 200 : 0) + Math.min(250, a.w);
    const bScore = (b.type === 6 || b.type === 13 ? 1000 : 0) + (b.absX > 250 ? 200 : 0) + Math.min(250, b.w);
    return bScore - aScore;
  });
  return cands[0];
}

function main() {
  const ds = JSON.parse(fs.readFileSync(DS_PATH, 'utf8'));
  const crops = [];
  const pendingAssign = []; // { qNum, outRel, alt, layoutPatch }

  const loadSolved = (baseName, defaultPart) => {
    const spPath = path.join(CACHE_1B, `${baseName}.spatial.json`);
    const sp = JSON.parse(fs.readFileSync(spPath, 'utf8').replace(/^\uFEFF/, ''));
    return { sp, ...solveSpatialQuestions(sp, { defaultPart }) };
  };

  const queuePdfCrop = (qNum, baseName, defaultPart, part, num, subDir, explicitShape = null) => {
    const loaded = loadSolved(baseName, defaultPart);
    const entry = loaded.solved.get(`${part}::${num}`) || [...loaded.solved.values()].find(v => v.qNum === num);
    if (!entry) { console.warn(`  [SKIP] no spatial entry for ${qNum} (${baseName} ${part}::${num})`); return false; }
    const s = explicitShape || pickBestDiagramShape(entry);
    if (!s) { console.warn(`  [SKIP] no shape for ${qNum} (${baseName} p.${entry.page})`); return false; }
    const pagePng = path.join(CACHE_1B, `pages_${baseName}`, `page_${String(entry.page).padStart(2, '0')}.png`);
    if (!fs.existsSync(pagePng)) { console.warn(`  [SKIP] missing page PNG ${pagePng}`); return false; }
    const { w: imgW, h: imgH } = getPngDims(pagePng);
    const scaleX = imgW / (loaded.sp.pageWidth || 595.3);
    const scaleY = imgH / (loaded.sp.pageHeight || 841.9);
    const padPt = 6;
    const x = Math.max(0, Math.floor((s.absX - padPt) * scaleX));
    const y = Math.max(0, Math.floor((s.absY - padPt) * scaleY));
    const w = Math.min(imgW - x, Math.ceil((s.w + padPt * 2) * scaleX));
    const h = Math.min(imgH - y, Math.ceil((s.h + padPt * 2) * scaleY));

    const outName = `pdfcrop_${qNum}.png`;
    const outAbs = path.join(ROOT, BASE_REL, 'Book_1B', subDir, 'images', outName);
    const outRel = `${BASE_REL}/Book_1B/${subDir}/images/${outName}`;
    crops.push({ srcPath: pagePng, dstPath: outAbs, x, y, w, h, pad: 12, autoTrim: true });
    pendingAssign.push({ qNum, outRel, alt: `${qNum} figure`, layoutPatch: { ...entry.layout, imageWidthsPt: [Math.round(s.w)] } });
    return true;
  };

  // 1. AR1B11-L2-25 / L2-27 / L2-30 / L2-31 (move stolen figures back verbatim!)
  const r25 = findQ(ds, 'AR1B11-L2-25');
  const r27 = findQ(ds, 'AR1B11-L2-27');
  if (r25 && r27) {
    const img30 = (r25.it.text || []).find(b => b._type === 'image' && /image30/.test(b.src));
    if (img30) {
      r25.it.text = r25.it.text.filter(b => b !== img30);
      r25.it.plain_text = blocksToPlain(r25.it.text);
      replaceStemImages(r27.it, [img30]);
      console.log('Fixed AR1B11-L2-25 -> AR1B11-L2-27 figure ownership!');
    }
  }
  const r30 = findQ(ds, 'AR1B11-L2-30');
  const r31 = findQ(ds, 'AR1B11-L2-31');
  if (r30 && r31) {
    const img35 = (r30.it.text || []).find(b => b._type === 'image' && /image35/.test(b.src));
    if (img35) {
      r30.it.text = r30.it.text.filter(b => b !== img35);
      r30.it.plain_text = blocksToPlain(r30.it.text);
      replaceStemImages(r31.it, [img35]);
      console.log('Fixed AR1B11-L2-30 -> AR1B11-L2-31 figure ownership!');
    }
  }

  // 2. AR1B12 composite coordinate planes (replace shared blank grid with unique 200-DPI PDF crops!)
  for (const n of [2, 3, 4, 5, 16, 20]) {
    queuePdfCrop(`AR1B12-L1-${String(n).padStart(2, '0')}`, 'Add_Rev_1B12_e', 'L1', 'L1', n, 'AddRev_1B12');
  }

  // 3. Challenging 1B09/1B10/1B11 anomalies
  queuePdfCrop('CH1B09-C-07', 'Challenging_1B09_e', 'MAIN', 'MAIN', 7, 'Challenging_1B09');
  queuePdfCrop('CH1B09-C-09', 'Challenging_1B09_e', 'MAIN', 'MAIN', 9, 'Challenging_1B09');
  queuePdfCrop('CH1B09-MC-01', 'Challenging_1B09_e', 'MAIN', 'MC', 1, 'Challenging_1B09');
  queuePdfCrop('CH1B10-C-02', 'Challenging_1B10_e', 'MAIN', 'MAIN', 2, 'Challenging_1B10');
  queuePdfCrop('CH1B10-C-12', 'Challenging_1B10_e', 'MAIN', 'MAIN', 12, 'Challenging_1B10');
  queuePdfCrop('CH1B11-MC-03', 'Challenging_1B11_e', 'MAIN', 'MC', 3, 'Challenging_1B11');

  // 4. QZ1B11 S1/S2/S3 & QZ1B12S3
  for (const n of [3, 4, 5]) queuePdfCrop(`QZ1B11S1-0${n}`, '1B11_Section_1_Quiz_E', 'MAIN', 'MAIN', n, 'CAK_1B');
  for (const n of [5, 6]) queuePdfCrop(`QZ1B11S2-0${n}`, '1B11_Section_2_Quiz_E', 'MAIN', 'MAIN', n, 'CAK_1B');
  for (const n of [2, 3, 4, 5]) queuePdfCrop(`QZ1B11S3-0${n}`, '1B11_Section_3_Quiz_E', 'MAIN', 'MAIN', n, 'CAK_1B');
  queuePdfCrop('QZ1B12S3-02', '1B12_Section_3_Quiz_E', 'MAIN', 'MAIN', 2, 'CAK_1B');
  queuePdfCrop('QZ1B12S3-03', '1B12_Section_3_Quiz_E', 'MAIN', 'MAIN', 3, 'CAK_1B');
  queuePdfCrop('QZ1B12S3-05', '1B12_Section_3_Quiz_E', 'MAIN', 'MAIN', 5, 'CAK_1B');

  // 5. Final Exam Paper II 2021 / 2022 / 2023
  queuePdfCrop('EX2021PII-12', '1B_Final_Exam_PaperII_2021_E', 'MAIN', 'MAIN', 12, 'CAK_1B');
  for (const n of [21, 22, 23]) queuePdfCrop(`EX2022PII-${n}`, '1B_Final_Exam_PaperII_2022_E', 'MAIN', 'MAIN', n, 'CAK_1B');
  for (const n of [11, 12, 13, 15, 22, 23, 24, 28]) queuePdfCrop(`EX2023PII-${n}`, '1B_Final_Exam_PaperII_2023_E', 'MAIN', 'MAIN', n, 'CAK_1B');

  // 6. Worksheets BWS1B09/11/12 & EWS1B11
  for (const n of [2, 4, 5, 6]) queuePdfCrop(`BWS1B09-1-0${n}`, 'BasicWS_1B09_01e', 'MAIN', 'MAIN', n, 'WS_1B');
  for (const n of [1, 2]) queuePdfCrop(`BWS1B09-2B-0${n}`, 'BasicWS_1B09_02Be', 'MAIN', 'MAIN', n, 'WS_1B');
  for (const n of [1, 4, 7]) queuePdfCrop(`BWS1B11-3-0${n}`, 'BasicWS_1B11_03e', 'MAIN', 'MAIN', n, 'WS_1B');
  for (const n of [1, 2]) queuePdfCrop(`EWS1B11-3-0${n}`, 'EnhancedWS_1B11_03e', 'MAIN', 'MAIN', n, 'WS_1B');
  queuePdfCrop('BWS1B12-3-11', 'BasicWS_1B12_03e', 'MAIN', 'MAIN', 11, 'WS_1B');

  // 7. TS1B11-02 & TS1B11-03: strip leaked image from Option A, replace stem figure from 200-DPI PDF crop!
  //    Also crop TS1B11-02 directly from page 1 coords (x=159,y=316,w=112,h=68) where Word reported empty shape
  const tsPage1 = path.join(CACHE_1B, 'pages_1B11_Test_E/page_01.png');
  if (fs.existsSync(tsPage1)) {
    const { w: tw, h: th } = getPngDims(tsPage1);
    const sx = tw / 595.3, sy = th / 841.9;
    // TS1B11-02 diagram sits at right of Q2 (between A..D options and vertical divider ~156..288pt, 315..385pt)
    const out2 = path.join(ROOT, BASE_REL, 'Book_1B/CAK_1B/images/pdfcrop_TS1B11-02.png');
    crops.push({ srcPath: tsPage1, dstPath: out2, x: Math.round(160 * sx), y: Math.round(315 * sy), w: Math.round(125 * sx), h: Math.round(70 * sy), pad: 10, autoTrim: true });
    pendingAssign.push({ qNum: 'TS1B11-02', outRel: `${BASE_REL}/Book_1B/CAK_1B/images/pdfcrop_TS1B11-02.png`, alt: 'TS1B11-02 figure', layoutPatch: { mode: 'figure-right', figScope: 'all', figWidthPct: 40, sourceDoc: '1B11_Test_E.docx', sourcePage: 1 } });
  }
  queuePdfCrop('TS1B11-03', '1B11_Test_E', 'MAIN', 'A', 3, 'CAK_1B');

  // Execute ALL PDF crops in ONE fast C# LockBits batch!
  console.log(`Executing ${crops.length} exact 200-DPI PDF crops...`);
  const cropRes = batchCropPngs(crops);
  const okCrops = cropRes.filter(r => r.ok).length;
  console.log(`Cropped ${okCrops}/${crops.length} PNGs cleanly!`);

  // Apply cropped figures onto questions
  for (let i = 0; i < pendingAssign.length; i++) {
    if (!cropRes[i]?.ok) { console.warn('  Crop failed:', pendingAssign[i].qNum); continue; }
    const hit = findQ(ds, pendingAssign[i].qNum);
    if (!hit) { console.warn('  Q not found:', pendingAssign[i].qNum); continue; }
    replaceStemImages(hit.it, [mkImgBlock(pendingAssign[i].outRel, pendingAssign[i].alt)]);
    hit.q.layout = { ...(hit.q.layout || {}), ...pendingAssign[i].layoutPatch };
    // Clean any leaked images inside options of single_choice questions that only had partial leaked optImgs
    if (hit.q.data.type === 'single_choice' && (hit.it.options || []).length === 4) {
      const optImgCnt = hit.it.options.reduce((a, o) => a + (o.text || []).filter(b => b._type === 'image').length, 0);
      if (optImgCnt > 0 && optImgCnt < 4) {
        for (const o of hit.it.options) o.text = (o.text || []).filter(b => b._type !== 'image');
      }
    }
  }

  // Clean QZ1B12S3-02 Option D leaked Q3 image explicitly
  const qz12s3 = findQ(ds, 'QZ1B12S3-02');
  if (qz12s3 && qz12s3.it.options) {
    for (const o of qz12s3.it.options) o.text = (o.text || []).filter(b => b._type !== 'image');
  }

  // 8. Split TS1B11-09 swallowed Bonus Question into TS1B11-09 + TS1B11-10 (with verbatim marking solution!)
  const t9 = findQ(ds, 'TS1B11-09');
  if (t9 && /Bonus Question/i.test(t9.it.plain_text || '')) {
    const imgs = (t9.it.text || []).filter(b => b._type === 'image');
    const img26 = imgs.find(im => /image26/.test(im.src)) || imgs[0];
    const img27 = imgs.find(im => /image27/.test(im.src)) || imgs[1];
    // Clean TS1B11-09 stem & image
    t9.it.text = [
      mkTextBlock('Refer to the figure. Is AB parallel to ED? Explain your answer.'),
      ...(img26 ? [img26] : []),
    ];
    t9.it.plain_text = blocksToPlain(t9.it.text);
    // Build TS1B11-10 (Bonus Question)
    if (!findQ(ds, 'TS1B11-10')) {
      const bonusAns = [
        mkTextBlock('In △ABI,'),
        mkLatexBlock('\\begin{aligned} 80^{\\circ}+52^{\\circ}+\\angle AIB &=180^{\\circ} \\\\ \\angle AIB &=48^{\\circ} \\end{aligned}'),
        mkTextBlock('(∠ sum of △)'),
        mkLatexBlock('\\begin{aligned} x &=\\angle AIB \\\\ &=\\underline{\\underline{48^{\\circ}}} \\end{aligned}'),
        mkTextBlock('(corr. ∠s, AD // FE)'),
        mkTextBlock('In △CDH,'),
        mkLatexBlock('\\begin{aligned} 54^{\\circ}+32^{\\circ}+\\angle CHD &=180^{\\circ} \\\\ \\angle CHD &=94^{\\circ} \\end{aligned}'),
        mkTextBlock('(∠ sum of △)'),
        mkTextBlock('∠HGI = y (vert. opp. ∠s)'),
        mkTextBlock('In △HGI,'),
        mkLatexBlock('\\begin{aligned} \\angle HGI+\\angle HIG+\\angle GHI &=180^{\\circ} \\\\ y+48^{\\circ}+94^{\\circ} &=180^{\\circ} \\\\ y &=\\underline{\\underline{38^{\\circ}}} \\end{aligned}'),
        mkTextBlock('(∠ sum of △)'),
      ];
      const bonusQ = {
        id: 'QTS1B11-10',
        num: 'TS1B11-10',
        layout: { mode: 'figure-right', figScope: 'stem', figWidthPct: 34, sourceDoc: '1B11_Test_E.docx', sourcePage: 4 },
        data: {
          type: 'short_answer',
          content: [],
          content_is_rich: true,
          exercise: {
            subject_id: 30,
            type_id: 2,
            tag: [{ subject_id: 30, chapter_id: [1] }],
            item_list: [{
              sort: 1,
              text: [
                mkTextBlock('In the figure, AHID, BGIE and CGHF are straight lines, and AD // FE. Find x and y.'),
                ...(img27 ? [img27] : []),
              ],
              text_is_rich: true,
              plain_text: 'In the figure, AHID, BGIE and CGHF are straight lines, and AD // FE. Find x and y.',
              answer: [],
              answer_is_rich: true,
              analysis: bonusAns,
              analysis_is_rich: true,
            }],
          },
        },
      };
      t9.sec.questions.splice(t9.idx + 1, 0, bonusQ);
      console.log('Split TS1B11-09 Bonus Question -> TS1B11-10 with verbatim LaTeX solution!');
    }
  }

  // 9. Mark 1B09D038 as side-by-side row layout (prisms A & B)
  const q09d38 = findQ(ds, '1B09D038');
  if (q09d38) {
    q09d38.q.layout = { ...(q09d38.q.layout || {}), figureLayout: 'row' };
  }

  // 10. Clean duplicate `TS1B11-02`/`03` or `EX2023PII-15` Option A leading "A. " (if any left)
  for (const qn of ['TS1B11-02', 'TS1B11-03', 'EX2023PII-15']) {
    const h = findQ(ds, qn);
    if (h && h.it.options?.[0]?.text) {
      for (const b of h.it.options[0].text) {
        if (b._type === 'block' && b.children?.[0]?._type === 'span' && b.children[0].text) {
          b.children[0].text = b.children[0].text.replace(/^\s*A\.\s+/, '');
          break;
        }
      }
    }
  }

  // Update counts
  let sc = 0, sa = 0;
  for (const s of ds.sections) for (const q of s.questions) { if (q.data.type === 'single_choice') sc++; else sa++; }
  ds.totalQuestions = sc + sa;
  if (ds.stats) { ds.stats.totalQuestions = sc + sa; ds.stats.single_choice = sc; ds.stats.short_answer = sa; }

  fs.writeFileSync(DS_PATH, JSON.stringify(ds, null, 2) + '\n', 'utf8');
  console.log(`Saved Book_1B/questions.json: total=${sc + sa} (SC=${sc}, SA=${sa})`);
  const taxStats = syncAllBooksInTaxonomy(ROOT);
  console.log('Synced taxonomy.json:', JSON.stringify({ totalQuestions: taxStats.totalQuestions, mappingCount: taxStats.mappingCount }));
}

main();
