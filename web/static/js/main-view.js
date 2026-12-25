(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.views = app.views || {};

  /** 挂载主内容区（来源面包屑统计栏与题目列表容器） */
  app.views.mountMain = function mountMain() {
    const mount = document.getElementById('appMainMount');
    if (!mount) return;
    mount.outerHTML = `
      <main class="main">
        <div class="content-inner">
          <div class="stats-bar" id="statsBar"></div>
          <div id="questionsContainer"></div>
        </div>
      </main>
      <button type="button" class="back-to-top" id="backToTopBtn" title="回到顶部" aria-label="回到顶部">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 19V5"></path>
          <path d="M5 12l7-7 7 7"></path>
        </svg>
        <span>顶部</span>
      </button>
    `;
  };
})(window);
