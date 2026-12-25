(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  const bookCache = new Map();

  async function requestJSON(url) {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' }
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload || payload.ok === false) {
      const msg = payload?.error || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return payload;
  }

  async function fetchTaxonomy() {
    return requestJSON('/api/v1/taxonomy');
  }

  async function fetchBookQuestions(bookId) {
    if (bookCache.has(bookId)) {
      return bookCache.get(bookId);
    }
    const url = `/api/v1/books/${encodeURIComponent(bookId)}/questions`;
    const payload = await requestJSON(url);
    bookCache.set(bookId, payload);
    return payload;
  }

  app.api = {
    fetchTaxonomy,
    fetchBookQuestions
  };
})(window);
