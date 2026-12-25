'use strict';
/**
 * 威学题库 — taxonomy.json 精确同步与重建模块
 *
 * 确保任何书目更新或新书入库后：
 *   1. 每个叶子/父级章节节点的 questionCount 严格等于实际题目总数
 *   2. 书目标题中的 "(N题)" 标签实时同步
 *   3. questionMappings 与 dataset 100% 一一对应（0 缺失、0 孤立映射）
 *   4. stats.totalBooks / totalQuestions / mappingCount / typeCounts 100% 精准（tiku.exe validate 0 errors, 0 warnings）
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const TAX_PATH = path.join(ROOT, 'data/taxonomy.json');

function recalcTreeCounts(node, secCountMap) {
  if (node.sectionId) {
    node.questionCount = secCountMap.get(node.sectionId) || 0;
    return node.questionCount;
  }
  if (Array.isArray(node.children) && node.children.length > 0) {
    let sum = 0;
    for (const ch of node.children) sum += recalcTreeCounts(ch, secCountMap);
    node.questionCount = sum;
    return sum;
  }
  return node.questionCount || 0;
}

/** Rebuild/sync all existing books inside data/taxonomy.json against their sourceFile datasets */
function syncAllBooksInTaxonomy(rootDir = ROOT) {
  const taxPath = path.join(rootDir, 'data/taxonomy.json');
  const tax = JSON.parse(fs.readFileSync(taxPath, 'utf8'));
  delete tax.question_mappings; // guard against legacy snake_case key

  const newMappings = {};
  const typeCounts = {};
  let totalBooks = 0;
  let totalQuestions = 0;

  for (const bookGroup of (tax.chapters || [])) {
    const subjectId = bookGroup.subject_id || 1;
    const bookId = bookGroup.id;
    for (const edition of (bookGroup.children || [])) {
      if (!edition.sourceFile) continue;
      let dsAbs = path.join(rootDir, edition.sourceFile);
      if (fs.existsSync(dsAbs) && fs.statSync(dsAbs).isDirectory()) {
        dsAbs = path.join(dsAbs, 'questions.json');
      }
      if (!fs.existsSync(dsAbs) || !fs.statSync(dsAbs).isFile()) continue;
      totalBooks++;
      const ds = JSON.parse(fs.readFileSync(dsAbs, 'utf8'));

      // Build sectionId -> questionCount map
      const secCountMap = new Map();
      let bookQTotal = 0;
      for (const s of (ds.sections || [])) {
        const qs = s.questions || [];
        secCountMap.set(s.id, qs.length);
        bookQTotal += qs.length;
        for (const q of qs) {
          const t = q.data?.type || 'short_answer';
          typeCounts[t] = (typeCounts[t] || 0) + 1;
        }
      }
      totalQuestions += bookQTotal;

      // Recalculate every node's questionCount in this edition's tree
      recalcTreeCounts(edition, secCountMap);
      edition.questionCount = bookQTotal;

      // Update "(N题)" label cleanly
      const updateCountLabel = (s) => typeof s === 'string' ? s.replace(/\(\d+题\)/g, `(${bookQTotal}题)`) : s;
      edition.name = updateCountLabel(edition.name);
      edition.shortName = updateCountLabel(edition.shortName);

      // Walk edition tree to map sectionId -> { chapter_group_id, section_node_id }
      const secNodeInfo = new Map();
      const walkTree = (node, depth1Id) => {
        const isChildOfEdition = node !== edition && (node.depth === 1 || node.parentId === edition.id || depth1Id == null);
        const curDepth1 = isChildOfEdition ? node.id : depth1Id;
        if (node.sectionId) {
          secNodeInfo.set(node.sectionId, {
            chapter_group_id: curDepth1 || node.id,
            section_node_id: node.id,
          });
        }
        for (const ch of (node.children || [])) walkTree(ch, curDepth1);
      };
      walkTree(edition, null);

      // Rebuild exact questionMappings for this book
      for (const s of (ds.sections || [])) {
        const info = secNodeInfo.get(s.id) || { chapter_group_id: edition.id, section_node_id: edition.id };
        const qs = s.questions || [];
        for (let idx = 0; idx < qs.length; idx++) {
          const q = qs[idx];
          const seq = idx + 1;
          const key = `${s.id}::Q${q.num}`;
          newMappings[key] = {
            question_key: key,
            subject_id: subjectId,
            book_id: bookId,
            chapter_id: edition.id,
            chapter_group_id: info.chapter_group_id,
            section_node_id: info.section_node_id,
            section_id: s.id,
            question_num: q.num,
            question_seq: seq,
            question_seq_label: `第${seq}题`,
          };
        }
      }
    }
  }

  tax.questionMappings = newMappings;
  tax.stats = {
    totalBooks,
    totalQuestions,
    mappingCount: Object.keys(newMappings).length,
    typeCounts,
  };
  tax.updatedAt = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(taxPath, JSON.stringify(tax, null, 2) + '\n', 'utf8');
  return tax.stats;
}

