/**
 * 页头随滚动方向收起 / 放下。
 *
 * 阅读长文时，页头一直钉在视口顶会占掉 61px、并分散对正文的注意力；
 * 向上滚时又立刻要能看到它（想导航）。所以按「滚动方向」决定去留：
 *   向下滚 → 收起（translateY(-100%)）
 *   向上滚 → 放下
 * 回到页首（scrollY < 阈值）总是显示，避免开头就消失。
 *
 * 约束：
 *   - 只动 transform，不改 --header-h 与布局占位：toc 抽屉 / 锚点偏移都按
 *     header-h 定位，动布局会连累它们。
 *   - prefers-reduced-motion 下直接关掉，不做任何 transform。
 *   - 滚动事件只排一帧（rAF），不逐事件读 scrollY。
 *   - 页头带 transition:persist，DOM 跨页复用 —— 所以监听**只绑一次**
 *     （用 dataset.scrollInited 去重，同 header-theme / backButton 的做法），
 *     否则每次导航都会多叠一个 scroll 监听。
 */
const SHOW_AT_TOP = 64;

export function initHeaderScroll(): void {
  const header = document.querySelector<HTMLElement>('.site-header');
  if (!header) return;

  // 每次导航后先复位：persist 复用同一个 DOM，上一页可能把 header-hidden 留了下来。
  // 同时把模块级的 lastY 归零 —— 换页后 scrollY 重置为 0，若沿用上一页的旧值，
  // 第一次滚动会把巨大的负差当成"向上滚"而误判。
  header.classList.remove('header-hidden');
  lastY = window.scrollY;
  hidden = false;

  // 已经绑过：只需复位状态，不再叠监听。
  if (header.dataset.scrollInited === 'true') return;
  header.dataset.scrollInited = 'true';

  // 播客偏好：减弱动效 → 这个动效本身就不做，页头永远显示。
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  window.addEventListener('scroll', onScroll, { passive: true });
}

// 模块级状态：只绑一次监听，状态就放模块里。
let lastY = 0;
let raf = 0;
let hidden = false;

function apply(): void {
  raf = 0;
  const header = document.querySelector<HTMLElement>('.site-header');
  if (!header) return;

  const y = window.scrollY;
  const dy = y - lastY;
  lastY = y;

  // 滚到顶部附近永远显示
  if (y <= SHOW_AT_TOP) {
    if (hidden) {
      hidden = false;
      header.classList.remove('header-hidden');
    }
    return;
  }
  // 忽略微小抖动（触控板惯性会产生 1-2px 的噪声）
  if (Math.abs(dy) < 4) return;

  if (dy > 0 && !hidden) {
    hidden = true;
    header.classList.add('header-hidden');
  } else if (dy < 0 && hidden) {
    hidden = false;
    header.classList.remove('header-hidden');
  }
}

function onScroll(): void {
  if (!raf) raf = requestAnimationFrame(apply);
}
