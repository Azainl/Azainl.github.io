/**
 * 本篇内查找条（按 / 键唤起，或点目录栏的「本篇查找」按钮）。
 *
 * 用 CSS Custom Highlight API（::highlight(find-all) / ::highlight(find-current)）
 * 给匹配文字上色，不修改正文 DOM、不产生任何 <mark> 残留；
 * 按 Enter / Shift+Enter 或上下按钮循环跳转并自动滚动到当前匹配处。
 */
import { onPageLoad } from './lifecycle';

declare global {
  interface Window {
    Highlight?: new (...ranges: Range[]) => Set<Range>;
  }
}

interface CSSHighlightsRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function getRegistry(): CSSHighlightsRegistry | null {
  const css = CSS as unknown as { highlights?: CSSHighlightsRegistry };
  return css.highlights ?? null;
}

let bar: HTMLElement | null = null;
let input: HTMLInputElement | null = null;
let countLabel: HTMLElement | null = null;
let ranges: Range[] = [];
let currentIdx = -1;

function clearHighlights(): void {
  const reg = getRegistry();
  if (reg) {
    reg.delete('shanyue-find');
    reg.delete('shanyue-find-current');
  }
  ranges = [];
  currentIdx = -1;
  if (countLabel) countLabel.textContent = '0 / 0';
}

function closeBar(): void {
  const currentBar = bar;
  if (!currentBar) return;
  currentBar.classList.remove('is-open');
  clearHighlights();
  if (input) input.blur();
  window.setTimeout(() => {
    if (!currentBar.classList.contains('is-open')) currentBar.hidden = true;
  }, 180);
}

function updateHighlights(query: string, jumpFirst = false): void {
  clearHighlights();
  const q = query.trim().toLowerCase();
  if (!q) {
    if (countLabel) countLabel.textContent = '输入关键词';
    return;
  }
  const prose = document.querySelector('.prose');
  if (!prose) return;

  // TreeWalker 遍历文本节点收集 Range（不改 DOM）
  const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const p = node.parentElement;
      if (!p || p.closest('script, style, mark')) return NodeFilter.FILTER_REJECT;
      return node.nodeValue && node.nodeValue.toLowerCase().includes(q) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const found: Range[] = [];
  const maxMatches = 500;
  let node = walker.nextNode();
  while (node && found.length < maxMatches) {
    const text = node.nodeValue || '';
    const lower = text.toLowerCase();
    let pos = 0;
    while (found.length < maxMatches) {
      const idx = lower.indexOf(q, pos);
      if (idx < 0) break;
      const r = document.createRange();
      r.setStart(node, idx);
      r.setEnd(node, idx + q.length);
      found.push(r);
      pos = idx + q.length;
    }
    node = walker.nextNode();
  }

  ranges = found;
  const reg = getRegistry();
  if (reg && found.length > 0 && typeof window.Highlight !== 'undefined') {
    reg.set('shanyue-find', new window.Highlight(...found));
  }
  if (found.length > 0) {
    currentIdx = 0;
    setCurrent(jumpFirst, false);
  } else if (countLabel) {
    countLabel.textContent = '0 / 0';
  }
}

function setCurrent(scrollToIt: boolean, wrapScroll = true): void {
  const reg = getRegistry();
  if (ranges.length === 0) {
    if (countLabel) countLabel.textContent = '0 / 0';
    return;
  }
  currentIdx = ((currentIdx % ranges.length) + ranges.length) % ranges.length;
  const current = ranges[currentIdx];
  if (reg && typeof window.Highlight !== 'undefined') {
    reg.set('shanyue-find-current', new window.Highlight(current));
  }
  if (countLabel) countLabel.textContent = `${currentIdx + 1} / ${ranges.length}`;
  if (scrollToIt) {
    const r = current.getBoundingClientRect();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({
      top: Math.max(0, window.scrollY + r.top - window.innerHeight * 0.35),
      behavior: reduce ? 'auto' : 'smooth',
    });
  }
  void wrapScroll;
}

function ensureBar(): HTMLElement {
  if (bar) return bar;
  const el = document.createElement('div');
  el.className = 'page-find-bar';
  el.hidden = true;
  el.setAttribute('role', 'search');
  el.setAttribute('aria-label', '在本篇文章内查找');
  el.innerHTML = `
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input type="text" class="page-find-input" placeholder="在本篇内查找…" aria-label="查找关键词" autocomplete="off" />
    <span class="page-find-count" data-find-count>输入关键词</span>
    <button type="button" class="page-find-btn" data-find-prev aria-label="上一处匹配（Shift+Enter）" title="上一处">↑</button>
    <button type="button" class="page-find-btn" data-find-next aria-label="下一处匹配（Enter）" title="下一处">↓</button>
    <button type="button" class="page-find-close" data-find-close aria-label="关闭本篇查找" title="关闭">×</button>
  `;
  document.body.appendChild(el);
  bar = el;
  input = el.querySelector<HTMLInputElement>('.page-find-input')!;
  countLabel = el.querySelector<HTMLElement>('[data-find-count]')!;

  let timer = 0;
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => updateHighlights(input!.value, true), 100);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      currentIdx += e.shiftKey ? -1 : 1;
      setCurrent(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeBar();
    }
  });
  el.querySelector('[data-find-next]')!.addEventListener('click', () => {
    if (!ranges.length) return;
    currentIdx += 1;
    setCurrent(true);
  });
  el.querySelector('[data-find-prev]')!.addEventListener('click', () => {
    if (!ranges.length) return;
    currentIdx -= 1;
    setCurrent(true);
  });
  el.querySelector('[data-find-close]')!.addEventListener('click', closeBar);
  return el;
}

export function openPageFind(): void {
  const el = ensureBar();
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('is-open'));
  window.setTimeout(() => input?.focus(), 30);
}

// 模块顶层绑定一次 / 键（非输入态打开本篇查找）
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (e.key !== '/') return;
    const t = e.target as HTMLElement | null;
    if (t && (t.closest('input, textarea, select, [contenteditable="true"], dialog') || t.isContentEditable)) return;
    if (document.querySelector('.search-popover.open, dialog[open]')) return;
    if (!document.querySelector('.prose')) return;
    e.preventDefault();
    openPageFind();
  });
  document.addEventListener('astro:before-preparation', () => {
    if (bar) closeBar();
  });

