(function (global) {
  const app = global.TikuApp = global.TikuApp || {};

  app.state = {
    data: { chapterTitle: '', sections: [] },
    taxSys: null,
    booksManifest: { books: [] },
    currentBookId: '',
    showAllAns: true,
    showAllExp: false,
    typeFilter: 'all',
    subjectFilter: 'all',
    chapterFilter: 'all'
  };

  app.taxMaps = {
    subj: new Map(),
    group: new Map()
  };

  app.utils = {
    escapeHtml(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    },
    getActiveBookMeta() {
      const bm = app.state.booksManifest;
      if (!bm || !Array.isArray(bm.books)) return null;
      return bm.books.find(b => b.id === app.state.currentBookId) || bm.books[0] || null;
    },
    syncHeaderMeta() {
      const chapterTitle = app.state.data?.chapterTitle || 'MCP 题库预览';
      document.title = `威学题库 · ${chapterTitle}`;
      const titleEl = document.getElementById('chapterTitle');
      if (titleEl) titleEl.textContent = '威学题库';
    }
  };
})(window);
