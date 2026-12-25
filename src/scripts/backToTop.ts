/**
 * 回到顶部：只在离开首页首屏后出现。
 *
 * - 固不固定在右下、不占布局；默认 opacity:0 + visibility:hidden，避免不可见仍可 Tab。
 * - 滚动事件只排一帧（rAF）；离开视口或切换页面后复位。
 * - 点击：尊重 prefers-reduced-motion（减弱动效时直接跳到顶部，不做平滑滚动）；
 *   点击后把焦点还给文档顶部，避免焦点留在已经消失的按钮上。
 */
import { onPageLoad } from './lifecycle';

const SHOW_AT = 640;

function initBackToTop(): void {
  const btn = document.getElementById('back-to-top');
  if (!btn || btn.dataset.inited === 'true') return;
  btn.dataset.inited = 'true';

  const ring = btn.querySelector<SVGCircleElement>('.btt-ring-bar');
  let tipEl: HTMLElement | null = null;
  let raf = 0;
  const sync = () => {
    raf = 0;
    const show = window.scrollY > SHOW_AT;
    btn.classList.toggle('visible', show);
    // 不可见时不参与 Tab 顺序；出现后才可被键盘聚焦。
    btn.tabIndex = show ? 0 : -1;
    if (ring) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      ring.style.strokeDashoffset = String(100 - ratio * 100);
      if (tipEl && !tipEl.hidden) tipEl.textContent = Math.round(ratio * 100) + '%';
    }
  };
  const onScroll = () => {
    if (!raf) raf = window.requestAnimationFrame(sync);
  };
  btn.addEventListener('animationend', (e) => { if (e.animationName === 'btt-ripple') btn.classList.remove('btt-ripple'); });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  sync();

  const showTip = () => {
    if (!tipEl) {
      tipEl = document.createElement('span');
      tipEl.className = 'btt-progress-tip';
      tipEl.setAttribute('aria-hidden', 'true');
      btn.appendChild(tipEl);
    }
    const max = document.documentElement.scrollHeight - window.innerHeight;
    tipEl.textContent = Math.round((max > 0 ? window.scrollY / max : 0) * 100) + '%';
    tipEl.hidden = false;
    btn.classList.add('show-tip');
  };
  const hideTip = () => {
    btn.classList.remove('show-tip');
  };
  btn.addEventListener('pointerenter', showTip);
  btn.addEventListener('focus', showTip);
  btn.addEventListener('pointerleave', hideTip);
  btn.addEventListener('blur', hideTip);

  btn.addEventListener('click', () => {
    hideTip();
    btn.classList.remove('btt-ripple');
    void btn.offsetWidth;
    btn.classList.add('btt-ripple');
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    // 让焦点回到文档顶部，读屏/键盘用户不会被留在已隐藏的按钮上。
    const main = document.getElementById('main');
    if (main) {
      main.setAttribute('tabindex', '-1');
      main.focus({ preventScroll: true });
    }
  });
}

onPageLoad(initBackToTop);
