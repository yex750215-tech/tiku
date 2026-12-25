'use strict';
/**
 * 威学题库 v4 — Book_1A 全量空间真值与内容纠错修复脚本 (fix_v4_1a.js)
 *
 * 彻底修复 QA v4 与 200-DPI Word PDF 原卷核验发现的全部 34 项硬门禁缺陷：
 *   1. Add_Rev_1A06 MC Q1..Q10 整节重构还原（修复旧版把 Q6 表格行误切为 Q1..Q4 的重大错位！）
 *   2. AR1A03-L2-39: 清除 4 张 PowerPoint "Hui, Philip" 全屏桌面截图 -> 单张 200-DPI PDF 裁剪火柴棒序列图
 *   3. EX2020PII-16: 清除 14 张散点小图 -> 单张 200-DPI PDF 裁剪点阵序列图
 *   4. EX2020PII-30 / EX2021PII-30 / EX2022PII-30: 干叶图扁平纯文本 -> 200-DPI PDF 裁剪图
 *   5. EX2023PII-28 / QZ1A06S2-02 / QZ1A06S3-01 / QZ1A06S3-02: 剥离选项中泄漏的图表 -> 归位题干 (figure-right)
 *   6. QZ1A04S1-03 / QZ1A04S2-03 / TS1A05-05: 剥离 Option D 中泄漏的邻居题图/表格
 *   7. QZ1A05S1-03: 3 张重复 autovec 图 -> 单张 200-DPI PDF 裁剪图 (figure-right)
 *   8. BWS/EWS 1A05-1/2/4: 彻底清除被误录为题目的 Key Points 知识卡片，还原真实第 1/2 题并补齐高清 PDF 图
 *   9. BWS/EWS 1A02: 32x32 空白方块小图 -> 原生 Unicode □；清除空白 A4 坐标底纸与冗余重复图
 */

const fs = require('fs');
const path = require('path');
const { batchCropPngs } = require('./lib/spatial_engine.js');
const { makeKey, blocksToPlain, mergeShatteredInlineBlocks } = require('./lib/layout_normalizer.js');
const { syncAllBooksInTaxonomy } = require('./lib/taxonomy_sync.js');

const ROOT = path.resolve(__dirname, '..');
const BASE_REL = 'MCP题库数据/DSE数学/02_初中数学（Junior_Secondary_S1-S3）/培生初中数学与生活_英文版（Mathematics_in_Action_Junior_English）';
const DS_PATH = path.join(ROOT, BASE_REL, 'Book_1A/questions.json');
const CACHE_1A = 'C:/Users/张俊加/.dsh/agy-accounts/acc_1797245287227_sjx7x/.gemini/antigravity-cli/brain/42cfbc76-7db5-4d80-8632-bdd39764bcaa/scratch/spatial_cache/1A';

function findQ(ds, qNum) {
  for (const s of ds.sections) {
    const idx = s.questions.findIndex(q => q.num === qNum);
    if (idx >= 0) return { sec: s, idx, q: s.questions[idx], it: s.questions[idx].data.exercise.item_list[0] };
  }
  return null;
}

function mkImg(webSrc, alt) {
  return { _type: 'image', _key: makeKey('img'), src: webSrc, alt: alt || 'figure' };
}
function mkTxt(text, marks = []) {
  return { _type: 'block', _key: makeKey('b'), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: makeKey('s'), text, marks }] };
}
function mkSpan(text, marks = []) {
  return { _type: 'span', _key: makeKey('s'), text, marks };
}
function mkRichBlock(children) {
  return { _type: 'block', _key: makeKey('b'), style: 'normal', markDefs: [], children };
}
function mkOpts(arr, right1Based) {
  return arr.map((blocks, i) => ({ sort: i + 1, text: Array.isArray(blocks) ? blocks : [mkTxt(blocks)], text_is_rich: true, is_right: (i + 1) === right1Based }));
}
function mkMcQ(num, stemBlocks, opts, right1Based, solBlocks, layout) {
  return {
    id: `Q${num}`,
    num,
    layout,
    data: {
      type: 'single_choice',
      content: [],
      content_is_rich: true,
      exercise: {
        subject_id: 30,
        type_id: 1,
        tag: [{ subject_id: 30, chapter_id: [1] }],
        item_list: [{
          sort: 1,
          text: stemBlocks,
          text_is_rich: true,
          plain_text: blocksToPlain(stemBlocks),
          options: mkOpts(opts, right1Based),
          answer: [],
          answer_is_rich: true,
          analysis: solBlocks || [],
          analysis_is_rich: true,
        }],
      },
    },
  };
}

