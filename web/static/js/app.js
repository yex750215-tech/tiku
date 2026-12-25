(function (global) {
  const app = global.TikuApp = global.TikuApp || {};

  function bindGlobalEvents() {
    const st = app.state;
    const sidebar = document.getElementById('sidebar');

    document.getElementById('menuBtn')?.addEventListener('click', () => {
      sidebar?.classList.toggle('open');
    });

    document.getElementById('subjectFilter')?.addEventListener('change', async (e) => {
      st.subjectFilter = e.target.value;
      app.books.refreshBookSelectBySubject();
      const matchingBooks = app.books.getBooksForSubject(st.subjectFilter);
      const activeMeta = app.utils.getActiveBookMeta();
      if (st.subjectFilter !== 'all' && matchingBooks.length > 0 && String(activeMeta?.subjectId ?? 1) !== String(st.subjectFilter)) {
        await app.books.switchBook(matchingBooks[0].id, { preserveSubject: true });
      } else {
        app.list.renderQuestions();
      }
    });
    document.getElementById('chapterFilter')?.addEventListener('change', (e) => { st.chapterFilter = e.target.value; app.list.renderQuestions(); });
    document.getElementById('typeFilter')?.addEventListener('change', (e) => { st.typeFilter = e.target.value; app.list.renderQuestions(); });

    const btnAllAns = document.getElementById('toggleAllAns');
    btnAllAns?.addEventListener('click', () => {
      st.showAllAns = !st.showAllAns;
      btnAllAns.textContent = st.showAllAns ? '隐藏全部答案' : '显示全部答案';
      btnAllAns.classList.toggle('active', st.showAllAns);
      document.querySelectorAll('.ans-box').forEach(b => b.classList.toggle('hidden', !st.showAllAns));
      document.querySelectorAll('[data-toggle="ans"]').forEach(b => b.classList.toggle('on-ans', st.showAllAns));
      document.querySelectorAll('.mc-opt[data-is-right="true"]').forEach(o => o.classList.toggle('is-right', st.showAllAns));
    });

    const btnAllExp = document.getElementById('toggleAllExp');
    btnAllExp?.addEventListener('click', () => {
      st.showAllExp = !st.showAllExp;
      btnAllExp.textContent = st.showAllExp ? '隐藏全部解析' : '显示全部解析';
      btnAllExp.classList.toggle('active', st.showAllExp);
      document.querySelectorAll('.exp-box').forEach(b => b.classList.toggle('hidden', !st.showAllExp));
      document.querySelectorAll('[data-toggle="exp"]').forEach(b => b.classList.toggle('on-exp', st.showAllExp));
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (app.modals.imgLightbox.isOpen()) { app.modals.imgLightbox.close(); return; }
      if (app.components.searchableSelect.hasActiveWrap()) { app.components.searchableSelect.closeAll(); return; }
    });

    const backToTopBtn = document.getElementById('backToTopBtn');
    backToTopBtn?.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  /** 应用初始化主流程：挂载页面 -> 请求 Go API 获取分类与默认书目 -> 渲染 */
  async function bootstrap() {
    app.views.mountHeader();
    app.views.mountSidebar();
    app.views.mountMain();
    app.modals.imgLightbox.mount();

    const container = document.getElementById('questionsContainer');
    if (container) {
      container.innerHTML = '<div class="empty-state">正在加载题库数据...</div>';
    }

    try {
      const taxResp = await app.api.fetchTaxonomy();
      app.state.taxSys = taxResp.taxonomy;
      app.state.booksManifest = { books: taxResp.books || [] };
      const firstBook = app.state.booksManifest.books[0];
      if (!firstBook) {
        throw new Error('题库目录为空');
      }
      app.state.currentBookId = firstBook.id;

      const bookResp = await app.api.fetchBookQuestions(firstBook.id);
      app.state.data = bookResp;

      app.utils.syncHeaderMeta();
      app.books.initBookSwitcher();
      app.filters.init();
      app.list.buildTOC();
      app.list.renderQuestions();
      bindGlobalEvents();
    } catch (err) {
      if (container) {
        container.innerHTML = `<div class="empty-state">加载题库失败：${app.utils.escapeHtml(err?.message || err)}</div>`;
      }
    }

    app.books.syncHeaderHeight();
    const topbar = document.querySelector('.topbar');
    if (topbar && 'ResizeObserver' in global) {
      new ResizeObserver(app.books.syncHeaderHeight).observe(topbar);
    } else {
      global.addEventListener('resize', app.books.syncHeaderHeight);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})(window);
