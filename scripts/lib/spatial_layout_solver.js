'use strict';
/**
 * 威学题库 v4 — 通用空间布局求解器 (spatial_layout_solver.js)
 *
 * 读取 Word COM 导出的 *.spatial.json，精确重建：
 *   1. 每道题的真实页面边界盒 qBox（按页面分区 + 分栏独立计算 y0..y1！）
 *      完美适配：单栏、左右双栏 (如 Add_Rev Q26-29、MC 2x2 试卷框)、三栏 (如 Add_Rev Q2-10)！
 *   2. 自动剔除 Word 分栏控制符 (\u000e) 并追踪真实列坐标
 *   3. 每张浮动图 (Shape) 与内嵌图 (InlineShape) 按几何中心 (cx, cy) 精准归属（绝不偷图！）
 *   4. 输出原卷保真 layout 元数据：mode/figScope/figWidthPct/figureLayout/optionCols/imageWidthsPt/sourceDoc/sourcePage/cropNorm
 */

const { isContentShape, computeQuestionLayout } = require('./spatial_engine.js');

function clusterValues(vals, gap = 60) {
  const sorted = vals.slice().sort((a, b) => a - b);
  const clusters = [];
  for (const v of sorted) {
    const last = clusters[clusters.length - 1];
    if (!last || v - last[last.length - 1] > gap) clusters.push([v]);
    else last.push(v);
  }
  return clusters.map(c => c.reduce((a, b) => a + b, 0) / c.length);
}

