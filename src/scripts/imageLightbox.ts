/**
 * 正文图片放大查看（原生 <dialog> 灯箱）。
 *
 * 不改写 <p><img></p> 的 DOM 结构（保住 p:has(img) + p:has(em) 题注选择器），
 * 点击正文图时把大图 src 与 alt/图注填进动态创建的 <dialog> 展示。
 * Esc 由原生 <dialog> 处理；点击背景或右上角关闭按钮收起，焦点归还原图。
 */
import { onPageLoad } from './lifecycle';

let dialog: HTMLDialogElement | null = null;
let lastTrigger: HTMLElement | null = null;

function ensureDialog(): HTMLDialogElement {
  if (dialog) return dialog;
  const el = document.createElement('dialog');
  el.className = 'img-lightbox';
  el.setAttribute('aria-label', '图片放大预览');
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'img-lightbox-close';
  closeBtn.setAttribute('aria-label', '关闭预览');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => el.close());

  const img = document.createElement('img');
  img.className = 'img-lightbox-img';
  img.alt = '';

  const caption = document.createElement('p');
  caption.className = 'img-lightbox-caption';

  el.append(closeBtn, img, caption);
  // 点击背景（dialog 本体空白处）关闭；点图片或说明文字不关
  el.addEventListener('click', (e) => {
    if (e.target === el) el.close();
  });
  el.addEventListener('close', () => {
    lastTrigger?.focus({ preventScroll: true });
    lastTrigger = null;
  });
  document.body.appendChild(el);
  dialog = el;
  return el;
}

function initImageLightbox(): void {
  const images = document.querySelectorAll<HTMLImageElement>('.prose p > img');
  for (const img of images) {
    if (img.dataset.lightboxBound === '1') continue;
    img.dataset.lightboxBound = '1';
    img.classList.add('lightbox-trigger');
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', `${img.alt || '正文插图'}（点击放大）`);

    const open = () => {
      const dlg = ensureDialog();
      const big = dlg.querySelector<HTMLImageElement>('.img-lightbox-img')!;
      const cap = dlg.querySelector<HTMLElement>('.img-lightbox-caption')!;
      // 优先取 srcset 中最大的候选图或 currentSrc/src，保证清晰且已加载缓存
      big.src = img.currentSrc || img.src;
      big.alt = img.alt || '';
      const next = img.closest('p')?.nextElementSibling;
      const note = next && next.tagName === 'P' && next.querySelector('em') ? next.textContent?.trim() ?? '' : '';
      cap.textContent = note || img.alt || '';
      cap.hidden = !cap.textContent;
      lastTrigger = img;
      if (!dlg.open) dlg.showModal();
    };
    img.addEventListener('click', open);
    img.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  }
}

onPageLoad(initImageLightbox);
