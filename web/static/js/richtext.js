(function (global) {
  const app = global.TikuApp = global.TikuApp || {};

  function getPlainBlockText(b) {
    if (!b || b._type !== 'block' || !Array.isArray(b.children)) return '';
    if (!b.children.every(c => c._type === 'span' || c._type === 'latexFormula')) return '';
    return b.children.map(c => (c._type === 'latexFormula' ? `$${c.latex || ''}$` : (c.text || ''))).join('').trim();
  }

  function renderBlockChildren(children, nextBlankNum) {
    const { escapeHtml } = app.utils;
    const { renderLatexExpr, renderTextWithLatex } = app.math;
    return (children || []).map(child => {
      if (child._type === 'normalBlank') {
        return `<span class="blank-pill">[填空 ${nextBlankNum()}]</span>`;
      }
      if (child._type === 'dropdownBlank') {
        return `<span class="dropdown-pill">▾ ${escapeHtml(child.label || `空 ${nextBlankNum()}`)}</span>`;
      }
      if (child._type === 'insertMarker') {
        return `<span class="insert-marker">[■ ${escapeHtml(child.label || '')}]</span>`;
      }
      if (child._type === 'latexFormula') {
        const texHtml = renderLatexExpr(child.latex || '');
        return child.displayMode === 'block' ? `<div class="math-block">${texHtml}</div>` : texHtml;
      }
      if (child._type === 'span') {
        let h = renderTextWithLatex(child.text || '');
        const marks = Array.isArray(child.marks) ? child.marks : [];
        if (marks.includes('underline') || marks.includes('u')) h = `<u>${h}</u>`;
        if (marks.includes('em')) h = `<em>${h}</em>`;
        if (marks.includes('strong')) h = `<strong>${h}</strong>`;
        return h;
      }
      return '';
    }).join('');
  }

  function imageWidthStyle(opts, imgIdx) {
    if (!opts || !Array.isArray(opts.imageWidthsPt)) return '';
    const wPt = opts.imageWidthsPt[imgIdx];
    if (!wPt || wPt <= 0) return '';
    // Scale Word pt (72 dpi) gently to crisp screen px (~1.42x) clamped for readability
    const targetPx = Math.max(76, Math.min(560, Math.round(wPt * 1.42)));
    return ` style="max-width:min(100%, ${targetPx}px);"`;
  }

  function classifyBlockIndent(rawTxt) {
    if (/^\([a-h]\)\s+/i.test(rawTxt)) return ' sub-part-line';
    if (/^\((?:i|ii|iii|iv|v|vi)\)\s+/i.test(rawTxt)) return ' sub-roman-line';
    if (/^(?:I|II|III|IV)\.\s+/.test(rawTxt)) return ' stmt-roman-line';
    return '';
  }

  /**
   * 按系统 PortableText 规范将结构化内容渲染为 HTML
   * opts (optional): { figureLayout: 'row'|'grid-2'|'stack', imageWidthsPt: number[], imgOffset: number }
   */
  function renderPortableText(blocks, blankIndexStart = 1, opts = null) {
    if (!Array.isArray(blocks) || blocks.length === 0) return '';
    const { escapeHtml } = app.utils;
    const { renderLatexExpr, renderTextWithLatex } = app.math;
    const figLayout = opts?.figureLayout || '';
    let imgCounter = opts?.imgOffset || 0;

    let blankIdx = blankIndexStart;
    const nextBlankNum = () => blankIdx++;
    const out = [];
    let i = 0;

    while (i < blocks.length) {
      const block = blocks[i];
      const rowTxt = getPlainBlockText(block);

      if (rowTxt.startsWith('|') && rowTxt.endsWith('|') && rowTxt.split('|').length >= 3) {
        const tableRows = [];
        let j = i;
        while (j < blocks.length) {
          const rt = getPlainBlockText(blocks[j]);
          if (rt.startsWith('|') && rt.endsWith('|') && rt.split('|').length >= 3) {
            tableRows.push(rt);
            j++;
          } else {
            break;
          }
        }
        if (tableRows.length >= 2) {
          const trs = tableRows
            .filter(r => !/^\|[\s:-]+(\|[\s:-]+)+\|$/.test(r))
            .map(r => `<tr>${r.slice(1, -1).split('|').map(c => `<td>${renderTextWithLatex(c.trim())}</td>`).join('')}</tr>`)
            .join('');
          out.push(`<table class="pt-table"><tbody>${trs}</tbody></table>`);
          i = j;
          continue;
        }
      }

      if (block._type === 'block' && block.style === 'blockquote') {
        const boxHtml = [];
        let j = i;
        while (j < blocks.length && blocks[j]._type === 'block' && blocks[j].style === 'blockquote') {
          boxHtml.push(`<div class="pt-block">${renderBlockChildren(blocks[j].children, nextBlankNum)}</div>`);
          j++;
        }
        out.push(`<div class="chist-source-box">${boxHtml.join('')}</div>`);
        i = j;
        continue;
      }

      // Group consecutive image blocks into row / 2x2 grid when layout requests it
      if (block._type === 'image' && (figLayout === 'row' || figLayout === 'grid-2')) {
        const run = [];
        let j = i;
        while (j < blocks.length && blocks[j]._type === 'image') {
          run.push(blocks[j]);
          j++;
        }
        if (run.length >= 2) {
          const cls = figLayout === 'grid-2' ? 'pt-image-grid-2' : 'pt-image-row';
          const itemsHtml = run.map(im => {
            const st = imageWidthStyle(opts, imgCounter++);
            return `<div class="pt-image-cell"><img src="${escapeHtml(im.src)}" alt="${escapeHtml(im.alt || '')}" title="点击查看大图" loading="lazy"${st}></div>`;
          }).join('');
          out.push(`<div class="${cls}">${itemsHtml}</div>`);
          i = j;
          continue;
        }
      }

      if (block._type === 'image') {
        const st = imageWidthStyle(opts, imgCounter++);
        out.push(`<div class="pt-image-wrap"><img src="${escapeHtml(block.src)}" alt="${escapeHtml(block.alt || '')}" title="点击查看大图" loading="lazy"${st}></div>`);
      } else if (block._type === 'latexFormula') {
        const texHtml = renderLatexExpr(block.latex || '');
        out.push(`<div class="pt-block${block.displayMode === 'block' ? ' math-block' : ''}">${texHtml}</div>`);
      } else if (block._type === 'block') {
        const baseCls = block.style === 'sourceHeader'
          ? 'pt-block chist-source-title'
          : (block.style === 'citation' ? 'pt-block chist-source-cite' : 'pt-block');
        const indentCls = block.style === 'normal' || !block.style ? classifyBlockIndent(rowTxt) : '';
        out.push(`<div class="${baseCls}${indentCls}">${renderBlockChildren(block.children, nextBlankNum)}</div>`);
      }
      i++;
    }
    return out.join('');
  }

  app.richText = { renderPortableText };
})(window);
