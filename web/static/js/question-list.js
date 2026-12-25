(function (global) {
  const app = global.TikuApp = global.TikuApp || {};

  function matchesFilter(sec, q) {
    const st = app.state;
    if (st.typeFilter !== 'all' && q.data.type !== st.typeFilter) return false;

    const m = app.card.getQuestionMapping(sec, q);
    if (st.subjectFilter !== 'all' && (!m || String(m.subject_id) !== st.subjectFilter)) return false;
    const grpId = m ? (m.chapter_group_id ?? m.group_id) : null;
    if (st.chapterFilter !== 'all') {
      if (grpId == null) return false;
      const desc = app.taxMaps.groupDescendants?.get(String(st.chapterFilter));
      if (desc ? !desc.has(String(grpId)) : String(grpId) !== st.chapterFilter) return false;
    }

    return true;
  }

  function renderMultiLevelTOC(sections) {
    const { escapeHtml } = app.utils;
    const root = { name: '', children: new Map(), leafSections: [], count: 0 };
    for (const sec of sections) {
      const pathArr = Array.isArray(sec.chapterPath) && sec.chapterPath.length > 0
        ? sec.chapterPath
        : [sec.group || '未分组', sec.title];
      let node = root;
      node.count += sec.questions.length;
      // Put ancestor levels as collapsible folders; final level links directly to section anchor
      for (let i = 0; i < pathArr.length - 1; i++) {
        const seg = pathArr[i];
        if (!node.children.has(seg)) {
          node.children.set(seg, { name: seg, children: new Map(), leafSections: [], count: 0 });
        }
        node = node.children.get(seg);
        node.count += sec.questions.length;
      }
      node.leafSections.push({ sec, label: pathArr[pathArr.length - 1] });
    }

    function renderNode(node, depth) {
      let html = '';
      for (const child of node.children.values()) {
        html += `<div class="toc-tree-group toc-depth-${Math.min(depth, 4)}">
          <button type="button" class="toc-tree-header" aria-expanded="true" style="padding-left:${8 + depth * 12}px">
            <span class="toc-tree-caret">▾</span>
            <span class="toc-tree-label">${escapeHtml(child.name)}</span>
            <span class="toc-count">${child.count}</span>
          </button>
          <div class="toc-tree-children">${renderNode(child, depth + 1)}</div>
        </div>`;
      }
      for (const { sec, label } of node.leafSections) {
        html += `<a class="toc-item toc-leaf" style="padding-left:${18 + depth * 12}px" href="#sec-${escapeHtml(sec.id)}" data-sec="${escapeHtml(sec.id)}">
          <span>${escapeHtml(label)}</span>
          <span class="toc-meta"><span class="toc-count">${sec.questions.length}</span></span>
        </a>`;
      }
      return html;
    }
    return renderNode(root, 0);
  }

  function buildTOC() {
    const tocNav = document.getElementById('tocNav');
    const sidebar = document.getElementById('sidebar');
    const sections = app.state.data?.sections || [];
    const totalQ = sections.reduce((sum, s) => sum + s.questions.length, 0);
    const hasMultiLevel = sections.some(s => Array.isArray(s.chapterPath) && s.chapterPath.length >= 2);

    if (hasMultiLevel) {
      tocNav.innerHTML = renderMultiLevelTOC(sections);
      tocNav.querySelectorAll('.toc-tree-header').forEach(btn => {
        btn.addEventListener('click', () => {
          const expanded = btn.getAttribute('aria-expanded') === 'true';
          btn.setAttribute('aria-expanded', String(!expanded));
          btn.querySelector('.toc-tree-caret').textContent = expanded ? '▸' : '▾';
          btn.nextElementSibling?.classList.toggle('is-collapsed', expanded);
        });
      });
    } else {
      let lastGroup = '', html = '';
      for (const sec of sections) {
        if (sec.group !== lastGroup) {
          lastGroup = sec.group;
          html += `<div class="toc-group-title">${app.utils.escapeHtml(sec.group || '')}</div>`;
        }
        html += `
          <a class="toc-item" href="#sec-${app.utils.escapeHtml(sec.id)}" data-sec="${app.utils.escapeHtml(sec.id)}">
            <span>${app.utils.escapeHtml(sec.title)}</span>
            <span class="toc-meta">
              ${sec.bookPage ? `<span class="toc-page">${app.utils.escapeHtml(sec.bookPage)}</span>` : ''}
              <span class="toc-count">${sec.questions.length}</span>
            </span>
          </a>`;
      }
      tocNav.innerHTML = html;
    }

    document.getElementById('tocTotalCount').textContent = `${sections.length} 节 · ${totalQ} 题`;
    tocNav.querySelectorAll('.toc-item').forEach(el => {
      el.addEventListener('click', () => sidebar.classList.remove('open'));
    });
  }

  function buildSourceCrumbsHtml(allBooks) {
    const { escapeHtml } = app.utils;
    const st = app.state;
    const pathRoot = { children: new Map(), firstBookId: allBooks[0]?.id || st.currentBookId };
    for (const b of allBooks) {
      const segs = String(b.sourcePath || b.label || '').split('/').filter(Boolean);
      let node = pathRoot;
      for (const seg of segs) {
        if (!node.children.has(seg)) {
          node.children.set(seg, { name: seg, children: new Map(), firstBookId: b.id });
        }
        node = node.children.get(seg);
      }
    }
    const curBookObj = allBooks.find(b => b.id === st.currentBookId);
    const curSegs = String(curBookObj?.sourcePath || curBookObj?.label || '').split('/').filter(Boolean);
    let walkNode = pathRoot;

    return curSegs.map((seg, idx) => {
      const siblings = walkNode ? Array.from(walkNode.children.values()) : [];
      const sep = idx > 0 ? '<span class="crumb-sep">/</span>' : '';
      walkNode = walkNode?.children.get(seg) || null;
      if (siblings.length <= 1) return `${sep}<span class="crumb-static">${escapeHtml(seg)}</span>`;
      const optsHtml = siblings.map(sib =>
        `<option value="${escapeHtml(sib.firstBookId)}"${sib.name === seg ? ' selected' : ''}>${escapeHtml(sib.name)}</option>`
      ).join('');
      return `${sep}<select class="crumb-select" data-depth="${idx}" title="点击切换此层级">${optsHtml}</select>`;
    }).join('');
  }

  function setupScrollSpy() {
    const tocNav = document.getElementById('tocNav');
    const links = tocNav.querySelectorAll('.toc-item');
    const linkMap = new Map();
    links.forEach(l => linkMap.set(l.dataset.sec, l));

    const sections = document.querySelectorAll('.section-block');
    if (!('IntersectionObserver' in window) || sections.length === 0) return;

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const id = entry.target.id.replace('sec-', '');
          links.forEach(l => l.classList.remove('active'));
          const active = linkMap.get(id);
          if (active) active.classList.add('active');
        }
      }
    }, { rootMargin: '-80px 0px -70% 0px' });

    sections.forEach(s => observer.observe(s));
  }

  function renderQuestions() {
    const st = app.state;
    const { escapeHtml } = app.utils;
    const container = document.getElementById('questionsContainer');
    const statsBar = document.getElementById('statsBar');
    let html = '', visibleSections = 0, visibleQuestions = 0;

    for (const sec of (st.data?.sections || [])) {
      const filtered = sec.questions
        .map((q, idx) => ({ q, seq: idx + 1 }))
        .filter(({ q }) => matchesFilter(sec, q));
      if (filtered.length === 0) continue;
      visibleSections++;
      visibleQuestions += filtered.length;
      const secGroupBadge = (Array.isArray(sec.chapterPath) && sec.chapterPath.length > 1)
        ? sec.chapterPath.slice(0, -1).join(' / ')
        : sec.group;
      html += `<section class="section-block" id="sec-${escapeHtml(sec.id)}">
        <div class="section-header">
          <h2 class="section-title">${escapeHtml(sec.title)}</h2>
          <div class="section-badges">
            ${secGroupBadge ? `<span class="badge">${escapeHtml(secGroupBadge)}</span>` : ''}
            ${sec.bookPage ? `<span class="badge">${escapeHtml(sec.bookPage)}</span>` : ''}
            <span class="badge">${filtered.length} 题</span>
          </div>
        </div>` +
        filtered.map(({ q, seq }) => app.card.renderQuestionCard(sec, q, seq)).join('') +
        '</section>';
    }

    if (visibleQuestions === 0) {
      html = '<div class="empty-state">找不到符合条件的题目，请尝试切换筛选条件。</div>';
    }
    container.innerHTML = html;

    const allBooks = Array.isArray(st.booksManifest?.books) ? st.booksManifest.books : [];
    const totalQuestionsCount = allBooks.reduce((sum, b) => {
      if (typeof b.questionCount === 'number' && b.questionCount > 0) return sum + b.questionCount;
      const m = String(b.label || '').match(/\((\d+)[题題]\)/);
      return sum + (m ? parseInt(m[1], 10) : 0);
    }, 0);

    statsBar.innerHTML = `
      <div class="source-crumb-row">
        <span class="source-select-label">数据路径：</span>
        ${buildSourceCrumbsHtml(allBooks)}
      </div>
      <div>全库总计：<strong>${allBooks.length}</strong> 套数据 / <strong>${totalQuestionsCount.toLocaleString()}</strong> 道题目 · 当前显示：<strong>${visibleSections}</strong> 个单元 / <strong>${visibleQuestions}</strong> 题</div>
    `;

    statsBar.querySelectorAll('.crumb-select').forEach(sel => {
      sel.addEventListener('change', async (e) => {
        await app.books.switchBook(e.target.value);
      });
    });

    app.card.bindMiniButtons(container);
    app.modals.imgLightbox.initAdaptiveImages(container);
    setupScrollSpy();
  }

  app.list = {
    buildTOC,
    renderQuestions,
    setupScrollSpy
  };
})(window);