function solveSpatialQuestions(spatial, opts = {}) {
  const pw = spatial.pageWidth || 595.3;
  const ph = spatial.pageHeight || 841.9;
  const mL = spatial.marginLeft || 56.7;
  const mR = spatial.marginRight || 56.7;
  const contentW = pw - mL - mR;
  const defaultPart = opts.defaultPart || 'MAIN';

  const rawParas = (spatial.paragraphs || []);
  const cShapes = (spatial.shapes || []).filter(s => {
    if (!isContentShape(s, spatial)) return false;
    // Skip tiny margin/inline EYA icon badges, decorative callouts, and lone empty autoshape rectangles
    if (s.type === 17 && s.w <= 40 && s.h <= 48) return false;
    if (s.type === 1 && s.w <= 30 && s.h <= 30 && !s.txt) return false;
    // Skip MathType/equation floating objects & tiny answer checkboxes (e.g. square box on right margin)
    if (s.w <= 24 && s.h <= 24) return false;
    return !(s.w <= 34 && s.h <= 46 && s.absX <= mL + 6);
  });
  // Exclude OLE equations (InlineShape.Type === 1 / 5) and tiny inline icons/bullets (<= 30x22pt)
  const cInlines = (spatial.inlineShapes || []).filter(s => s.type !== 1 && s.type !== 5 && s.w >= 28 && s.h >= 22);

  // Track exact part switch + column X (note Word emits \u000e right before a column-break paragraph)
  let curPart = defaultPart;
  const markers = [];
  const isPartSwitch = (txt) => {
    if (/^Level\s+1\b/i.test(txt) && txt.length < 32) return 'L1';
    if (/^Level\s+2\b/i.test(txt) && txt.length < 32) return 'L2';
    if (/^Multiple\s+Choice\s+Questions$/i.test(txt)) return 'MC';
    if (/^Section\s+A\b/i.test(txt) && txt.length < 40) return 'A';
    if (/^Section\s+B\b/i.test(txt) && txt.length < 40) return 'B';
    if (/^Part\s+A\b/i.test(txt) && txt.length < 40) return 'A';
    if (/^Part\s+B\b/i.test(txt) && txt.length < 40) return 'B';
    return null;
  };

  // Preserve original document paragraph order when tracking \u000e column breaks!
  let colBreakOffset = 0;
  let lastPg = -1;
  let lastColY = -1;
  const normParas = rawParas.map(p => {
    const rawT = String(p.t || '');
    const hadColBreak = rawT.includes('\u000e');
    const t = rawT.replace(/[\u000e\u000b\u000c\u0007\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (p.pg !== lastPg) { lastPg = p.pg; colBreakOffset = 0; lastColY = p.y; }
    else if (hadColBreak && p.y < lastColY - 20) { colBreakOffset++; }
    lastColY = p.y;
    return { ...p, t, hadColBreak, _colHint: colBreakOffset };
  });

  // Detect per-page column anchors using x coordinates of markers
  const byPgColXs = new Map();
  for (const p of normParas) {
    if (/^(?:Answers?|Suggested\s+Answers?|Marking\s+Scheme)$/i.test(p.t)) break;
    const ls = String(p.ls || '').trim();
    const combined = ls && /^\d{1,2}\.$/.test(ls) ? `${ls} ${p.t}` : p.t;
    const clean = combined.replace(/^(?:~\s*Example\s+\d+\.\d+\s*|EYA\s*|NF\s*)+/i, '').trim();
    const m = clean.match(/^(\d{1,2})\.(?!\d)\s*(.*)$/);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (n < 1 || n > 60) continue;
    if (!byPgColXs.has(p.pg)) byPgColXs.set(p.pg, []);
    byPgColXs.get(p.pg).push(p.x || mL);
  }
  const pgColCenters = new Map();
  for (const [pg, xs] of byPgColXs.entries()) {
    pgColCenters.set(pg, clusterValues(xs, 90));
  }

  // Extract question markers in document order
  for (let pi = 0; pi < normParas.length; pi++) {
    const p = normParas[pi];
    if (/^(?:Answers?|Suggested\s+Answers?|Marking\s+Scheme)$/i.test(p.t)) break;
    const sw = isPartSwitch(p.t);
    if (sw) { curPart = sw; continue; }
    const ls = String(p.ls || '').trim();
    const combined = ls && /^\d{1,2}\.$/.test(ls) ? `${ls} ${p.t}` : p.t;
    const clean = combined.replace(/^(?:~\s*Example\s+\d+\.\d+\s*|EYA\s*|NF\s*)+/i, '').trim();
    const m = clean.match(/^(\d{1,2})\.(?!\d)\s*(.*)$/);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (n < 1 || n > 60) continue;
    if (/^(?:Recognise|Learn|Understand)\b/i.test(m[2])) continue;
    if (markers.some(mk => mk.partCode === curPart && mk.qNum === n)) continue;

    // Infer true X when Word reports the PREVIOUS column's X on a column-break paragraph ("\u000e12.", "\u000e30.", "\u000e31.")
    // Ground-truth rule: the paragraph IMMEDIATELY following on the same page reports the exact column X!
    let realX = p.x || mL;
    if (p.hadColBreak) {
      const nextP = normParas[pi + 1];
      if (nextP && nextP.pg === p.pg && nextP.y > p.y) {
        realX = nextP.x || realX;
      } else {
        const centers = pgColCenters.get(p.pg) || [mL];
        if (centers.length >= 2) realX = centers[Math.min(centers.length - 1, p._colHint)];
      }
    }
    markers.push({ partCode: curPart, qNum: n, pg: p.pg, x: realX, y: p.y || 0, text: clean, pIdx: p.i });
  }

  const byPage = new Map();
  for (const mk of markers) {
    if (!byPage.has(mk.pg)) byPage.set(mk.pg, []);
    byPage.get(mk.pg).push(mk);
  }

  const solved = new Map();
  const pageBoxes = new Map();

  for (const [pg, pMarkers] of byPage.entries()) {
    // Partition page vertically into "zones": a single-col zone vs a multi-col zone!
    // Simple reliable heuristic:
    //   Sort by Y; if a marker has x <= mL+20 AND NO other marker shares its Y band (within 26pt) AND its text spans wide OR another marker right below is NOT in col 2 with same Y, check if it belongs to a multi-col grid below/above.
    pMarkers.sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const colXs = clusterValues(pMarkers.map(m => m.x), 80);

    // Split page into horizontal zones wherever a full-width group-instruction line ("(2 – 10)", "(26 – 31)") or part switch occurs!
    const pgParas = normParas.filter(p => p.pg === pg);
    const zoneBreaks = [0];
    for (const p of pgParas) {
      if (/\(\s*\d{1,2}\s*[–\-−]\s*\d{1,2}\s*\)\s*$/.test(p.t) || isPartSwitch(p.t)) {
        zoneBreaks.push(p.y - 4);
      }
    }
    // Also break out of a multi-column grid when a full-width prose question (e.g. "32. In the figure, AEBH...") starts!
    const gridEndCandidates = pMarkers.filter(mk => mk.x <= mL + 15 && mk.text.length >= 28 && !pMarkers.some(o => o !== mk && Math.abs(o.y - mk.y) < 18 && o.x > mL + 60));
    for (const mk of gridEndCandidates) {
      zoneBreaks.push(mk.y - 6);
    }
    zoneBreaks.push(ph);
    const uniqBreaks = [...new Set(zoneBreaks)].sort((a, b) => a - b);

    const boxes = [];
    for (let zi = 0; zi < uniqBreaks.length - 1; zi++) {
      const zy0 = uniqBreaks[zi], zy1 = uniqBreaks[zi + 1];
      const zMarkers = pMarkers.filter(mk => mk.y >= zy0 && mk.y < zy1);
      if (!zMarkers.length) continue;
      // For a 3-col / 2-col zone, sort X distinctly using min-gap 70pt
      const zCols = clusterValues(zMarkers.map(m => m.x), 70);
      const colBuckets = zCols.map(() => []);
      for (const mk of zMarkers) {
        let bestCi = 0, bestD = Infinity;
        for (let ci = 0; ci < zCols.length; ci++) {
          const d = Math.abs(mk.x - zCols[ci]);
          if (d < bestD) { bestD = d; bestCi = ci; }
        }
        colBuckets[bestCi].push(mk);
      }

      const colRanges = zCols.map((cx, ci) => {
        const x0 = ci === 0 ? mL - 8 : zCols[ci] - 16;
        const x1 = ci === zCols.length - 1 ? pw - mR + 8 : zCols[ci + 1] - 16;
        return { x0, x1, textLeft: cx };
      });

      for (let ci = 0; ci < colBuckets.length; ci++) {
        const list = colBuckets[ci].sort((a, b) => a.y - b.y);
        const { x0, x1, textLeft } = colRanges[ci];
        for (let li = 0; li < list.length; li++) {
          const mk = list[li];
          // Clamp top strictly inside zone [zy0..zy1] so Q2/Q3/Q4 figures NEVER jump up into Q1!
          const y0 = li === 0 ? zy0 : Math.max(zy0, mk.y - 10);
          const y1 = li + 1 < list.length ? list[li + 1].y - 8 : Math.min(zy1, ph - 38);
          boxes.push({
            mk, pg,
            x0, x1, y0, y1,
            textLeft,
            textRight: x1 - 8,
            colWidth: x1 - x0,
            nCols: zCols.length,
            figs: [],
            inlineFigs: [],
          });
        }
      }
    }

    // Collect paragraphs belonging to each box (to detect subparts / options / true textBottom)
    for (const bx of boxes) {
      bx.paras = pgParas.filter(p => {
        const px = p.x || mL;
        return p.y >= bx.y0 + 2 && p.y <= bx.y1 - 2 && px >= bx.x0 - 4 && px <= bx.x1 + 4;
      });
      bx.hasOptsOrSubs = bx.paras.some(p => /^(?:\([a-e]\)|[A-D]\.|[IVX]+\.)\s*/.test(p.t));
      bx.textBottom = bx.paras.length ? Math.max(...bx.paras.map(p => p.y + 14)) : bx.y0 + 28;
      bx.stemBottom = bx.textBottom;
      const optP = bx.paras.find(p => /^(?:\(a\)|A\.|I\.)\s*/.test(p.t));
      if (optP) bx.stemBottom = Math.max(bx.y0 + 18, optP.y);
    }

    // Assign EVERY content floating Shape geometrically by its center (cx, cy)!
    const pgShapes = cShapes.filter(s => s.pg === pg);
    for (const s of pgShapes) {
      const cx = s.absX + s.w / 2;
      const cy = s.absY + s.h / 2;
      let hit = boxes.find(bx => cx >= bx.x0 && cx <= bx.x1 && cy >= bx.y0 && cy <= bx.y1);
      if (!hit && boxes.length) {
        let best = null, bestD = 80;
        for (const bx of boxes) {
          const dx = cx < bx.x0 ? bx.x0 - cx : (cx > bx.x1 ? cx - bx.x1 : 0);
          const dy = cy < bx.y0 ? bx.y0 - cy : (cy > bx.y1 ? cy - bx.y1 : 0);
          const d = Math.hypot(dx, dy);
          if (d < bestD) { bestD = d; best = bx; }
        }
        hit = best;
      }
      if (hit) hit.figs.push(s);
    }

    // Assign InlineShapes inside box range
    const pgInlines = cInlines.filter(s => s.pg === pg);
    for (const s of pgInlines) {
      const cx = s.x + s.w / 2;
      const cy = s.y + s.h / 2;
      const hit = boxes.find(bx => cx >= bx.x0 - 8 && cx <= bx.x1 + 8 && cy >= bx.y0 - 4 && cy <= bx.y1 + 4);
      if (hit) hit.inlineFigs.push(s);
    }

    for (const bx of boxes) {
      const optYs = bx.paras.filter(p => /^[A-D]\.\s+/.test(p.t)).map(p => ({ y: p.y, x: p.x }));
      let optColsDetected = 1;
      if (optYs.length >= 4) {
        const yDiffs = new Set(optYs.slice(0, 4).map(o => Math.round(o.y / 8)));
        if (yDiffs.size === 1) optColsDetected = 4;
        else if (yDiffs.size === 2) optColsDetected = 2;
      }
      const allFigs = [...bx.figs, ...bx.inlineFigs.map(f => ({ absX: f.x, absY: f.y, w: f.w, h: f.h, type: f.type }))];
      const layout = computeQuestionLayout({
        qBox: {
          textLeft: bx.textLeft,
          textRight: bx.textRight,
          textTop: bx.y0,
          textBottom: Math.max(bx.textBottom, ...allFigs.map(f => f.absY + f.h)),
          stemBottom: bx.stemBottom,
          colWidth: bx.colWidth,
          hasOptsOrSubs: bx.hasOptsOrSubs,
        },
        figs: allFigs,
        optColsDetected,
        sourceDoc: spatial.sourceDoc,
        sourcePage: pg,
        pageWidth: pw,
        pageHeight: ph,
      });
      // For multi-col MC table cells (2-col page), tighten figure-right width cleanly
      const key = `${bx.mk.partCode}::${bx.mk.qNum}`;
      solved.set(key, {
        partCode: bx.mk.partCode,
        qNum: bx.mk.qNum,
        page: pg,
        qBox: bx,
        figs: bx.figs,
        inlineFigs: bx.inlineFigs,
        allFigs,
        expectedFigCount: allFigs.length,
        optColsDetected,
        layout,
      });
    }
    pageBoxes.set(pg, boxes);
  }
  return { solved, pageBoxes };
}

module.exports = { solveSpatialQuestions, clusterValues };
