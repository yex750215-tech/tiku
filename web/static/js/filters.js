(function (global) {
  const app = global.TikuApp = global.TikuApp || {};

  /** 初始化 MCP 学科 / 章节索引与顶部筛选下拉框 */
  function init() {
    const st = app.state;
    const { taxSys } = st;
    const { taxMaps } = app;
    const { escapeHtml } = app.utils;
    if (!taxSys) return;

    taxMaps.subj.clear();
    taxMaps.group.clear();
    taxMaps.groupDescendants = new Map();

    (taxSys.subjects || []).forEach(s => taxMaps.subj.set(String(s.id), s));
    (taxSys.chapters || []).forEach(book => {
      (book.children || []).forEach(ch => {
        (ch.children || []).forEach(grp => taxMaps.group.set(String(grp.id), grp));
      });
    });

    const activeChapId = app.utils.getActiveBookMeta()?.chapterId;
    const globalSubjCounts = {};
    for (const m of Object.values(taxSys.questionMappings || {})) {
      const sid = m.subject_id ?? 1;
      globalSubjCounts[sid] = (globalSubjCounts[sid] || 0) + 1;
    }

    const activeGroups = [];
    (taxSys.chapters || []).forEach(book => {
      (book.children || []).forEach(ch => {
        if (!activeChapId || ch.id === activeChapId) {
          (ch.children || []).forEach(grp => activeGroups.push(grp));
        }
      });
    });

    // Build parent -> descendants map so picking any parent chapter matches all nested sub-chapters.
    const childrenByParent = new Map();
    for (const g of activeGroups) {
      if (g.parentId) {
        const key = String(g.parentId);
        if (!childrenByParent.has(key)) childrenByParent.set(key, []);
        childrenByParent.get(key).push(String(g.id));
      }
    }
    const collectDesc = (gid, outSet) => {
      outSet.add(gid);
      for (const cid of (childrenByParent.get(gid) || [])) {
        if (!outSet.has(cid)) collectDesc(cid, outSet);
      }
    };
    for (const g of activeGroups) {
      const set = new Set();
      collectDesc(String(g.id), set);
      taxMaps.groupDescendants.set(String(g.id), set);
    }

    const localGroupCounts = {};
    for (const sec of (st.data?.sections || [])) {
      for (const q of (sec.questions || [])) {
        const m = app.card.getQuestionMapping(sec, q);
        if (!m) continue;
        const grpId = m.chapter_group_id ?? m.group_id;
        if (grpId != null) {
          localGroupCounts[grpId] = (localGroupCounts[grpId] || 0) + 1;
        }
      }
    }
    const getAggCount = (g) => {
      const desc = taxMaps.groupDescendants.get(String(g.id));
      if (!desc || desc.size <= 1) return localGroupCounts[g.id] || g.questionCount || 0;
      let sum = 0;
      for (const id of desc) sum += (localGroupCounts[id] || 0);
      return sum || g.questionCount || 0;
    };

    const subjSel = document.getElementById('subjectFilter');
    const { enhance } = app.components.searchableSelect;
    if (subjSel) {
      subjSel.innerHTML = `<option value="all">学科: 全部 (${taxSys.subjects.length})</option>` +
        taxSys.subjects.map(s => `<option value="${s.id}">${escapeHtml(s.name)} (${globalSubjCounts[s.id] || 0})</option>`).join('');
      subjSel.value = st.subjectFilter;
      enhance(subjSel, { searchPlaceholder: '搜索学科...' });
    }

    const chapSel = document.getElementById('chapterFilter');
    if (chapSel) {
      chapSel.innerHTML = `<option value="all">章节: 全部 (${activeGroups.length})</option>` +
        activeGroups.map(g => {
          const depth = Number(g.depth || 0);
          const prefix = depth > 0 ? `${'\u3000'.repeat(depth)}└ ` : '';
          return `<option value="${g.id}">${escapeHtml(prefix + (g.shortName || g.name))} (${getAggCount(g)})</option>`;
        }).join('');
      chapSel.value = st.chapterFilter;
      enhance(chapSel, { searchPlaceholder: '搜索章节单元...' });
    }

    const typeSel = document.getElementById('typeFilter');
    if (typeSel) {
      enhance(typeSel, { searchPlaceholder: '搜索 MCP 题型...' });
    }
  }

  app.filters = { init };
})(window);
