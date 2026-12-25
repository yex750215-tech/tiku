(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.views = app.views || {};

  /** 挂载左侧题库章节目录栏 */
  app.views.mountSidebar = function mountSidebar() {
    const mount = document.getElementById('appSidebarMount');
    if (!mount) return;
    mount.outerHTML = `
      <aside class="sidebar" id="sidebar">
        <div class="toc-header">
          <span>题库目录 (Contents)</span>
          <span id="tocTotalCount"></span>
        </div>
        <nav id="tocNav"></nav>
      </aside>
    `;
  };
})(window);
