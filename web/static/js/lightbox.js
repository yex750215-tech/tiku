(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.modals = app.modals || {};

  function applyAdaptiveImgSize(img) {
    if (!img || !img.naturalWidth) return;
    const targetW = Math.max(160, Math.min(Math.round(img.naturalWidth / 2.4), 560));
    img.style.maxWidth = `min(100%, ${targetW}px)`;
  }

  function initAdaptiveImages(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('.pt-image-wrap img').forEach(img => {
      if (img.complete && img.naturalWidth > 0) applyAdaptiveImgSize(img);
      else if (!img.dataset.sizeBound) {
        img.dataset.sizeBound = '1';
        img.addEventListener('load', () => applyAdaptiveImgSize(img), { once: true });
      }
    });
  }

  function open(img) {
    const lightbox = document.getElementById('imgLightbox');
    const pic = document.getElementById('imgLightboxPic');
    const caption = document.getElementById('imgLightboxCaption');
    if (!lightbox || !pic || !img) return;
    pic.src = img.currentSrc || img.src;
    pic.alt = img.alt || '';
    const dims = img.naturalWidth ? `（原图 ${img.naturalWidth}×${img.naturalHeight}px）` : '';
    caption.textContent = (img.alt || '题目配图预览') + dims;
    lightbox.classList.remove('hidden');
  }

  function close() {
    const lightbox = document.getElementById('imgLightbox');
    const pic = document.getElementById('imgLightboxPic');
    if (!lightbox) return;
    lightbox.classList.add('hidden');
    if (pic) pic.removeAttribute('src');
  }

  function isOpen() {
    const lightbox = document.getElementById('imgLightbox');
    return Boolean(lightbox && !lightbox.classList.contains('hidden'));
  }

  function mount() {
    const container = document.getElementById('appModalsMount') || document.body;
    const div = document.createElement('div');
    div.innerHTML = `
      <div class="img-lightbox-backdrop hidden" id="imgLightbox" role="dialog" aria-modal="true" aria-label="图片放大预览">
        <div class="img-lightbox-dialog">
          <div class="img-lightbox-head">
            <span id="imgLightboxCaption">原图预览</span>
            <button class="modal-close-btn" id="closeImgLightboxBtn" title="关闭预览 (Esc)">✕ 关闭</button>
          </div>
          <img class="img-lightbox-pic" id="imgLightboxPic" alt="" />
        </div>
      </div>
    `;
    const lightbox = div.firstElementChild;
    container.appendChild(lightbox);

    document.getElementById('questionsContainer')?.addEventListener('click', (e) => {
      const img = e.target.closest('.pt-image-wrap img');
      if (img) open(img);
    });
    document.getElementById('closeImgLightboxBtn')?.addEventListener('click', close);
    lightbox.addEventListener('click', (e) => { if (e.target === lightbox) close(); });
  }

  app.modals.imgLightbox = { mount, open, close, isOpen, initAdaptiveImages };
})(window);
