(function (global) {
  const app = global.TikuApp = global.TikuApp || {};
  app.math = app.math || {};

  const GREEK_AND_CONST_MAP = [
    ['alpha', 'α'], ['beta', 'β'], ['gamma', 'γ'], ['delta', 'δ'],
    ['varepsilon', 'ε'], ['theta', 'θ'], ['lambda', 'λ'], ['mu', 'μ'],
    ['nu', 'ν'], ['pi', 'π'], ['sigma', 'σ'], ['phi', 'ϕ'], ['omega', 'ω'],
    ['Gamma', 'Γ'], ['Delta', 'Δ'], ['Pi', 'Π'], ['Sigma', 'Σ'],
    ['Phi', 'Φ'], ['Psi', 'Ψ'], ['Omega', 'Ω'],
    ['ominus', '⊖'], ['dagger', '†'], ['infty', '∞']
  ];

  const SYMBOL_AND_OP_MAP = [
    ['sum', '∑'], ['angle', '∠'], ['triangle', '△'], ['perp', '⊥'],
    ['parallel', '∥'], ['cong', '≅'], ['sim', '∼'], ['equiv', '≡'],
    ['Rightarrow', ' ⇒ '], ['implies', ' ⇒ '],
    ['Leftrightarrow', ' ⇔ '], ['iff', ' ⇔ '],
    ['mapsto', ' ↦ '], ['rightleftharpoons', ' ⇌ '],
    ['longrightarrow', ' → '], ['rightarrow', ' → '], ['to', ' → '], ['xrightarrow', ' → '],
    ['nearrow', '↗'], ['searrow', '↘'],
    ['times', '×'], ['div', '÷'], ['cdot', '·'],
    ['because', '∵'], ['therefore', '∴'],
    ['approx', ' ≈ '], ['propto', ' ∝ '], ['square', '□'],
    ['gg', ' ≫ '], ['ll', ' ≪ '],
    ['notin', ' ∉ '], ['in', ' ∈ '], ['cup', ' ∪ '], ['cap', ' ∩ '],
    ['pm', '±'], ['cdots', '⋯'], ['ldots', '…'], ['vdots', '⋮'], ['dots', '…'],
    ['circ', '°'], ['ell', 'ℓ'],
    ['bigstar', '★'], ['blacklozenge', '◆'], ['heartsuit', '♥'],
    ['blacktriangle', '▲'], ['blacktriangledown', '▼'],
    ['bigtriangleup', '△'], ['bigtriangledown', '▽'],
    ['diamond', '◇'], ['lozenge', '◇'], ['bigcirc', '○'],
    ['langle', '⟨'], ['rangle', '⟩'], ['lfloor', '⌊'], ['rfloor', '⌋'],
    ['lceil', '⌈'], ['rceil', '⌉'], ['pounds', '£'],
    ['Box', '□'], ['blacksquare', '■'], ['checkmark', '✓'],
    ['bullet', '•'], ['subseteq', '⊆'], ['subset', '⊂'], ['emptyset', '∅']
  ];

  function buildCommandRegex(entries) {
    const names = entries.map(([cmd]) => cmd).join('|');
    return new RegExp(`\\\\(${names})(?![A-Za-z])`, 'g');
  }

  const GREEK_REGEX = buildCommandRegex(GREEK_AND_CONST_MAP);
  const GREEK_LOOKUP = Object.fromEntries(GREEK_AND_CONST_MAP);
  const SYMBOL_REGEX = buildCommandRegex(SYMBOL_AND_OP_MAP);
  const SYMBOL_LOOKUP = Object.fromEntries(SYMBOL_AND_OP_MAP);

  function replaceGreekAndConsts(str) {
    return str.replace(GREEK_REGEX, (_, cmd) => GREEK_LOOKUP[cmd] || _);
  }

  function replaceMathSymbols(str) {
    return str.replace(SYMBOL_REGEX, (_, cmd) => SYMBOL_LOOKUP[cmd] || _);
  }

  /** 查找与 openIdx 处的 '{' 配对的 '}' 下标 */
  function findBraceGroup(str, openIdx) {
    if (str[openIdx] !== '{') return -1;
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
      if (str[i] === '{' && str[i - 1] !== '\\') depth++;
      else if (str[i] === '}' && str[i - 1] !== '\\') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  app.math.symbols = {
    replaceGreekAndConsts,
    replaceMathSymbols,
    findBraceGroup
  };
})(window);
