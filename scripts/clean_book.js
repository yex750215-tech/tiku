'use strict';
/**
 * Shared post-extraction cleanup & layout normalization module.
 * Delegates to scripts/lib/layout_normalizer.js for full v3 layout fidelity.
 */
const {
  BADGE_HASHES,
  stripDecorativeBadges,
  removeDoubledLabelRuns,
  moveFloatingImagesBelowStem,
  normalizeQuestion,
} = require('./lib/layout_normalizer.js');

function cleanDataset(ds, opts = {}) {
  const totals = {
    badges: 0, labels: 0, reordered: 0, pua: 0,
    shatteredMerged: 0, scaffoldStripped: 0, marksStripped: 0, leadingQNumStripped: 0,
  };
  const usedSrcs = new Set();
  for (const sec of (ds.sections || [])) {
    for (const q of (sec.questions || [])) {
      const st = normalizeQuestion(q, opts);
      for (const k of Object.keys(totals)) totals[k] += (st[k] || 0);
      const it = q.data?.exercise?.item_list?.[0];
      if (!it) continue;
      for (const arr of [it.text, it.answer, it.analysis, ...((it.options || []).map(o => o.text))]) {
        for (const b of (arr || [])) {
          if (b && b._type === 'image' && b.src) usedSrcs.add(b.src);
        }
      }
    }
  }
  return { stats: totals, usedSrcs };
}

module.exports = {
  cleanDataset,
  BADGE_HASHES,
  stripBadges: stripDecorativeBadges,
  removeDoubledLabelRuns,
  moveLeadingImagesBelowStem: moveFloatingImagesBelowStem,
};
