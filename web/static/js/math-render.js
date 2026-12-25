(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.math = app.math || {};

  function replaceFracs(str, findBraceGroup) {
    let out = str, guard = 0;
    while (out.includes('\\frac{') && guard++ < 80) {
      const i = out.indexOf('\\frac{');
      const endNum = findBraceGroup(out, i + 5);
      if (endNum === -1 || out[endNum + 1] !== '{') break;
      const endDen = findBraceGroup(out, endNum + 1);
      if (endDen === -1) break;
      const num = out.slice(i + 6, endNum);
      const den = out.slice(endNum + 2, endDen);
      out = out.slice(0, i) + `<span class="frac"><span class="num">${num}</span><span class="den">${den}</span></span>` + out.slice(endDen + 1);
    }
    return out;
  }

  function replaceBraceCmd(str, cmdRe, wrapFn, findBraceGroup) {
    let out = str, guard = 0;
    while (guard++ < 40) {
      cmdRe.lastIndex = 0;
      const m = cmdRe.exec(out);
      if (!m) break;
      const openIdx = m.index + m[0].length - 1;
      const end = findBraceGroup(out, openIdx);
      if (end === -1) break;
      const inner = out.slice(openIdx + 1, end);
      out = out.slice(0, m.index) + wrapFn(inner) + out.slice(end + 1);
    }
    return out;
  }

  function replaceRoots(str, findBraceGroup) {
    let out = str, guard = 0;
    while (out.includes('\\sqrt') && guard++ < 64) {
      const i = out.indexOf('\\sqrt');
      let cur = i + 5;
      let idxHtml = '';
      if (out[cur] === '[') {
        const closeB = out.indexOf(']', cur + 1);
        if (closeB !== -1) {
          idxHtml = `<sup class="sqrt-idx">${out.slice(cur + 1, closeB)}</sup>`;
          cur = closeB + 1;
        }
      }
      while (out[cur] === ' ') cur++;
      if (out[cur] !== '{') break;
      const endBody = findBraceGroup(out, cur);
      if (endBody === -1) break;
      const body = out.slice(cur + 1, endBody);
      out = out.slice(0, i) + `<span class="sqrt-wrap">${idxHtml}<span class="sqrt-rad">√</span><span class="sqrt-body">${body}</span></span>` + out.slice(endBody + 1);
    }
    return out;
  }

  function replaceIntegrals(str, findBraceGroup) {
    const intMap = { '\\iint': '∬', '\\oint': '∮', '\\int': '∫' };
    let out = str, guard = 0;
    while (guard++ < 24) {
      const m = out.match(/\\(iint|oint|int)(?![A-Za-z])/);
      if (!m) break;
      const sym = intMap['\\' + m[1]] || '∫';
      let cur = m.index + m[0].length;
      let lo = '', hi = '';
      for (let pass = 0; pass < 2; pass++) {
        while (out[cur] === ' ') cur++;
        const ch = out[cur];
        if (ch !== '_' && ch !== '^') break;
        cur++;
        while (out[cur] === ' ') cur++;
        let val = '';
        if (out[cur] === '{') {
          const end = findBraceGroup(out, cur);
          if (end === -1) break;
          val = out.slice(cur + 1, end);
          cur = end + 1;
        } else if (cur < out.length) {
          val = out[cur];
          cur++;
        }
        if (ch === '_') lo = val;
        else hi = val;
      }
      const rep = (lo || hi)
        ? `<span class="math-int"><span class="int-sym">${sym}</span><span class="int-limits"><span class="int-hi">${hi || '&nbsp;'}</span><span class="int-lo">${lo || '&nbsp;'}</span></span></span>`
        : `<span class="int-sym">${sym}</span>`;
      out = out.slice(0, m.index) + rep + out.slice(cur);
    }
    return out;
  }

  function replaceScripts(str, findBraceGroup) {
    let out = str, guard = 0;
    while (guard++ < 40) {
      const m = out.match(/([\^_])\{/);
      if (!m) break;
      const idx = m.index;
      const tag = m[1] === '^' ? 'sup' : 'sub';
      const end = findBraceGroup(out, idx + 1);
      if (end === -1) break;
      const inner = out.slice(idx + 2, end);
      out = out.slice(0, idx) + `<${tag}>${inner}</${tag}>` + out.slice(end + 1);
    }
    return out
      .replace(/\^(@@TT\d+@@)/g, '<sup>$1</sup>')
      .replace(/_(@@TT\d+@@)/g, '<sub>$1</sub>')
      .replace(/\^([A-Za-z0-9°+\-αβγδεθλμπσωΓΔΠΣΦΨΩ∞⊖†])/g, '<sup>$1</sup>')
      .replace(/_([A-Za-z0-9αβγδεθλμπσωΓΔΠΣΦΨΩ∞⊖†])/g, '<sub>$1</sub>');
  }

  function renderMatricesAndArrays(str) {
    let s = str.replace(/\\begin\{(pmatrix|bmatrix|vmatrix|matrix)\}([\s\S]*?)\\end\{\1\}/g, (_, env, body) => {
      const rows = body.split(/\\\\|\\(?=\s|$)/).map(r => r.trim()).filter(Boolean);
      const gridRows = rows.map(r => r.split(/&amp;/).map(c => c.trim()));
      const cols = Math.max(1, ...gridRows.map(r => r.length));
      const cellsHtml = gridRows.map(r => {
        const padded = [...r];
        while (padded.length < cols) padded.push('');
        return padded.map(c => `<span>${c}</span>`).join('');
      }).join('');
      return `<span class="matrix-wrap ${env}"><span class="matrix-grid" style="grid-template-columns:repeat(${cols},auto);">${cellsHtml}</span></span>`;
    });

    let arrayGuard = 0;
    const arrayRe = /\\begin\{array\}\{([^}]*)\}((?:(?!\\begin\{array\})[\s\S])*?)\\end\{array\}/;
    while (arrayGuard++ < 15 && arrayRe.test(s)) {
      s = s.replace(arrayRe, (_, colSpec, body) => {
        const rows = body.split(/\\\\|\\(?=\s|$)/).map(r => r.trim()).filter(Boolean);
        const gridRows = rows.map(r => r.split(/&amp;/).map(c => c.trim()));
        const cols = Math.max(1, ...gridRows.map(r => r.length));
        const barAfter = new Set();
        let colIdx = -1;
        for (const ch of colSpec) {
          if (ch === '|' && colIdx >= 0) barAfter.add(colIdx);
          else if (/[lcr]/i.test(ch)) colIdx++;
        }
        const cellsHtml = gridRows.map(r => {
          const padded = [...r];
          while (padded.length < cols) padded.push('');
          return padded.map((c, idx) => {
            const st = barAfter.has(idx) ? ' style="border-right:1px solid currentColor;padding-right:8px;"' : '';
            return `<span${st}>${c}</span>`;
          }).join('');
        }).join('');
        return `<span class="matrix-wrap matrix" style="display:inline-flex;align-items:center;vertical-align:middle;"><span class="matrix-grid" style="grid-template-columns:repeat(${cols},auto);column-gap:10px;">${cellsHtml}</span></span>`;
      });
    }
    return s;
  }

  /** 将 LaTeX 数学表达式渲染为离线可显示的 HTML */
  function renderLatexExpr(tex) {
    const { escapeHtml } = app.utils;
    const { replaceGreekAndConsts, replaceMathSymbols, findBraceGroup } = app.math.symbols;
    let s = escapeHtml(tex).replace(/\\\$/g, '@@DOLLAR@@');
    const textTokens = [];
    const pushTextTok = (html) => {
      const idx = textTokens.length;
      textTokens.push(html);
      return `@@TT${idx}@@`;
    };

    s = s.replace(/\\text\{((?:[^{}]|\{[^{}]*\})+)\}/g, (_, inner) => {
      const cleanInner = inner.replace(/\\([%{}])/g, '$1').replace(/\\,/g, '&thinsp;').replace(/@@DOLLAR@@/g, '$');
      return pushTextTok(`<span class="math-text" style="font-style:normal;font-family:inherit;">${cleanInner}</span>`);
    });
    s = s.replace(/\\underline\{\s*(?:\\hspace\{[^{}]*\}|\\quad|\\qquad)\s*\}/g, () =>
      pushTextTok('<span style="display:inline-block;min-width:2.8em;border-bottom:1.5px solid currentColor;margin:0 2px;vertical-align:baseline;">&nbsp;</span>')
    );
    s = s.replace(/\\hspace\{[^{}]*\}/g, '&emsp;')
      .replace(/\\mathbf\{((?:[^{}]|\{[^{}]*\})+)\}/g, '<b>$1</b>')
      .replace(/\\mathbb\{([A-Za-z]+)\}/g, '<b style="font-style:normal;">$1</b>')
      .replace(/\\(?:overrightarrow|vec)\{((?:[^{}]|\{[^{}]*\})+)\}/g, (_, inner) =>
        `<span class="math-vec"><span class="math-vec-arrow">→</span><span>${inner}</span></span>`
      )
      .replace(/\\vec\s+([A-Za-z0-9])/g, (_, inner) =>
        `<span class="math-vec"><span class="math-vec-arrow">→</span><span>${inner}</span></span>`
      )
      .replace(/\\(sin|cos|tan|sec|csc|cot|det|log|ln|min|max|lim)(?![A-Za-z])/g, (_, fn) =>
        pushTextTok(`<span class="math-fn" style="font-style:normal;">${fn}</span>`)
      )
      .replace(/\\begin\{cases\}([\s\S]*?)\\end\{cases\}/g, (_, body) => {
        const rows = body.split(/\\\\/).map(r => r.replace(/&amp;/g, '&emsp;').trim()).filter(Boolean);
        return `<span class="cases-wrap"><span class="cases-brace">{</span><span class="cases-rows">${rows.map(r => `<span>${r}</span>`).join('')}</span></span>`;
      });

    // Replace nested \begin{aligned|align*|gathered} inside-out!
    {
      const envRe = /\\begin\{(aligned|align\*?|gathered)\}((?:(?!\\begin\{(?:aligned|align\*?|gathered)\})[\s\S])*?)\\end\{\1\}/;
      let envGuard = 0;
      while (envGuard++ < 30 && envRe.test(s)) {
        s = s.replace(envRe, (_, _env, body) => {
          const rows = body.split(/\\\\|\\(?=\s|$)/).map(r => r.trim()).filter(Boolean);
          const hasAmp = rows.some(r => r.includes('&amp;'));
          if (hasAmp) {
            const cells = rows.map(r => {
              const idx = r.indexOf('&amp;');
              if (idx === -1) return `<span class="ma-l">${r}</span><span class="ma-r"></span>`;
              const lhs = r.slice(0, idx).trim();
              const rhs = r.slice(idx + 5).replace(/&amp;/g, '').trim();
              return `<span class="ma-l">${lhs}</span><span class="ma-r">${rhs}</span>`;
            }).join('');
            return `<span class="math-aligned-grid">${cells}</span>`;
          }
          return `<span class="math-aligned">${rows.map(r => `<span>${r}</span>`).join('')}</span>`;
        });
      }
    }

    s = replaceFracs(s, findBraceGroup);
    s = replaceRoots(s, findBraceGroup);
    s = replaceBraceCmd(s, /\\overset\{\\frown\}\{/g, (inner) => `<span class="math-arc">${inner}</span>`, findBraceGroup);
    s = replaceBraceCmd(s, /\\(?:bar|overline)\{/g, (inner) => `<span class="math-bar">${inner}</span>`, findBraceGroup);
    s = s.replace(/\\bar\s+([A-Za-z0-9])/g, '<span class="math-bar">$1</span>');
    s = replaceBraceCmd(s, /\\dot\{/g, (inner) => `<span class="math-dot">${inner}\u0307</span>`, findBraceGroup);
    s = s.replace(/\\dot\s+([A-Za-z0-9])/g, '<span class="math-dot">$1\u0307</span>');
    s = replaceBraceCmd(s, /\\ddot\{/g, (inner) => `<span class="math-dot">${inner}\u0308</span>`, findBraceGroup);
    s = replaceBraceCmd(s, /\\(?:widehat|hat)\{/g, (inner) => `<span class="math-arc">${inner}</span>`, findBraceGroup);
    // Double underline (\underline{\underline{...}}) with crisp double border-bottom (arbitrary nesting!)
    s = replaceBraceCmd(s, /\\underline\{/g, (inner) => {
      const trimmed = inner.trim();
      if (trimmed.startsWith('\\underline{') && findBraceGroup(trimmed, 10) === trimmed.length - 1) {
        return `<span class="math-dline">${trimmed.slice(11, -1)}</span>`;
      }
      return `<span class="math-uline">${inner}</span>`;
    }, findBraceGroup);

    s = replaceGreekAndConsts(s);
    s = replaceIntegrals(s, findBraceGroup);
    s = s.replace(/\^\{\s*\\circ\s*\}/g, '°').replace(/\^\\circ/g, '°');
    s = replaceScripts(s, findBraceGroup);
    s = renderMatricesAndArrays(s);

    s = s.replace(/\\(?:displaystyle|textstyle)\s*/g, '')
      .replace(/\\left(?![A-Za-z])\s*/g, '')
      .replace(/\\right(?![A-Za-z])\s*/g, '')
      .replace(/\\%/g, '%')
      .replace(/\\xrightarrow\{([^{}]*)\}/g, ' →($1) ')
      .replace(/\\not\s*&gt;/g, ' ≯ ')
      .replace(/\\not\s*&lt;/g, ' ≮ ')
      .replace(/\\not\s*=/g, ' ≠ ')
      .replace(/\\neq?(?![A-Za-z])/g, ' ≠ ')
      .replace(/\\leq?(?![A-Za-z])/g, ' ≤ ')
      .replace(/\\geq?(?![A-Za-z])/g, ' ≥ ');
    s = replaceGreekAndConsts(s);
    s = replaceMathSymbols(s)
      .replace(/\\quad(?![A-Za-z])/g, '&emsp;')
      .replace(/\\[,;: ]/g, '&thinsp;')
      .replace(/\\\{/g, '{')
      .replace(/\\\}/g, '}');

    s = s.replace(/\\mathrm\{((?:[^{}]|\{[^{}]*\})+)\}/g, (_, inner) => {
      const cleanInner = inner.replace(/\\([%{}])/g, '$1').replace(/\\,/g, '&thinsp;').replace(/@@DOLLAR@@/g, '$');
      return pushTextTok(`<span class="math-text" style="font-style:normal;">${cleanInner}</span>`);
    });

    s = s.split(/(<[^>]+>|&[A-Za-z0-9#]+;|@@TT\d+@@|@@DOLLAR@@)/).map(part => {
      if (!part || part.startsWith('<') || part.startsWith('&') || part.startsWith('@@TT') || part === '@@DOLLAR@@') return part;
      return part.replace(/([A-Za-z]+)|(=)/g, (_, v) =>
        v ? `<span class="math-var">${v}</span>` : '<span class="math-op">=</span>'
      );
    }).join('');

    s = s.replace(/@@TT(\d+)@@/g, (_, idx) => textTokens[Number(idx)] || '').replace(/@@DOLLAR@@/g, '$');
    return `<span class="math-inline">${s}</span>`;
  }

  /** 安全识别文本中的 $...$ 数学公式（避免货币符号 $500 误识别） */
  function renderTextWithLatex(text) {
    const { escapeHtml } = app.utils;
    const str = String(text).replace(/\\\$/g, '@@DOLLAR@@');
    let out = '';
    let i = 0;
    const escapePlain = (seg) => escapeHtml(seg).replace(/\\,/g, '&thinsp;').replace(/@@DOLLAR@@/g, '$');
    while (i < str.length) {
      const start = str.indexOf('$', i);
      if (start === -1) { out += escapePlain(str.slice(i)); break; }
      out += escapePlain(str.slice(i, start));
      const close = str.indexOf('$', start + 1);
      if (close === -1) { out += '$'; i = start + 1; continue; }
      const inner = str.slice(start + 1, close);
      const afterChar = str[close + 1] || '';
      const stripped = inner.replace(/\\(?:text|mathrm)\{(?:[^{}]|\{[^{}]*\})*\}/g, '').replace(/\\[A-Za-z]+/g, '');
      const hasMathSyntax = /[\\=^_{}]/.test(inner);
      const hasPlainEnglishWord = !hasMathSyntax && /[a-z]{3,}/.test(stripped);
      const hasChinese = !hasMathSyntax && /[\u4e00-\u9fff\uff0c\u3002\uff1b\uff1a]/.test(stripped);
      const isCurrencyNext = /^\d/.test(afterChar) && inner.includes(' ');
      if (!inner.trim() || inner.includes('\n') || hasPlainEnglishWord || hasChinese || isCurrencyNext) {
        out += '$';
        i = start + 1;
      } else {
        out += renderLatexExpr(inner);
        i = close + 1;
      }
    }
    return out;
  }

  app.math.renderLatexExpr = renderLatexExpr;
  app.math.renderTextWithLatex = renderTextWithLatex;
})(window);
