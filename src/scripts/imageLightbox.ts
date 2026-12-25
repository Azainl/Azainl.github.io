/**
 * 正文图片放大查看（FLIP 原位展开灯箱）。
 *
 * FLIP = First（原图位置）→ Last（弹窗居中位置）→ Invert（位移缩放差）→ Play（Web Animations 播放）。
 * 图片从页面里原位置「抠出来」放大到屏幕中央，关闭时精确缩回原图位置。
 * 不改写 <p><img></p> 的 DOM 结构；不支持 WAAPI 或 prefers-reduced-motion 时降级为直接淡入。
 */
import { onPageLoad } from './lifecycle';

let dialog: HTMLDialogElement | null = null;
let lastTrigger: HTMLImageElement | null = null;
let lastRect: DOMRect | null = null;
let animating = false;
let galleryList: HTMLImageElement[] = [];
let galleryIdx = 0;

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function computeFlipTransform(imgEl: HTMLElement, fromRect: DOMRect): string {
  const to = imgEl.getBoundingClientRect();
  if (to.width <= 0 || to.height <= 0) return 'none';
  const dx = fromRect.left + fromRect.width / 2 - (to.left + to.width / 2);
  const dy = fromRect.top + fromRect.height / 2 - (to.top + to.height / 2);
  const sx = fromRect.width / to.width;
  const sy = fromRect.height / to.height;
  return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
}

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
  closeBtn.addEventListener('click', () => closeWithFlip());

  const img = document.createElement('img');
  img.className = 'img-lightbox-img';
  img.alt = '';

  const caption = document.createElement('p');
  caption.className = 'img-lightbox-caption';

  const nav = document.createElement('div');
  nav.className = 'img-lightbox-nav';
  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'img-lightbox-nav-btn';
  prevBtn.setAttribute('aria-label', '上一张图片');
  prevBtn.textContent = '←';
  prevBtn.addEventListener('click', () => stepGallery(-1));
  const count = document.createElement('span');
  count.className = 'img-lightbox-count';
  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'img-lightbox-nav-btn';
  nextBtn.setAttribute('aria-label', '下一张图片');
  nextBtn.textContent = '→';
  nextBtn.addEventListener('click', () => stepGallery(1));
  nav.append(prevBtn, count, nextBtn);

  el.append(closeBtn, img, caption, nav);
  el.addEventListener('click', (e) => {
    if (e.target === el) closeWithFlip();
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); stepGallery(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); stepGallery(-1); }
  });
  // 原生 Esc 触发 cancel 事件：拦截默认关闭，走我们的缩放收回动画
  el.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeWithFlip();
  });
  el.addEventListener('close', () => {
    lastTrigger?.classList.remove('is-lightboxed');
    lastTrigger?.focus({ preventScroll: true });
    lastTrigger = null;
    lastRect = null;
    animating = false;
  });
  document.body.appendChild(el);
  dialog = el;
  return el;
}


function renderFromSource(targetImg: HTMLImageElement): void {
  if (!dialog) return;
  const big = dialog.querySelector<HTMLImageElement>('.img-lightbox-img')!;
  const cap = dialog.querySelector<HTMLElement>('.img-lightbox-caption')!;
  big.src = targetImg.currentSrc || targetImg.src;
  big.alt = targetImg.alt || '';
  const next = targetImg.closest('p')?.nextElementSibling;
  const note = next && next.tagName === 'P' && next.querySelector('em') ? next.textContent?.trim() ?? '' : '';
  cap.textContent = note || targetImg.alt || '';
  cap.hidden = !cap.textContent;

  lastTrigger?.classList.remove('is-lightboxed');
  lastTrigger = targetImg;
  lastRect = targetImg.getBoundingClientRect();
  lastTrigger.classList.add('is-lightboxed');

  const nav = dialog.querySelector<HTMLElement>('.img-lightbox-nav');
  const count = dialog.querySelector<HTMLElement>('.img-lightbox-count');
  if (nav) nav.hidden = galleryList.length <= 1;
  if (count) count.textContent = `${galleryIdx + 1} / ${galleryList.length}`;
}

