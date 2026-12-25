/**
 * 键盘导航增强（BaseLayout 全局引入）：
 * 1) 文章页 j / k 跳上下小节 + 底部位置提示胶囊；
 * 2) 分页列表页 ← / → 翻页；
 * 3) 文章二级/三级标题悬停「复制本节直链」小按钮（每次页面就绪后挂到当前页标题上）。
 *
 * 全局 keydown 只在模块顶层绑定一次（ESM 顶层天然只执行一次，禁止放进 onPageLoad 导致跨页叠加）。
 */
import { onPageLoad } from './lifecycle';

const LINK_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';

let toastEl: HTMLElement | null = null;
let toastTimer = 0;

function showSectionToast(text: string): void {
  if (!toastEl || !toastEl.isConnected) {
    toastEl = document.createElement('div');
    toastEl.className = 'section-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = text;
  toastEl.classList.add('is-shown');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl?.classList.remove('is-shown'), 2000);
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!(el && (el.closest('input, textarea, select, [contenteditable="true"], dialog') || el.isContentEditable));
}

function overlayOpen(): boolean {
  return !!document.querySelector('.search-popover.open, .toc-rail.open, dialog[open]');
}

// ---- 一次性全局键盘委托 ----
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || isTypingTarget(e.target) || overlayOpen()) return;

  if (e.key === 'j' || e.key === 'k') {
    const hs = [...document.querySelectorAll<HTMLElement>('.prose h2, .prose h3')].filter((h) => h.id);
    if (!hs.length) return;

    const offset = window.innerHeight * 0.2;
    let curIdx = -1;
    hs.forEach((h, i) => {
      if (h.getBoundingClientRect().top <= offset) curIdx = i;
    });

    let nextIdx: number;
    if (e.key === 'j') {
      nextIdx = curIdx < 0 ? 0 : Math.min(hs.length - 1, curIdx + 1);
    } else {
      const curTop = curIdx >= 0 ? hs[curIdx].getBoundingClientRect().top : 0;
      nextIdx = curIdx <= 0 ? 0 : curTop < offset - 24 ? curIdx - 1 : curIdx;
    }

    const h = hs[nextIdx];
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const y = h.getBoundingClientRect().top + window.scrollY - 76;
    window.scrollTo({ top: Math.max(0, y), behavior: reduce ? 'auto' : 'smooth' });

    const h2s = hs.filter((x) => x.tagName === 'H2');
    const docTop = h.getBoundingClientRect().top + window.scrollY;
    const ownerH2 = h.tagName === 'H2' ? h : [...h2s].reverse().find((x) => x.getBoundingClientRect().top + window.scrollY <= docTop);
    const h2Idx = ownerH2 ? h2s.indexOf(ownerH2) : 0;
    showSectionToast(`第 ${h2Idx + 1} / ${h2s.length} 节 · ${h.textContent} · j 下一节 / k 上一节`);
    return;
  }

  // n / p：跳到更早一篇（向后读）或更新一篇（向前读），与文末 post-nav 方向一致
  if (e.key === 'n' || e.key === 'p') {
    const link = document.querySelector<HTMLAnchorElement>(e.key === 'n' ? '.post-nav-link[data-vt-dir="next"]' : '.post-nav-link[data-vt-dir="prev"]');
    if (!link) return;
    e.preventDefault();
    link.click();
    return;
  }

  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const sel = e.key === 'ArrowRight' ? '.page-btn[data-dir="next"]:not([aria-disabled="true"])' : '.page-btn[data-dir="prev"]:not([aria-disabled="true"])';
    const btn = document.querySelector<HTMLAnchorElement>(sel);
    if (!btn) return;
    e.preventDefault();
    btn.click();
  }
});

// 离页时收起提示胶囊
document.addEventListener('astro:before-preparation', () => {
  toastEl?.classList.remove('is-shown');
});

// ---- 按页初始化：标题直链按钮 ----
onPageLoad(() => {
  for (const h of document.querySelectorAll<HTMLElement>('.prose h2[id], .prose h3[id]')) {
    if (h.dataset.anchorBound === '1') continue;
    h.dataset.anchorBound = '1';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'heading-anchor-btn';
    btn.innerHTML = LINK_ICON_SVG;
    btn.setAttribute('aria-label', `复制「${h.textContent?.trim()}」小节的链接`);
    btn.title = '复制本节链接';
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const url = `${location.origin}${location.pathname}#${encodeURIComponent(h.id)}`;
      try {
        await navigator.clipboard.writeText(url);
        btn.classList.add('copied');
        window.setTimeout(() => btn.classList.remove('copied'), 1200);
      } catch {
        location.hash = h.id;
      }
    });
    h.appendChild(btn);
  }
});
