(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.books = app.books || {};

  function getBooksForSubject(sid) {
    const all = app.state.booksManifest?.books || [];
    if (!sid || sid === 'all') return all;
    return all.filter(b => String(b.subjectId ?? 1) === String(sid));
  }

  function refreshBookSelectBySubject() {
    const sel = document.getElementById('bookSelect');
    const bm = app.state.booksManifest;
    if (!sel || !bm || !Array.isArray(bm.books)) return;

    const filtered = getBooksForSubject(app.state.subjectFilter);
    if (filtered.length === 0) {
      sel.innerHTML = '<option value="">（该学科暂无题库）</option>';
      sel.value = '';
      app.components.searchableSelect.sync(sel);
      return;
    }

    sel.innerHTML = filtered.map(b =>
      `<option value="${app.utils.escapeHtml(b.id)}">${app.utils.escapeHtml(b.label)}</option>`
    ).join('');

    sel.value = filtered.some(b => b.id === app.state.currentBookId)
      ? app.state.currentBookId
      : filtered[0].id;
    app.components.searchableSelect.sync(sel);
  }

  async function switchBook(bookId, opts = {}) {
    const st = app.state;
    const book = st.booksManifest?.books?.find(b => b.id === bookId);
    if (!book) return;

    st.currentBookId = book.id;
    if (!opts.preserveSubject && st.subjectFilter !== 'all' && String(book.subjectId ?? 1) !== String(st.subjectFilter)) {
      st.subjectFilter = 'all';
    }
    refreshBookSelectBySubject();

    try {
      const payload = await app.api.fetchBookQuestions(book.id);
      st.data = payload;
      st.chapterFilter = 'all';
      st.typeFilter = 'all';

      const subjEl = document.getElementById('subjectFilter');
      if (subjEl) subjEl.value = st.subjectFilter;
      const chapEl = document.getElementById('chapterFilter');
      if (chapEl) chapEl.value = 'all';
      const typeEl = document.getElementById('typeFilter');
      if (typeEl) typeEl.value = 'all';

      refreshBookSelectBySubject();
      app.utils.syncHeaderMeta();
      app.filters.init();
      app.components.searchableSelect.syncAllFilters();
      app.list.buildTOC();
      app.list.renderQuestions();
      syncHeaderHeight();
      global.scrollTo({ top: 0 });
    } catch (err) {
      alert('切换书目失败：' + (err?.message || err));
    }
  }

  function initBookSwitcher() {
    const sel = document.getElementById('bookSelect');
    const st = app.state;
    if (!sel || !st.booksManifest || !Array.isArray(st.booksManifest.books)) return;

    app.components.searchableSelect.enhance(sel, {
      variant: 'book',
      searchPlaceholder: '搜索教材或题库书目...'
    });
    refreshBookSelectBySubject();
    sel.addEventListener('change', async (e) => {
      await switchBook(e.target.value);
    });
  }

  function syncHeaderHeight() {
    const tb = document.querySelector('.topbar');
    if (tb) document.documentElement.style.setProperty('--header-h', tb.offsetHeight + 'px');
  }

  app.books = {
    getBooksForSubject,
    refreshBookSelectBySubject,
    switchBook,
    initBookSwitcher,
    syncHeaderHeight
  };
})(window);