function stepGallery(delta: number): void {
  if (!dialog || !dialog.open || galleryList.length <= 1 || animating) return;
  galleryIdx = (galleryIdx + delta + galleryList.length) % galleryList.length;
  const big = dialog.querySelector<HTMLImageElement>('.img-lightbox-img')!;
  const nextSrcImg = galleryList[galleryIdx];
  const swap = () => {
    renderFromSource(nextSrcImg);
    big.style.opacity = '1';
  };
  if (reducedMotion() || typeof big.animate !== 'function') {
    swap();
    return;
  }
  const fadeOut = big.animate([{ opacity: 1 }, { opacity: 0.15 }], { duration: 100, easing: 'ease-out' });
  fadeOut.onfinish = () => {
    swap();
    big.animate([{ opacity: 0.15 }, { opacity: 1 }], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  };
}

function closeWithFlip(): void {
  if (!dialog || !dialog.open || animating) return;
  const img = dialog.querySelector<HTMLImageElement>('.img-lightbox-img')!;
  if (!lastRect || !lastTrigger || reducedMotion() || typeof img.animate !== 'function') {
    dialog.close();
    return;
  }
  animating = true;
  const flip = computeFlipTransform(img, lastRect);
  const run = (el: Element, frames: Keyframe[], dur: number) => el.animate(frames, { duration: dur, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' });
  run(img, [{ transform: 'none', borderRadius: '14px' }, { transform: flip, borderRadius: '14px' }], 240);
  const cap = dialog.querySelector<HTMLElement>('.img-lightbox-caption');
  if (cap) run(cap, [{ opacity: 1 }, { opacity: 0 }], 160);
  const btn = dialog.querySelector<HTMLElement>('.img-lightbox-close');
  if (btn) run(btn, [{ opacity: 1 }, { opacity: 0 }], 140);
  dialog.classList.add('is-closing');
  window.setTimeout(() => {
    if (dialog?.open) dialog.close();
    dialog?.classList.remove('is-closing');
  }, 235);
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
      if (dialog?.open || animating) return;
      const dlg = ensureDialog();
      const big = dlg.querySelector<HTMLImageElement>('.img-lightbox-img')!;
      const cap = dlg.querySelector<HTMLElement>('.img-lightbox-caption')!;
      galleryList = [...document.querySelectorAll<HTMLImageElement>('.prose p > img')];
      galleryIdx = Math.max(0, galleryList.indexOf(img));
      // 记录点击瞬间原图在视口中的位置（FLIP 的 First）
      lastRect = img.getBoundingClientRect();
      renderFromSource(img);
      if (!dlg.open) dlg.showModal();
      // FLIP 需要等大图排版稳定后量 Last 位置
      requestAnimationFrame(() => {
        if (!dlg.open) return;
        const play = () => {
          if (!lastRect || reducedMotion() || typeof big.animate !== 'function') {
            lastTrigger?.classList.add('is-lightboxed');
            return;
          }
          animating = true;
          dlg.classList.add('is-flip');
          const fromT = computeFlipTransform(big, lastRect);
          const dur = 360;
          const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
          big.animate([{ transform: fromT, borderRadius: '14px' }, { transform: 'none', borderRadius: '14px' }], { duration: dur, easing: ease, fill: 'both' });
          const cb = dlg.querySelector<HTMLElement>('.img-lightbox-close');
          if (cap) cap.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 240, delay: 120, easing: ease, fill: 'both' });
          if (cb) cb.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 120, fill: 'both' });
          lastTrigger?.classList.add('is-lightboxed');
          window.setTimeout(() => {
            animating = false;
            dlg.classList.remove('is-flip');
          }, dur + 20);
        };
        if (big.complete && big.naturalWidth > 0) play();
        else {
          big.addEventListener('load', play, { once: true });
          window.setTimeout(play, 120);
        }
      });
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