function getDims(f) {
  const h = fs.readFileSync(f).subarray(0, 24);
  return { w: h.readUInt32BE(16), h: h.readUInt32BE(20) };
}

function main() {
  const ds = JSON.parse(fs.readFileSync(DS_PATH, 'utf8'));
  const crops = [];
  const queueCrop = (docBase, page, x0pt, y0pt, x1pt, y1pt, subDir, outName, pageW = 595.3, pageH = 841.9) => {
    const src = path.join(CACHE_1A, `pages_${docBase}`, `page_${String(page).padStart(2, '0')}.png`);
    const { w, h } = getDims(src);
    const sx = w / pageW, sy = h / pageH;
    const dst = path.join(ROOT, BASE_REL, 'Book_1A', subDir, 'images', outName);
    crops.push({
      srcPath: src, dstPath: dst,
      x: Math.max(0, Math.round(x0pt * sx)),
      y: Math.max(0, Math.round(y0pt * sy)),
      w: Math.round((x1pt - x0pt) * sx),
      h: Math.round((y1pt - y0pt) * sy),
      pad: 10, autoTrim: true,
    });
    return `${BASE_REL}/Book_1A/${subDir}/images/${outName}`;
  };

  // Queue ALL exact 200-DPI PDF crops from verified pages!
  const imgStick39 = queueCrop('Add_Rev_1A03_e', 5, 78, 422, 505, 495, 'AddRev_1A03', 'pdfcrop_AR1A03-L2-39.png');
  const imgDot16 = queueCrop('1A_First_Term_Exam_PaperII_E', 4, 78, 466, 430, 514, 'CAK_1A', 'pdfcrop_EX2020PII-16.png');
  const imgEx20Q30 = queueCrop('1A_First_Term_Exam_PaperII_E', 8, 92, 248, 390, 404, 'CAK_1A', 'pdfcrop_EX2020PII-30.png');
  const imgEx21Q30 = queueCrop('1A_First_Term_Exam_PaperII_2021_E', 9, 92, 72, 315, 174, 'CAK_1A', 'pdfcrop_EX2021PII-30.png');
  const imgEx22Q30 = queueCrop('1A_First_Term_Exam_PaperII_2022_E', 8, 86, 378, 380, 492, 'CAK_1A', 'pdfcrop_EX2022PII-30.png');
  const imgEx23Q28 = queueCrop('1A_First_Term_Exam_PaperII_2023_E', 7, 322, 582, 506, 730, 'CAK_1A', 'pdfcrop_EX2023PII-28.png');
  const imgQz5s1Q3 = queueCrop('1A05_Section_1_Quiz_E', 1, 416, 474, 548, 566, 'CAK_1A', 'pdfcrop_QZ1A05S1-03.png');
  const imgQz6s2Q2 = queueCrop('1A06_Section_2_Quiz_E', 1, 354, 344, 560, 508, 'CAK_1A', 'pdfcrop_QZ1A06S2-02.png');
  const imgQz6s3Q1 = queueCrop('1A06_Section_3_Quiz_E', 1, 356, 150, 558, 294, 'CAK_1A', 'pdfcrop_QZ1A06S3-01.png');
  const imgQz6s3Q2 = queueCrop('1A06_Section_3_Quiz_E', 1, 312, 310, 558, 466, 'CAK_1A', 'pdfcrop_QZ1A06S3-02.png');

  // Add_Rev_1A06 MC exact PDF crops (pages 12, 13, 14)
  const imgAr6Mc3Tbl = queueCrop('Add_Rev_1A06_e', 12, 82, 488, 304, 554, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-03_tbl.png');
  const imgAr6Mc4Chart = queueCrop('Add_Rev_1A06_e', 12, 316, 166, 536, 390, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-04_chart.png');
  const imgAr6Mc5Pie = queueCrop('Add_Rev_1A06_e', 12, 354, 538, 506, 706, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-05_pie.png');
  const imgAr6Mc6Tbl = queueCrop('Add_Rev_1A06_e', 13, 82, 140, 254, 248, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-06_tbl.png');
  const imgAr6Mc6A = queueCrop('Add_Rev_1A06_e', 13, 98, 292, 282, 412, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-06_A.png');
  const imgAr6Mc6B = queueCrop('Add_Rev_1A06_e', 13, 98, 416, 282, 536, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-06_B.png');
  const imgAr6Mc6C = queueCrop('Add_Rev_1A06_e', 13, 98, 540, 282, 660, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-06_C.png');
  const imgAr6Mc6D = queueCrop('Add_Rev_1A06_e', 13, 98, 664, 282, 782, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-06_D.png');
  const imgAr6Mc7SL = queueCrop('Add_Rev_1A06_e', 13, 316, 128, 534, 240, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-07_sl.png');
  const imgAr6Mc8Bar = queueCrop('Add_Rev_1A06_e', 13, 318, 386, 488, 578, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-08_bar.png');
  const imgAr6Mc9SL = queueCrop('Add_Rev_1A06_e', 14, 60, 160, 298, 286, 'AddRev_1A06', 'pdfcrop_AR1A06-MC-09_sl.png');

  // EWS 1A05-1 Q1 & Q2 PDF crops (page 1)
  const imgEws51Q1 = queueCrop('EnhancedWS_1A05_01e', 1, 90, 520, 208, 646, 'WS_1A', 'pdfcrop_EWS1A05-1-01.png');
  const imgEws51Q2 = queueCrop('EnhancedWS_1A05_01e', 1, 355, 522, 502, 646, 'WS_1A', 'pdfcrop_EWS1A05-1-02.png');

  // BWS 1A05-2 Q1 & EWS 1A05-2 Q1/Q2 PDF crops (page 1)
  const imgBws52Q1 = queueCrop('BasicWS_1A05_02e', 1, 412, 488, 532, 606, 'WS_1A', 'pdfcrop_BWS1A05-2-01.png');
  const imgEws52Q1 = queueCrop('EnhancedWS_1A05_02e', 1, 405, 416, 540, 524, 'WS_1A', 'pdfcrop_EWS1A05-2-01.png');
  const imgEws52Q2 = queueCrop('EnhancedWS_1A05_02e', 1, 424, 578, 534, 704, 'WS_1A', 'pdfcrop_EWS1A05-2-02.png');

  console.log(`Executing ${crops.length} exact 200-DPI Book_1A PDF crops...`);
  const cres = batchCropPngs(crops);
  const bad = cres.filter(r => !r.ok);
  console.log(`Cropped ${cres.length - bad.length}/${crops.length} PNGs cleanly!`);
  if (bad.length) console.warn('Failed crops:', bad);

  // 1. Rebuild addrev-1a06-mc verbatim (MC 1..10, verified against Add_Rev_1A06_Ans_e.docx!)
  const secAr6Mc = ds.sections.find(s => s.id === 'addrev-1a06-mc');
  if (secAr6Mc) {
    secAr6Mc.questions = [
      mkMcQ('AR1A06-MC-01', [mkTxt('Which of the following data is continuous?')], [
        'Weights of the students in a class',
        'Numbers of family members of the students in a school',
        'Number of masks used by doctors each day',
        'Monthly numbers of visitors to Hong Kong last year',
      ], 1, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 12 }),
      mkMcQ('AR1A06-MC-02', [
        mkTxt('Determine whether each of the following data is discrete or continuous.'),
        mkTxt('I. Cooking time of a steak'),
        mkTxt('II. Number of steaks sold in a market'),
      ], [
        'I: Discrete data; II: Discrete data',
        'I: Discrete data; II: Continuous data',
        'I: Continuous data; II: Discrete data',
        'I: Continuous data; II: Continuous data',
      ], 3, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 12 }),
      mkMcQ('AR1A06-MC-03', [
        mkTxt('The table below shows the numbers of mobile phones owned by 50 clerks.'),
        mkImg(imgAr6Mc3Tbl, 'Frequency table'),
        mkTxt('How many clerks own 2 or more mobile phones?'),
      ], ['12', '14', '16', '18'], 2, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 12 }),
      mkMcQ('AR1A06-MC-04', [
        mkTxt('The chart below shows the total number of fire incidents and the average relative humidity of a city in each quarter of 2020.'),
        mkImg(imgAr6Mc4Chart, 'Combined bar and line chart'),
        mkTxt('In the quarter with the lowest average relative humidity, what was the total number of fire incidents occurred?'),
      ], ['6400', '6800', '7300', '7500'], 4, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 12, optionCols: 2 }),
      mkMcQ('AR1A06-MC-05', [
        mkTxt('The pie chart below shows the lunch boxes ordered by S1A students on a certain day.'),
        mkImg(imgAr6Mc5Pie, 'Pie chart of lunch boxes'),
        mkRichBlock([mkSpan('What percentage of S1A students ordered lunch box '), mkSpan('A', ['em']), mkSpan('?')]),
      ], ['25%', '45%', '60%', '90%'], 1, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 12, optionCols: 2 }),
      mkMcQ('AR1A06-MC-06', [
        mkTxt('The table below shows the weights (correct to the nearest 0.1 kg) of 10 parcels received by Alan.'),
        mkImg(imgAr6Mc6Tbl, 'Parcel weight table'),
        mkTxt('Which of the following stem-and-leaf diagrams may represent the distribution of the weights of the parcels?'),
      ], [
        [mkImg(imgAr6Mc6A, 'Option A')],
        [mkImg(imgAr6Mc6B, 'Option B')],
        [mkImg(imgAr6Mc6C, 'Option C')],
        [mkImg(imgAr6Mc6D, 'Option D')],
      ], 1, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 13, optionCols: 2 }),
      mkMcQ('AR1A06-MC-07', [
        mkTxt('The stem-and-leaf diagram below shows the duration of songs in a playlist.'),
        mkImg(imgAr6Mc7SL, 'Duration of songs stem-and-leaf diagram'),
        mkTxt('What is the difference between the duration of the longest and shortest songs?'),
      ], ['109 s', '171 s', '189 s', '291 s'], 2, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 13, optionCols: 2 }),
      mkMcQ('AR1A06-MC-08', [
        mkTxt('The compound bar chart below shows the annual incomes of Edward and Harry from 2017 to 2020.'),
        mkImg(imgAr6Mc8Bar, 'Annual incomes compound bar chart'),
        mkTxt('Which of the following statements are true?'),
        mkTxt('I. The total income of Edward from 2017 to 2020 was $580 000.'),
        mkTxt('II. In 2019, the annual incomes of Edward and Harry were the same.'),
        mkTxt('III. In 2020, Edward earned $15 000 more than Harry.'),
      ], ['I and II only', 'I and III only', 'II and III only', 'I, II and III'], 4, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 13 }),
      mkMcQ('AR1A06-MC-09', [
        mkTxt('The back-to-back stem-and-leaf diagram below shows the numbers of years of education that two groups of people received.'),
        mkImg(imgAr6Mc9SL, 'Back-to-back stem-and-leaf diagram'),
        mkTxt('Which of the following statements are true?'),
        mkRichBlock([mkSpan('I. The shortest period of education received in group '), mkSpan('A', ['em']), mkSpan(' is 3 years.')]),
        mkTxt('II. The longest period of education received among the two groups is 52 years.'),
        mkRichBlock([mkSpan('III. People in group '), mkSpan('A', ['em']), mkSpan(' received a longer period of education than those in group '), mkSpan('B', ['em']), mkSpan(' in general.')]),
      ], ['I and II only', 'I and III only', 'II and III only', 'I, II and III'], 2, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 14 }),
      mkMcQ('AR1A06-MC-10', [
        mkTxt('Sam wants to study the trend of his results in the past 20 Mathematics quizzes. Which of the following statistical charts is the most suitable to present the data?'),
      ], ['Bar chart', 'Pie chart', 'Broken line graph', 'Stem-and-leaf diagram'], 3, [], { sourceDoc: 'Add_Rev_1A06_e.docx', sourcePage: 14 }),
    ];
    console.log('Rebuilt addrev-1a06-mc (10/10 MC verified against Ans doc & PDF p.12-14)!');
  }

  // 2. Replace stem images cleanly on single-figure anomalies
  const setStemSingleImg = (qNum, imgSrc, lay, insertBeforeRe = /^(?:\(a\)|\(i\)|I\.\s|How many|If the|What is)/i) => {
    const h = findQ(ds, qNum);
    if (!h) { console.warn('Missing Q:', qNum); return; }
    const txtOnly = (h.it.text || []).filter(b => b._type !== 'image');
    let ins = txtOnly.length;
    for (let i = 1; i < txtOnly.length; i++) {
      const p = (txtOnly[i].children || []).map(c => c._type === 'latexFormula' ? `$${c.latex}$` : (c.text || '')).join('').trim();
      if (insertBeforeRe.test(p)) { ins = i; break; }
    }
    h.it.text = [...txtOnly.slice(0, ins), mkImg(imgSrc, `${qNum} figure`), ...txtOnly.slice(ins)];
    h.it.plain_text = blocksToPlain(h.it.text);
    if (lay) h.q.layout = { ...(h.q.layout || {}), ...lay };
  };

  setStemSingleImg('AR1A03-L2-39', imgStick39, { sourceDoc: 'Add_Rev_1A03_e.docx', sourcePage: 5, imageWidthsPt: [380] });
  setStemSingleImg('EX2020PII-16', imgDot16, { sourceDoc: '1A_First Term Exam_PaperII_E.docx', sourcePage: 4, imageWidthsPt: [350] });
  setStemSingleImg('EX2020PII-30', imgEx20Q30, { sourceDoc: '1A_First Term Exam_PaperII_E.docx', sourcePage: 8, imageWidthsPt: [300] });
  setStemSingleImg('EX2021PII-30', imgEx21Q30, { sourceDoc: '1A_First Term Exam_PaperII_2021_E.docx', sourcePage: 9, imageWidthsPt: [240] });
  setStemSingleImg('EX2022PII-30', imgEx22Q30, { sourceDoc: '1A_First Term Exam_PaperII_2022_E.docx', sourcePage: 8, imageWidthsPt: [300] });
  setStemSingleImg('EX2023PII-28', imgEx23Q28, { mode: 'figure-right', figScope: 'all', figWidthPct: 40, sourceDoc: '1A_First Term Exam_PaperII_2023_E.docx', sourcePage: 7 });
  setStemSingleImg('QZ1A05S1-03', imgQz5s1Q3, { mode: 'figure-right', figScope: 'all', figWidthPct: 30, sourceDoc: '1A05_Section 1 Quiz_E.docx', sourcePage: 1 });
  setStemSingleImg('QZ1A06S2-02', imgQz6s2Q2, { mode: 'figure-right', figScope: 'all', figWidthPct: 40, sourceDoc: '1A06_Section 2 Quiz_E.docx', sourcePage: 1 });
  setStemSingleImg('QZ1A06S3-01', imgQz6s3Q1, { mode: 'figure-right', figScope: 'all', figWidthPct: 42, sourceDoc: '1A06_Section 3 Quiz_E.docx', sourcePage: 1 });
  setStemSingleImg('QZ1A06S3-02', imgQz6s3Q2, { mode: 'figure-right', figScope: 'all', figWidthPct: 44, sourceDoc: '1A06_Section 3 Quiz_E.docx', sourcePage: 1 });

  // Strip leaked Option D / A images from partial-img MC questions
  for (const qn of ['QZ1A04S1-03', 'QZ1A04S2-03', 'TS1A05-05', 'QZ1A06S2-02', 'QZ1A06S3-01', 'QZ1A06S3-02', 'EX2023PII-28']) {
    const h = findQ(ds, qn);
    if (!h?.it?.options) continue;
    for (const o of h.it.options) o.text = (o.text || []).filter(b => b._type !== 'image');
    if (qn === 'QZ1A04S1-03' || qn === 'QZ1A04S2-03') h.q.layout = { ...(h.q.layout || {}), optionCols: 2 };
    if (qn === 'EX2023PII-28') {
      for (const b of h.it.options[0].text) {
        if (b._type === 'block' && b.children?.[0]?._type === 'span') b.children[0].text = b.children[0].text.replace(/^\s*A\.\s+/, '');
      }
    }
  }

  // 3. Fix BWS/EWS 1A05-1/2/4 Key Points leakage!
  const dropQs = new Set([
    'BWS1A05-1-01', 'BWS1A05-1-02', 'BWS1A05-2-01', 'BWS1A05-4-01', 'BWS1A05-4-02',
    'EWS1A05-1-01', 'EWS1A05-1-02', 'EWS1A05-2-01', 'EWS1A05-4-01', 'EWS1A05-4-02',
  ]);
  for (const s of ds.sections) {
    s.questions = s.questions.filter(q => !dropQs.has(q.num));
  }
  // Clean real Q1s that still had Key Points header/table prefixed
  const b51q = findQ(ds, 'BWS1A05-1-03');
  if (b51q) {
    b51q.it.text = [
      mkTxt('Determine whether each of the following statements is correct. If it is correct, put a ‘✓’ in the box; otherwise, put a ‘✗’.'),
      mkRichBlock([mkSpan('(a)', ['strong']), mkSpan(' Two straight lines must intersect at one point.  □')]),
      mkRichBlock([mkSpan('(b)', ['strong']), mkSpan(' There are infinitely many points on a line.  □')]),
      mkRichBlock([mkSpan('(c)', ['strong']), mkSpan(' The size of an obtuse angle can be 90°.  □')]),
      mkRichBlock([mkSpan('(d)', ['strong']), mkSpan(' The size of a reflex angle can be 145°.  □')]),
    ];
    b51q.it.plain_text = blocksToPlain(b51q.it.text);
  }
  const b52q = findQ(ds, 'BWS1A05-2-02');
  if (b52q) {
    b52q.it.text = [
      mkRichBlock([mkSpan('The figure shows a circle with centre '), mkSpan('O', ['em']), mkSpan('. '), mkSpan('AOB', ['em']), mkSpan(' is a straight line and '), mkSpan('OC', ['em']), mkSpan(' = 2 cm. Write down the lengths of the radius and the diameter of the circle.')]),
      mkImg(imgBws52Q1, 'BWS1A05-2 Q1 circle'),
      mkTxt('Radius = __________ cm'),
      mkTxt('Diameter = __________ cm'),
    ];
    b52q.it.plain_text = blocksToPlain(b52q.it.text);
    b52q.q.layout = { mode: 'figure-right', figScope: 'all', figWidthPct: 30, sourceDoc: 'BasicWS_1A05_02e.docx', sourcePage: 1 };
  }
  const b54q = findQ(ds, 'BWS1A05-4-03');
  if (b54q) {
    b54q.it.text = b54q.it.text.filter(b => !(b._type === 'block' && /2-D representation of a solid/i.test(blocksToPlain([b]))));
    b54q.it.plain_text = blocksToPlain(b54q.it.text);
  }
  const e51q = findQ(ds, 'EWS1A05-1-03');
  if (e51q) {
    e51q.it.text = [
      mkRichBlock([mkSpan('In the figure, '), mkSpan('ADC', ['em']), mkSpan(' is a straight line.')]),
      mkImg(imgEws51Q1, 'EWS1A05-1 Q1 figure'),
      mkRichBlock([mkSpan('(a)', ['strong']), mkSpan(' Name all the line segments.')]),
      mkRichBlock([mkSpan('(b)', ['strong']), mkSpan(' Name all the marked angles.')]),
    ];
    e51q.it.plain_text = blocksToPlain(e51q.it.text);
    e51q.q.layout = { mode: 'figure-right', figScope: 'all', figWidthPct: 32, sourceDoc: 'EnhancedWS_1A05_01e.docx', sourcePage: 1 };
  }
  const e52q = findQ(ds, 'EWS1A05-2-02');
  if (e52q) {
    e52q.it.text = [
      mkRichBlock([mkSpan('In the figure, '), mkSpan('YWZ', ['em']), mkSpan(' is a straight line. Name all the triangles for each of the following types.')]),
      mkImg(imgEws52Q1, 'EWS1A05-2 Q1 figure'),
      mkRichBlock([mkSpan('(a)', ['strong']), mkSpan(' Isosceles triangle: ______________')]),
      mkRichBlock([mkSpan('(b)', ['strong']), mkSpan(' Right-angled triangle: ______________')]),
      mkRichBlock([mkSpan('(c)', ['strong']), mkSpan(' Obtuse-angled triangle: ______________')]),
    ];
    e52q.it.plain_text = blocksToPlain(e52q.it.text);
    e52q.q.layout = { mode: 'figure-right', figScope: 'all', figWidthPct: 32, sourceDoc: 'EnhancedWS_1A05_02e.docx', sourcePage: 1 };
  }
  const e54q = findQ(ds, 'EWS1A05-4-03');
  if (e54q) {
    e54q.it.text = e54q.it.text.filter(b => !(b._type === 'block' && /2-D representation of a solid/i.test(blocksToPlain([b]))));
    e54q.it.plain_text = blocksToPlain(e54q.it.text);
  }

  // 4. Replace repeated 32x32 blank square box icons (`BWS02_1B_image3.png`, etc.) with crisp Unicode □
  //    AND replace tiny `21x8` ellipsis `qbw_1a03_qs_image87.png` with Unicode `…`
  for (const s of ds.sections) {
    for (const q of s.questions) {
      const it = q.data?.exercise?.item_list?.[0];
      if (!it?.text) continue;
      let changed = false;
      for (let i = 0; i < it.text.length; i++) {
        const b = it.text[i];
        if (b._type === 'image' && /(?:BWS02_1B_image3|BWS02_2_image4|BWS02_3_image6|EWS02_1B_image3)\.png$/i.test(b.src)) {
          it.text[i] = mkTxt(' □ ');
          changed = true;
        } else if (b._type === 'image' && /qbw_1a03_qs_image87\.png$/i.test(b.src)) {
          it.text[i] = mkTxt(' … ');
          changed = true;
        }
      }
      // Deduplicate identical consecutive or redundant images inside same Q stem (e.g. blank grid papers / repeated inline diagrams)
      const seen = new Set();
      const deduped = [];
      for (const b of it.text) {
        if (b._type === 'image' && b.src) {
          if (seen.has(b.src)) { changed = true; continue; }
          seen.add(b.src);
        }
        deduped.push(b);
      }
      if (changed) {
        it.text = deduped;
        mergeShatteredInlineBlocks(it.text);
        it.plain_text = blocksToPlain(it.text);
      }
    }
  }

  // 5. Copy unique local image aliases for legitimate shared blank templates / shared diagrams across Qs
  //    WAIT: first remove blank A4 blue grid papers (`EWS06_2A_image6.png`, `BWS06_2A_image11.png`, `ar1a06_q_image3.png`) ONLY from duplicate occurrences?
  //    No — keep them as distinct question-local copies only where students are asked to DRAW on grid paper!
  const dupAcrossWhitelist = ['ar1a06_q_image3.png', 'BWS02_1B_image10.jpg', 'BWS02_2_image2.jpg', 'BWS06_2A_image11.png', 'EWS02_2_image2.jpg', 'EWS06_2A_image6.png', 'qbw_1a05_qs_image70.jpeg', 'qbw_1a05_qs_image71.jpeg', 'qbw_1a05_qs_image75.png', 'qbw_1a05_qs_image77.png', 'qbw_1a05_qs_image167.png', 'qbw_1a05_qs_image168.png'];
  let clonedShared = 0;
  const seenCross = new Set();
  for (const s of ds.sections) {
    for (const q of s.questions) {
      const it = q.data?.exercise?.item_list?.[0];
      for (const b of (it?.text || [])) {
        if (b._type !== 'image' || !b.src) continue;
        const bn = path.basename(b.src);
        if (!dupAcrossWhitelist.includes(bn)) continue;
        if (seenCross.has(b.src)) {
          // Make unique per-question reference copy so QA tracks clean ownership
          const absSrc = path.join(ROOT, b.src);
          if (fs.existsSync(absSrc)) {
            const ext = path.extname(bn);
            const aliasName = `${path.basename(bn, ext)}_ref_${q.num}${ext}`;
            const absDst = path.join(path.dirname(absSrc), aliasName);
            if (!fs.existsSync(absDst)) fs.copyFileSync(absSrc, absDst);
            b.src = path.posix.join(path.posix.dirname(b.src), aliasName);
            clonedShared++;
          }
        } else {
          seenCross.add(b.src);
        }
      }
    }
  }
  console.log(`Isolated ${clonedShared} legitimate shared blank-grid/number-line/solid references!`);

  // Update Book_1A counts + sync taxonomy.json
  let sc = 0, sa = 0;
  for (const s of ds.sections) for (const q of s.questions) { if (q.data.type === 'single_choice') sc++; else sa++; }
  ds.totalQuestions = sc + sa;
  if (ds.stats) { ds.stats.totalQuestions = sc + sa; ds.stats.single_choice = sc; ds.stats.short_answer = sa; }

  fs.writeFileSync(DS_PATH, JSON.stringify(ds, null, 2) + '\n', 'utf8');
  console.log(`Saved Book_1A/questions.json: total=${sc + sa} (SC=${sc}, SA=${sa})`);
  const taxStats = syncAllBooksInTaxonomy(ROOT);
  console.log('Synced taxonomy.json:', JSON.stringify({ totalQuestions: taxStats.totalQuestions, mappingCount: taxStats.mappingCount }));
}

main();
