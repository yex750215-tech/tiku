(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.views = app.views || {};

  /** 挂载顶部导航栏与学科／章节／MCP 题型筛选工具栏 */
  app.views.mountHeader = function mountHeader() {
    const mount = document.getElementById('appHeaderMount');
    if (!mount) return;
    mount.outerHTML = `
      <header class="topbar">
        <div class="topbar-row1">
          <div class="brand">
            <button class="menu-btn" id="menuBtn" title="目录">☰</button>
            <img src="/assets/logo.png" alt="威学题库" class="brand-logo" />
            <div class="brand-text">
              <div class="brand-title" id="chapterTitle">威学题库</div>
            </div>
            <select id="subjectFilter" class="select-filter" title="学科筛选">
              <option value="all">全部学科</option>
            </select>
            <select id="bookSelect" class="book-select-top" title="切换教材／题库书目">
              <option value="">加载书目中...</option>
            </select>
          </div>
          <div class="top-actions">
            <button class="btn active" id="toggleAllAns">隐藏全部答案</button>
            <button class="btn" id="toggleAllExp">显示全部解析</button>
          </div>
        </div>
      </header>
    `;
  };
})(window);
