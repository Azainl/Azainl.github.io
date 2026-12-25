/**
 * 页头主题：按钮交互 / meta theme-color / 系统偏好监听。
 *
 * 从 Header.astro 的 script 抽出（规则内容未改，仅去掉两格缩进）。
 * 抽出理由：Header 632 行、脚本占 542 行，主题与搜索两块互不相干却挤在一起。
 *
 * 当前该是什么主题的判断不在本文件 —— 见 theme-pref.ts。BaseLayout 为防 FOUC
 * 保留了一份同步内联实现，修改规则时必须两处同步。
 */
import { resolvePref, type ThemePref } from './theme-pref';
const THEME_LABELS: Record<ThemePref, string> = {
  light: '浅色',
  dark: '深色',
};

/** 系统当前偏好，仅用作没有显式选择时的初始值 */
function systemPref(): ThemePref {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

/**
 * 当前生效的主题。判断逻辑在 theme-pref.ts，与 BaseLayout 首屏脚本遵循同一规则。
 */
function currentPref(): ThemePref {
  return resolvePref(localStorage.getItem('theme'), systemPref() === 'dark');
}

/** 按钮文本说明「点了会切到哪个」，不是当前状态——按钮要预言自己的结果 */
function syncToggleLabel(pref: ThemePref): void {
  const toggle = document.getElementById('theme-toggle');
  if (!toggle) return;
  const next = THEME_LABELS[pref === 'dark' ? 'light' : 'dark'];
  toggle.setAttribute('aria-label', `切换到${next}主题`);
  toggle.setAttribute('title', `切换到${next}主题`);
}

/**
 * 让 theme-color 与实际底色一致。
 *
 * 两处 meta 的 media 分支只认**系统**偏好；用户显式选过之后主题可能与
 * 系统相反，那时 media 分支给出的就是错的颜色。
 * 这里按实际渲染出的 --bg 回写两处 meta —— 直接取值而不是再抄一份十六进制，
 * 保证与令牌同源、不会再次漂移。
 */
function syncThemeColor(): void {
  // 必须读 **--bg 令牌**，不能读 body 的 computed backgroundColor：
  // body 上有 0.25s 的 background-color 过渡，切换主题后立刻取到的是
  // 过渡中的中间色，而过一会儿又不会再有第二次同步——实测 meta 会因此
  // 停在旧色（切到深色后 meta 仍是浅色）。自定义属性不参与过渡，
  // 取到的就是当前主题的真实底色，也保证与令牌同源。
  const bg = getComputedStyle(document.documentElement)
    .getPropertyValue('--bg')
    .trim();
  if (!bg) return;
  document
    .querySelectorAll('meta[name="theme-color"]')
    .forEach((m) => m.setAttribute('content', bg));
}

/**
 * 应用主题。
 *
 * persist=false 只用于「跟随系统」的自动跟随：那时用户还没有显式选择，
 * 不能把系统值写进 localStorage，否则下一次系统换色就不再跟随了。
 */
// 主题切换瞬间给根节点加过渡类：让全站颜色（背景、文字、边框、代码块、
// 卡片）一起在 0.3s 内平滑过渡，而不是只有 body 在渐变、其余元素瞬切。
// 定时器单独持有：连续点击时后一次会清掉前一次的定时器，避免类被提前移除。
let themeSwitchTimer: number | undefined;
let iconAnimTimer: number | undefined;

function applyTheme(pref: ThemePref, persist = true, origin?: { x: number; y: number }): void {
  const root = document.documentElement;
  // 用户点击主题按钮时：用原生 View Transition 从按钮位置做圆形揭示（新主题如墨晕开）。
  // 仅按钮点击提供 origin，自动跟随系统不启用；开启 reduced-motion 或不支持时走普通过渡。
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };
  const canCircular =
    origin &&
    typeof doc.startViewTransition === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (canCircular && origin) {
    const maxR = Math.hypot(
      Math.max(origin.x, window.innerWidth - origin.x),
      Math.max(origin.y, window.innerHeight - origin.y),
    );
    const inner = () => {
      root.classList.remove('theme-switching');
      root.dataset.theme = pref;
      if (persist) localStorage.setItem('theme', pref);
      root.classList.toggle('dark', pref === 'dark');
      syncToggleLabel(pref);
      syncThemeColor();
    };
    root.style.setProperty('--theme-origin-x', origin.x + 'px');
    root.style.setProperty('--theme-origin-y', origin.y + 'px');
    root.style.setProperty('--theme-radius', Math.ceil(maxR) + 'px');
    const vt = doc.startViewTransition!(inner);
    root.classList.add('theme-vt-active');
    void vt.finished.finally(() => {
      root.classList.remove('theme-vt-active');
    });
    // 图标切换保留轻旋反馈
    const tg = document.getElementById('theme-toggle');
    if (tg) {
      tg.classList.remove('icon-animate');
      void tg.offsetWidth;
      tg.classList.add('icon-animate');
      window.clearTimeout(iconAnimTimer);
      iconAnimTimer = window.setTimeout(() => tg.classList.remove('icon-animate'), 320);
    }
    return;
  }
  // 先挂上过渡类再改主题，让颜色变化在同一帧开始过渡
  root.classList.add('theme-switching');
  root.dataset.theme = pref;
  // 只有真实切换主题才播图标入场动画（初始加载不播）。先移除再强制重排，
  // 保证连续快速点击时每次都从头播放；动画 0.28s 结束即摘类，回到无变换基础态。
  const toggle = document.getElementById('theme-toggle');
  if (toggle) {
    toggle.classList.remove('icon-animate');
    void toggle.offsetWidth;
    toggle.classList.add('icon-animate');
    window.clearTimeout(iconAnimTimer);
    iconAnimTimer = window.setTimeout(() => toggle.classList.remove('icon-animate'), 300);
  }
  if (persist) localStorage.setItem('theme', pref);
  root.classList.toggle('dark', pref === 'dark');
  syncToggleLabel(pref);
  syncThemeColor();
  window.clearTimeout(themeSwitchTimer);
  themeSwitchTimer = window.setTimeout(
    () => root.classList.remove('theme-switching'),
    340,
  );
}

// 系统主题监听只需要挂一次：MediaQueryList 不随页面切换重建，
// 每次 initTheme 都 addEventListener 会越积越多
let systemBound = false;

/** 主题切换：两个状态来回翻，独立于搜索框初始化。由 Header 在每次 page-load 调用 */
export function initTheme() {
  const toggle = document.getElementById('theme-toggle');
  if (!toggle || toggle.dataset.inited) return;
  toggle.dataset.inited = 'true';

  // 进入页面时先把无障碍文本与 theme-color 同步成真实主题
  // （显式偏好可能与系统相反，此时 meta 的 media 分支给的颜色是错的）
  syncToggleLabel(currentPref());
  syncThemeColor();

  toggle.addEventListener('click', () => {
    const r = toggle.getBoundingClientRect();
    applyTheme(currentPref() === 'dark' ? 'light' : 'dark', true, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
  });

  if (!systemBound) {
    systemBound = true;
    window
      .matchMedia('(prefers-color-scheme: dark)')
      .addEventListener('change', () => {
        // 只有从未显式选择过才继续跟随系统；选过就不该被系统覆盖
        if (!localStorage.getItem('theme')) applyTheme(systemPref(), false);
      });
  }
}