/**
 * Register (or replace) a Pearson book edition tree in data/taxonomy.json from its merged questions.json,
 * then run syncAllBooksInTaxonomy() so all counts & mappings are 100% consistent!
 */
function upsertBookInTaxonomy(bookMeta, ds, rootDir = ROOT) {
  const taxPath = path.join(rootDir, 'data/taxonomy.json');
  const tax = JSON.parse(fs.readFileSync(taxPath, 'utf8'));

  // bookMeta = { bookId, editionId, code, editionCode, name, sourceFileRel, nodePrefix }
  let bookGroup = tax.chapters.find(c => c.id === bookMeta.bookId || c.code === bookMeta.code);
  if (!bookGroup) {
    bookGroup = {
      id: bookMeta.bookId,
      subject_id: 1,
      code: bookMeta.code,
      name: bookMeta.name,
      shortName: bookMeta.name,
      children: [],
    };
    // Insert before DEMO-ALL-TYPES if present
    const demoIdx = tax.chapters.findIndex(c => c.code === 'DEMO-ALL-TYPES');
    if (demoIdx >= 0) tax.chapters.splice(demoIdx, 0, bookGroup);
    else tax.chapters.push(bookGroup);
  }

  let nextNodeId = bookMeta.editionId * 1000 + 100;
  const allocNode = (name, parentId, depth, pathArr, sectionId = null) => {
    const id = ++nextNodeId;
    const node = {
      id,
      code: `${bookMeta.nodePrefix}-${id}`,
      name,
      shortName: name,
      parentId,
      depth,
      path: pathArr.slice(),
      questionCount: 0,
      children: [],
    };
    if (sectionId) node.sectionId = sectionId;
    return node;
  };

  // Build hierarchical tree from section.chapterPath
  const rootChildren = [];
  for (const sec of (ds.sections || [])) {
    const cp = Array.isArray(sec.chapterPath) && sec.chapterPath.length ? sec.chapterPath : [sec.title || sec.id];
    let curList = rootChildren;
    let parentId = bookMeta.editionId;
    for (let d = 0; d < cp.length; d++) {
      const seg = cp[d];
      const isLeaf = d === cp.length - 1;
      let node = isLeaf ? null : curList.find(n => n.name === seg && !n.sectionId);
      if (!node) {
        node = allocNode(seg, parentId, d + 1, cp.slice(0, d + 1), isLeaf ? sec.id : null);
        curList.push(node);
      }
      parentId = node.id;
      curList = node.children;
    }
  }

  const totalQ = (ds.sections || []).reduce((s, x) => s + (x.questions || []).length, 0);
  const editionObj = {
    id: bookMeta.editionId,
    code: bookMeta.editionCode,
    name: `${bookMeta.name} (${totalQ}题)`,
    shortName: `${bookMeta.name} (${totalQ}题)`,
    sourceFile: bookMeta.sourceFileRel,
    questionCount: totalQ,
    children: rootChildren,
  };

  const eIdx = bookGroup.children.findIndex(e => e.id === bookMeta.editionId);
  if (eIdx >= 0) bookGroup.children[eIdx] = editionObj;
  else bookGroup.children.push(editionObj);

  fs.writeFileSync(taxPath, JSON.stringify(tax, null, 2) + '\n', 'utf8');
  return syncAllBooksInTaxonomy(rootDir);
}

if (require.main === module) {
  const stats = syncAllBooksInTaxonomy();
  console.log('Synced data/taxonomy.json:', JSON.stringify(stats));
}

module.exports = { syncAllBooksInTaxonomy, upsertBookInTaxonomy };
