(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.components = app.components || {};

  const registry = new WeakMap();
  let activeWrap = null;

  function closeAll(exceptWrap = null) {
    if (activeWrap && activeWrap !== exceptWrap) {
      activeWrap.classList.remove('is-open');
      activeWrap = null;
    }
    document.querySelectorAll('.ss-wrap.is-open').forEach(w => {
      if (w !== exceptWrap) w.classList.remove('is-open');
    });
  }

  function hasActiveWrap() {
    return Boolean(activeWrap);
  }

  function sync(selectEl) {
    const api = registry.get(selectEl);
    if (api) api.sync();
  }

  function syncAllFilters() {
    ['subjectFilter', 'chapterFilter', 'typeFilter'].forEach(id => {
      const el = document.getElementById(id);
      if (el) sync(el);
    });
  }

  /** 将原生 <select> 增强为带搜索框与键盘导航的下拉组件 */
  function enhance(selectEl, opts = {}) {
    if (!selectEl) return null;
    const existing = registry.get(selectEl);
    if (existing) {
      existing.sync();
      return existing;
    }

    selectEl.classList.add('native-select-hidden');
    const wrap = document.createElement('div');
    wrap.className = 'ss-wrap' + (opts.variant === 'book' ? ' is-book' : (opts.variant === 'source' ? ' is-source' : ''));
    if (selectEl.id) wrap.dataset.for = selectEl.id;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ss-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.title) trigger.title = selectEl.title;

    const labelSpan = document.createElement('span');
    labelSpan.className = 'ss-trigger-label';
    const caretSpan = document.createElement('span');
    caretSpan.className = 'ss-caret';
    caretSpan.textContent = '▾';
    trigger.append(labelSpan, caretSpan);

    const menu = document.createElement('div');
    menu.className = 'ss-menu';

    const searchWrap = document.createElement('div');
    searchWrap.className = 'ss-search-wrap';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'ss-search-input';
    searchInput.placeholder = opts.searchPlaceholder || '搜索选项...';
    searchInput.setAttribute('aria-label', searchInput.placeholder);
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ss-search-clear';
    clearBtn.title = '清空搜索';
    clearBtn.textContent = '✕';
    searchWrap.append(searchInput, clearBtn);

    const list = document.createElement('div');
    list.className = 'ss-list';
    list.setAttribute('role', 'listbox');

    menu.append(searchWrap, list);
    wrap.append(trigger, menu);
    selectEl.insertAdjacentElement('afterend', wrap);

    let focusedIdx = -1;

    function updateTriggerLabel() {
      const selectedOpt = selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
      const text = selectedOpt ? selectedOpt.textContent.trim() : '';
      labelSpan.textContent = text;
      trigger.title = (selectEl.title ? selectEl.title + '：' : '') + text;
    }

    function appendOption(optEl, currentVal) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ss-option' + (optEl.value === currentVal ? ' is-selected' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', optEl.value === currentVal ? 'true' : 'false');
      btn.dataset.value = optEl.value;

      const txt = document.createElement('span');
      txt.textContent = optEl.textContent;
      const chk = document.createElement('span');
      chk.className = 'ss-option-check';
      chk.textContent = '✓';
      btn.append(txt, chk);

      btn.addEventListener('click', () => {
        const changed = selectEl.value !== optEl.value;
        selectEl.value = optEl.value;
        updateTriggerLabel();
        closeMenu();
        if (changed) selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      });
      list.appendChild(btn);
    }

    function renderOptions(query = '') {
      const kw = query.trim().toLowerCase();
      clearBtn.classList.toggle('visible', kw.length > 0);
      list.innerHTML = '';
      focusedIdx = -1;
      const currentVal = selectEl.value;
      let renderedCount = 0;

      for (const child of Array.from(selectEl.children)) {
        if (child.tagName === 'OPTGROUP') {
          const groupLabel = child.label || '';
          const groupMatch = kw && groupLabel.toLowerCase().includes(kw);
          const matchedOpts = Array.from(child.children).filter(o =>
            !kw || groupMatch || o.textContent.toLowerCase().includes(kw) || o.value.toLowerCase().includes(kw)
          );
          if (matchedOpts.length > 0) {
            const gEl = document.createElement('div');
            gEl.className = 'ss-group-label';
            gEl.textContent = groupLabel;
            list.appendChild(gEl);
            matchedOpts.forEach(o => { appendOption(o, currentVal); renderedCount++; });
          }
        } else if (child.tagName === 'OPTION') {
          if (!kw || child.textContent.toLowerCase().includes(kw) || child.value.toLowerCase().includes(kw)) {
            appendOption(child, currentVal);
            renderedCount++;
          }
        }
      }

      if (renderedCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'ss-empty';
        empty.textContent = '无匹配选项';
        list.appendChild(empty);
      }
    }

    function adjustAlignment() {
      menu.classList.remove('align-right');
      const rect = menu.getBoundingClientRect();
      if (rect.right > window.innerWidth - 12) menu.classList.add('align-right');
    }

    function openMenu() {
      closeAll(wrap);
      wrap.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      activeWrap = wrap;
      searchInput.value = '';
      renderOptions('');
      adjustAlignment();
      const selBtn = list.querySelector('.ss-option.is-selected');
      if (selBtn) selBtn.scrollIntoView({ block: 'nearest' });
      setTimeout(() => searchInput.focus(), 0);
    }

    function closeMenu() {
      wrap.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
      if (activeWrap === wrap) activeWrap = null;
    }

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (wrap.classList.contains('is-open')) closeMenu();
      else openMenu();
    });
    searchInput.addEventListener('input', () => renderOptions(searchInput.value));
    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      searchInput.value = '';
      renderOptions('');
      searchInput.focus();
    });

    searchInput.addEventListener('keydown', (e) => {
      const items = Array.from(list.querySelectorAll('.ss-option'));
      if (e.key === 'ArrowDown' && items.length) {
        e.preventDefault();
        focusedIdx = (focusedIdx + 1) % items.length;
        items.forEach((it, idx) => it.classList.toggle('is-focused', idx === focusedIdx));
        items[focusedIdx].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp' && items.length) {
        e.preventDefault();
        focusedIdx = focusedIdx <= 0 ? items.length - 1 : focusedIdx - 1;
        items.forEach((it, idx) => it.classList.toggle('is-focused', idx === focusedIdx));
        items[focusedIdx].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && items.length) {
        e.preventDefault();
        (focusedIdx >= 0 ? items[focusedIdx] : items[0]).click();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        trigger.focus();
      }
    });

    selectEl.addEventListener('change', updateTriggerLabel);

    const api = {
      wrap,
      sync() {
        updateTriggerLabel();
        if (wrap.classList.contains('is-open')) renderOptions(searchInput.value);
      },
      close: closeMenu
    };
    registry.set(selectEl, api);
    updateTriggerLabel();
    return api;
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.ss-wrap')) closeAll();
  });

  app.components.searchableSelect = {
    enhance,
    sync,
    syncAllFilters,
    closeAll,
    hasActiveWrap
  };
})(window);
