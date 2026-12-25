(function (global) {
  const app = global.TikuApp = global.TikuApp || {};

  function getQuestionMapping(sec, q) {
    const taxSys = app.state.taxSys;
    const mapped = taxSys?.questionMappings?.[`${sec.id}::Q${q.num}`] || null;
    if (mapped) return mapped;
    const inlineTag = q.data?.exercise?.tag?.[0];
    if (!inlineTag) return null;
    return {
      subject_id: inlineTag.subject_id,
      chapter_id: Array.isArray(inlineTag.chapter_id) ? inlineTag.chapter_id[0] : inlineTag.chapter_id
    };
  }

  function buildQuestionBodyParts(d, ansInitiallyVisible, layout) {
    const { escapeHtml } = app.utils;
    const { renderLatexExpr, renderTextWithLatex } = app.math;
    const { renderPortableText } = app.richText;
    const ex = d.exercise || {};
    const items = ex.item_list || [];
    const type = d.type;
    const lay = layout || {};

    function renderOptionsList(options, isMulti = false) {
      if (!Array.isArray(options) || options.length === 0) return '';
      const colsCls = lay.optionCols === 4 ? ' cols-4' : (lay.optionCols === 2 ? ' cols-2' : '');
      return `<div class="mc-options${colsCls}">` + options.map(opt => {
        const rightCls = ansInitiallyVisible && opt.is_right ? 'is-right' : '';
        const body = renderPortableText(opt.text);
        if (isMulti) {
          return `<div class="mc-opt is-multi ${rightCls}" data-is-right="${Boolean(opt.is_right)}"><span class="mc-check">☐</span><div class="mc-opt-body">${body}</div></div>`;
        }
        return `<div class="mc-opt ${rightCls}" data-is-right="${Boolean(opt.is_right)}">${body}</div>`;
      }).join('') + `</div>`;
    }

    function renderStemWithLayout(rawStem, trailingHtml = '') {
      const blocks = Array.isArray(rawStem) ? rawStem : [];
      const ptOpts = {
        figureLayout: lay.figureLayout || '',
        imageWidthsPt: lay.imageWidthsPt || null,
      };
      if (lay.mode === 'figure-right') {
        const figBlocks = blocks.filter(b => b && b._type === 'image');
        const txtBlocks = blocks.filter(b => !(b && b._type === 'image'));
        if (figBlocks.length > 0 && txtBlocks.length > 0) {
          const pct = Math.max(24, Math.min(48, Number(lay.figWidthPct) || 34));
          const figHtml = renderPortableText(figBlocks, 1, ptOpts);
          const txtHtml = `<div class="pt-content">${renderPortableText(txtBlocks)}</div>`;
          const scopeAll = lay.figScope !== 'stem';
          if (scopeAll && trailingHtml) {
            return `<div class="q-layout-fig-right" style="--fig-w:${pct}%;">
              <div class="q-body-left">${txtHtml}${trailingHtml}</div>
              <div class="q-body-right">${figHtml}</div>
            </div>`;
          }
          return `<div class="q-layout-fig-right" style="--fig-w:${pct}%;">
            <div class="q-body-left">${txtHtml}</div>
            <div class="q-body-right">${figHtml}</div>
          </div>${trailingHtml}`;
        }
      }
      return `<div class="pt-content">${renderPortableText(blocks, 1, ptOpts)}</div>${trailingHtml}`;
    }

    function renderBlanksAns(blanks, prefixHtml = '') {
      return (blanks || []).map((b, i) => {
        const ansStr = String(b.answer ?? (Array.isArray(b.accepted_answers) ? b.accepted_answers.join(' / ') : ''));
        const renderedAns = (!ansStr.includes('$') && /[\\^_{}]/.test(ansStr))
          ? renderLatexExpr(ansStr)
          : renderTextWithLatex(ansStr);
        const lead = i === 0 ? prefixHtml : '';
        return `<div class="blank-ans-row">${lead}<span class="blank-ans-name">${escapeHtml(b.name || `空${b.sort || ''}`)}:</span>${renderedAns}</div>`;
      }).join('');
    }

    function renderAudioBox() {
      const audioUrl = d.audio_url || ex.audio_url || d.attribute?.audio_url || ex.attribute?.audio_url;
      const audioLabel = d.attribute?.audio_label || ex.attribute?.audio_label || '听力音频 (Audio Stimulus)';
      if (!audioUrl && !d.attribute?.audio_label && !['listening', 'listening_cloze_fill', 'group_listening'].includes(type)) return '';
      return `<div class="audio-stimulus-box">
        <span class="audio-badge">🎧 ${escapeHtml(audioLabel)}</span>
        ${audioUrl ? `<audio controls preload="none" src="${escapeHtml(audioUrl)}"></audio>` : '<span style="font-size:12.5px;color:#0369a1;">[音频资源占位 · 上传 MCP 后绑定实音频]</span>'}
      </div>`;
    }

    function renderWordBank() {
      const bank = d.attribute?.word_bank || ex.attribute?.word_bank || items[0]?.attribute?.word_bank;
      if (!Array.isArray(bank) || bank.length === 0) return '';
      return `<div class="word-bank-box">${bank.map(w => `<span class="word-bank-chip">${escapeHtml(w)}</span>`).join('')}</div>`;
    }

    function extractItemAns(it, idx, showPrefix) {
      const prefix = showPrefix ? `<strong>(${it.num ? `Q${it.num}` : (it.sort || idx + 1)}) </strong>` : '';
      if (Array.isArray(it.options) && it.options.some(o => o.is_right)) {
        return `<div class="blank-ans-row">${prefix}${it.options.filter(o => o.is_right).map(o => renderPortableText(o.text)).join('')}</div>`;
      }
      if (Array.isArray(it.blanks) && it.blanks.length > 0) {
        return renderBlanksAns(it.blanks, prefix);
      }
      return `<div class="blank-ans-row">${prefix}${renderPortableText(it.answer)}</div>`;
    }

    let stemHtml = '', ansHtml = '', expHtml = '';

    if (type === 'single_choice' || type === 'multiple_choice' || type === 'single_choice_dropdown') {
      const item = items[0] || {};
      const isMulti = type === 'multiple_choice';
      const optPart = (type === 'single_choice_dropdown' ? `<div style="margin:6px 0;"><span class="dropdown-pill">▾ 请从下列选项中选择</span></div>` : '') +
        renderOptionsList(item.options, isMulti);
      stemHtml = renderStemWithLayout(item.text?.length ? item.text : d.content, optPart);
      ansHtml = (item.options || []).filter(o => o.is_right).map(o => renderPortableText(o.text)).join('');
      expHtml = renderPortableText(item.analysis);
    } else if (type === 'fill_blank') {
      const item = items[0] || {};
      stemHtml = `<div class="pt-content">${renderPortableText(d.content)}</div>`;
      ansHtml = renderBlanksAns(item.blanks);
      expHtml = renderPortableText(item.analysis);
    } else if (type === 'writing' || type === 'group_writing') {
      const item = items[0] || {};
      stemHtml = `<div class="reading-material-box"><div class="reading-material-label">写作任务 (Writing Prompt)</div><div class="pt-content">${renderPortableText(d.content?.length ? d.content : item.text)}</div></div>` +
        `<div class="writing-area-box">✍️ 作文作答区（建议字数：${escapeHtml(String(d.attribute?.word_limit || ex.attribute?.word_limit || '按题干要求'))}）</div>`;
      ansHtml = items.map((it, idx) => extractItemAns(it, idx, items.length > 1)).join('');
      expHtml = items.map(it => renderPortableText(it.analysis)).join('');
    } else if (type === 'speaking') {
      stemHtml = renderAudioBox() +
        (Array.isArray(d.content) && d.content.length ? `<div class="reading-material-box"><div class="reading-material-label">口语材料 / 提示 (Speaking Prompt)</div><div class="pt-content">${renderPortableText(d.content)}</div></div>` : '') +
        `<div class="sub-items-list">` + items.map((it, idx) =>
          `<div class="speaking-prompt-card"><div class="sub-item-head"><span class="sub-item-num">Part ${it.sort || idx + 1}</span><span class="sub-item-type">${escapeHtml(it.type_code || 'speaking')}</span></div><div class="pt-content">${renderPortableText(it.text)}</div></div>`
        ).join('') + `</div>`;
      ansHtml = items.map((it, idx) => extractItemAns(it, idx, items.length > 1)).join('');
      expHtml = items.map(it => renderPortableText(it.analysis)).join('');
    } else if (['reading', 'group_reading', 'sat_reading', 'listening', 'group_listening', 'cloze_fill', 'close_fill_drag', 'listening_cloze_fill'].includes(type)) {
      const matLabelMap = {
        reading: '阅读材料 (Reading Passage)',
        group_reading: '雅思阅读文章 (IELTS Reading Passage)',
        sat_reading: 'SAT 阅读材料 (SAT Passage)',
        listening: '听力材料与说明 (Listening Context)',
        group_listening: '雅思听力情境 (IELTS Listening)',
        cloze_fill: '完型填空短文 (Cloze Passage)',
        close_fill_drag: '完形拖拽短文 (Drag & Drop Cloze)',
        listening_cloze_fill: '听力完形填空 (Listening Cloze)'
      };
      stemHtml = renderAudioBox() +
        (Array.isArray(d.content) && d.content.length
          ? `<div class="reading-material-box"><div class="reading-material-label">${matLabelMap[type] || '材料'}</div><div class="pt-content">${renderPortableText(d.content)}</div></div>`
          : '') +
        renderWordBank();

      const visibleSubItems = items.filter(it =>
        (Array.isArray(it.text) && it.text.length > 0) || (Array.isArray(it.options) && it.options.length > 0)
      );
      if (visibleSubItems.length > 0) {
        stemHtml += `<div class="sub-items-list">` + visibleSubItems.map((it, idx) => {
          const numStr = it.num ? `Q${it.num}` : `(${it.sort || idx + 1})`;
          const subType = it.type_code ? `<span class="sub-item-type">${escapeHtml(it.type_code)}</span>` : '';
          const isMulti = it.type_code === 'multiple_choice' || it.type_code === 'multiple_choice_group';
          let h = `<div class="sub-item-card">`;
          h += `<div class="sub-item-head"><span class="sub-item-num">${escapeHtml(numStr)}</span>${subType}</div>`;
          if (Array.isArray(it.text) && it.text.length > 0) {
            h += `<div class="pt-content">${renderPortableText(it.text)}</div>`;
          }
          h += renderOptionsList(it.options, isMulti);
          h += `</div>`;
          return h;
        }).join('') + `</div>`;
      }
      ansHtml = items.map((it, idx) => extractItemAns(it, idx, items.length > 1)).join('');
      expHtml = items.map((it, idx) => {
        const prefix = items.length > 1 ? `<strong>(${it.num ? `Q${it.num}` : (it.sort || idx + 1)}) </strong>` : '';
        return `<div class="blank-ans-row">${prefix}${renderPortableText(it.analysis)}</div>`;
      }).join('');
    } else {
      if (items.length === 1 && (!items[0].text || items[0].text.length === 0)) {
        stemHtml = renderStemWithLayout(d.content);
        ansHtml = renderPortableText(items[0].answer);
        expHtml = renderPortableText(items[0].analysis);
      } else if (items.length === 1 && (!d.content || d.content.length === 0)) {
        stemHtml = renderStemWithLayout(items[0].text);
        ansHtml = renderPortableText(items[0].answer);
        expHtml = renderPortableText(items[0].analysis);
      } else {
        stemHtml = `<div class="pt-content">${renderPortableText(d.content)}</div>`;
        stemHtml += `<div class="sub-items-grid">` + items.map(it =>
          `<div class="pt-content">${renderPortableText(it.text)}</div>`
        ).join('') + `</div>`;
        ansHtml = items.map(it => renderPortableText(it.answer)).join('');
        expHtml = items.map(it => renderPortableText(it.analysis)).join('');
      }
    }
    return { stemHtml, ansHtml, expHtml };
  }

  function renderMcpMetaRow(sec, q, seq) {
    const m = getQuestionMapping(sec, q);
    const { escapeHtml } = app.utils;
    const { taxMaps } = app;
    const subj = m ? taxMaps.subj.get(String(m.subject_id)) : null;
    const grpId = m ? (m.chapter_group_id ?? m.group_id) : null;
    const grp = grpId != null ? taxMaps.group.get(String(grpId)) : null;

    const chapLabel = (Array.isArray(sec.chapterPath) && sec.chapterPath.length > 0)
      ? sec.chapterPath.join(' / ')
      : (grp ? (grp.shortName || grp.name) : '');
    const effectiveSeq = (typeof seq === 'number' && seq > 0)
      ? seq
      : (typeof m?.question_seq === 'number' && m.question_seq > 0
        ? m.question_seq
        : (typeof q?.seq === 'number' && q.seq > 0
          ? q.seq
          : (Array.isArray(sec?.questions) ? sec.questions.indexOf(q) + 1 : 0)));
    const seqLabel = (typeof m?.question_seq_label === 'string' && m.question_seq_label)
      ? m.question_seq_label
      : (typeof q?.seq_label === 'string' && q.seq_label
        ? q.seq_label
        : (effectiveSeq > 0 ? `第${effectiveSeq}题` : ''));

    if (!subj && !chapLabel && !seqLabel) return '';

    return `
      <div class="q-tax-row">
        ${subj ? `<span class="tax-pill tax-subj">学科: ${escapeHtml(subj.name)}</span>` : ''}
        ${chapLabel ? `<span class="tax-pill tax-chap">章节: ${escapeHtml(chapLabel)}</span>` : ''}
        ${seqLabel ? `<span class="tax-pill tax-seq">题目序号: ${escapeHtml(seqLabel)}</span>` : ''}
      </div>`;
  }

  function renderQuestionCard(sec, q, seq) {
    const { escapeHtml } = app.utils;
    const { showAllAns, showAllExp } = app.state;
    const d = q.data;
    const qKey = `${sec.id}-${q.num}`;
    const typeBadge = `<span class="tag tag-type">${escapeHtml(d.type)}</span>`;
    const { stemHtml, ansHtml, expHtml } = buildQuestionBodyParts(d, showAllAns, q.layout);
    const hasAns = Boolean((ansHtml && ansHtml.replace(/<[^>]*>/g, '').trim()) || /<img\b/i.test(ansHtml));
    const hasExp = Boolean((expHtml && expHtml.replace(/<[^>]*>/g, '').trim()) || /<img\b/i.test(expHtml));

    return `
      <article class="q-card" id="q-${escapeHtml(qKey)}">
        <div class="q-top">
          <div class="q-num-wrap">
            <span class="q-num">Q${escapeHtml(q.num)}</span>
            ${typeBadge}
          </div>
          <div class="q-actions">
            ${hasAns ? `<button class="mini-btn ${showAllAns ? 'on-ans' : ''}" data-toggle="ans" data-target="ans-${escapeHtml(qKey)}">答案</button>` : ''}
            ${hasExp ? `<button class="mini-btn ${showAllExp ? 'on-exp' : ''}" data-toggle="exp" data-target="exp-${escapeHtml(qKey)}">解析</button>` : ''}
            <button class="mini-btn" data-toggle="json" data-target="json-${escapeHtml(qKey)}">系统 JSON</button>
          </div>
        </div>
        ${renderMcpMetaRow(sec, q, seq)}
        ${stemHtml}
        ${hasAns ? `<div class="q-box ans-box ${showAllAns ? '' : 'hidden'}" id="ans-${escapeHtml(qKey)}"><span class="box-label">参考答案 (Answer)</span><div>${ansHtml}</div></div>` : ''}
        ${hasExp ? `<div class="q-box exp-box ${showAllExp ? '' : 'hidden'}" id="exp-${escapeHtml(qKey)}"><span class="box-label">详细解析 (Analysis)</span><div>${expHtml}</div></div>` : ''}
        <div class="q-box json-box hidden" id="json-${escapeHtml(qKey)}">${escapeHtml(JSON.stringify({ data: d }, null, 2))}</div>
      </article>`;
  }

  function bindMiniButtons(root) {
    root.querySelectorAll('.mini-btn[data-toggle]').forEach(btn => {
      if (btn.dataset.bound === '1') return;
      btn.dataset.bound = '1';
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.target);
        if (!target) return;
        const type = btn.dataset.toggle;
        const isHidden = target.classList.toggle('hidden');
        if (type === 'ans') {
          btn.classList.toggle('on-ans', !isHidden);
          const card = btn.closest('.q-card');
          if (card) card.querySelectorAll('.mc-opt[data-is-right="true"]').forEach(o => o.classList.toggle('is-right', !isHidden));
        }
        if (type === 'exp') btn.classList.toggle('on-exp', !isHidden);
        if (type === 'json') btn.classList.toggle('on-json', !isHidden);
      });
    });
  }

  app.card = {
    getQuestionMapping,
    renderQuestionCard,
    bindMiniButtons
  };
})(window);
