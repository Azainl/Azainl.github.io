/**
 * 正文选段「复制引文」浮窗：在正文选中文字松开后，在选区上方浮出一枚纸面胶囊。
 * 点击复制标准 Markdown 引用（> 引文 —— 《文章名》 链接），方便直接粘进笔记。
 * 代码块、输入框内的选择不触发；点击别处、滚远或按 Esc 自动收起。
 */
const MIN_LEN = 8;

let pill: HTMLButtonElement | null = null;
let currentQuote = '';

function ensurePill(): HTMLButtonElement {
  if (pill) return pill;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'selection-quote-pill';
  b.setAttribute('aria-label', '复制选中段落的引文与出处');
  b.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 11H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v5c0 3-1 5-3 6M20 11h-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v5c0 3-1 5-3 6"/></svg><span>复制引文</span>';
  b.addEventListener('mousedown', (e) => {
    // 阻止 mousedown 默认行为把选区清掉（点胶囊时不清除高亮）
    e.preventDefault();
  });
  b.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!currentQuote) return;
    const pageTitle = document.title.split(' · ')[0];
    const md = `> ${currentQuote}\n> —— 《${pageTitle}》 ${location.origin + location.pathname}`;
    try {
      await navigator.clipboard.writeText(md);
      const label = b.querySelector('span')!;
      label.textContent = '已复制引文';
      b.classList.add('copied');
      window.setTimeout(hidePill, 700);
    } catch {
      hidePill();
    }
  });
  document.body.appendChild(b);
  pill = b;
  return b;
}

function hidePill(): void {
  if (!pill) return;
  pill.classList.remove('is-visible');
  const label = pill.querySelector('span');
  if (label) label.textContent = '复制引文';
  pill.classList.remove('copied');
}

function initSelectionQuote(): void {
  const prose = document.querySelector('.prose');
  if (!prose || !window.matchMedia('(pointer: fine)').matches) return;

  const evaluateSelection = () => {
    if (!window.matchMedia('(pointer: fine)').matches) return;
    // 鼠标抬起时 DOM 选区可能未立即更新，推迟到下一帧读取
    requestAnimationFrame(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        hidePill();
        return;
      }
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (text.length < MIN_LEN) {
        hidePill();
        return;
      }
      const range = sel.getRangeAt(0);
      const common = range.commonAncestorContainer as Node;
      const parentEl = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
      if (!parentEl || !prose.contains(parentEl) || parentEl.closest('pre, code, a, .toc-rail')) {
        hidePill();
        return;
      }
      // 单块元素内选择时定位到选区矩形上方居中
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hidePill();
        return;
      }
      currentQuote = text.length > 180 ? text.slice(0, 180) + '…' : text;
      const el = ensurePill();
      el.style.left = Math.round(rect.left + rect.width / 2) + 'px';
      el.style.top = Math.round(rect.top + window.scrollY) + 'px';
      el.classList.add('is-visible');
    });
  };

  document.addEventListener('mouseup', (e) => {
    if (pill && pill.contains(e.target as Node)) return;
    evaluateSelection();
  });
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey || e.key.startsWith('Arrow')) evaluateSelection();
  });
  document.addEventListener('mousedown', (e) => {
    if (pill && !pill.contains(e.target as Node)) hidePill();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hidePill();
  });
  document.addEventListener('astro:before-preparation', hidePill);
  window.addEventListener('scroll', () => {
    if (pill && pill.classList.contains('is-visible')) hidePill();
  }, { passive: true });
}

initSelectionQuote();
