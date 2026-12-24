/**
 * 目录：滚动时高亮当前标题，并让当前项在目录栏内保持可见。
 * 只滚动目录栏自身（不带动页面），体验更顺。
 */
let tocCleanup: (() => void) | undefined;
function initToc() {
  if (tocCleanup) {
    tocCleanup();
    tocCleanup = undefined;
  }
  const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-toc-link]')];
  if (!links.length) return;
  const map = new Map<string, HTMLAnchorElement>();
  for (const a of links) {
    const id = a.dataset.tocLink!;
    map.set(id, a);
  }
  const targets = [...map.keys()]
    .map((id) => document.getElementById(id))
    .filter((el): el is HTMLElement => !!el);
  if (!targets.length) return;

  const rail = document.querySelector<HTMLElement>('.toc-rail');
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let currentId: string | null = null;

  // 只滚动目录栏自身，绝不调用 scrollIntoView / window.scrollTo：
  // 全局 html 开了 scroll-behavior:smooth，scrollIntoView 会连带滚动页面祖先，
  // 事后再 window.scrollTo 往回拽会触发平滑滚动动画把正文拉飘。
  const keepActiveVisibleInRail = (a: HTMLAnchorElement) => {
    if (!rail || rail.scrollHeight <= rail.clientHeight) return;
    const railRect = rail.getBoundingClientRect();
    const aRect = a.getBoundingClientRect();
    const pad = 24;
    let nextTop: number | null = null;
    if (aRect.top < railRect.top + pad) {
      nextTop = rail.scrollTop - (railRect.top + pad - aRect.top);
    } else if (aRect.bottom > railRect.bottom - pad) {
      nextTop = rail.scrollTop + (aRect.bottom - (railRect.bottom - pad));
    }
    if (nextTop !== null) {
      rail.scrollTo({ top: Math.max(0, nextTop), behavior: reduceMotion() ? 'auto' : 'smooth' });
    }
  };

  const setActive = (id: string | null) => {
    const changed = id !== currentId;
    currentId = id;
    for (const [key, a] of map) {
      const on = key === id;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
      if (on && changed) keepActiveVisibleInRail(a);
    }
  };

  // 用「阅读基准线」求当前所在节，而不是只盯视口 15%~30% 的窄带。
  // 原 IntersectionObserver 窄带方案在标题之间隔着长段落/代码块时，
  // 标题全部滚出窄带后 active 会变成 null —— 读正文时目录高亮直接断掉。
  // 规则：最后一个标题顶部越过基准线（页头下缘往下约 20% 视口高）即当前节；
  // 还没越过第一个标题时，若第一个标题已在视口内则默认落在第 1 节。
  const computeActiveId = (): string | null => {
    const headerBottom = document.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 60;
    const baseline = Math.max(headerBottom + 12, window.innerHeight * 0.22);
    let active: string | null = null;
    for (const t of targets) {
      if (t.getBoundingClientRect().top <= baseline) active = t.id;
      else break;
    }
    if (!active && targets[0].getBoundingClientRect().top < window.innerHeight * 0.85) {
      active = targets[0].id;
    }
    return active;
  };

  let tocRaf = 0;
  const scheduleTocSync = () => {
    if (tocRaf) return;
    tocRaf = window.requestAnimationFrame(() => {
      tocRaf = 0;
      setActive(computeActiveId());
    });
  };
  window.addEventListener('scroll', scheduleTocSync, { passive: true });
  window.addEventListener('resize', scheduleTocSync);
  window.addEventListener('load', scheduleTocSync);
  const onLinkClick = () => scheduleTocSync();
  links.forEach((a) => a.addEventListener('click', onLinkClick));
  scheduleTocSync();
  tocCleanup = () => {
    window.removeEventListener('scroll', scheduleTocSync);
    window.removeEventListener('resize', scheduleTocSync);
    window.removeEventListener('load', scheduleTocSync);
    links.forEach((a) => a.removeEventListener('click', onLinkClick));
    if (tocRaf) window.cancelAnimationFrame(tocRaf);
    tocRaf = 0;
  };
}

/** 阅读进度条：桌面是目录左侧的竖线，移动端是顶部横线（同一个比例驱动） */
let progressCleanup: (() => void) | undefined;
function initReadingProgress() {
  const bar = document.querySelector<HTMLElement>('.toc-progress-bar');
  const topBar = document.querySelector<HTMLElement>('.scroll-progress-bar');
  // 两者任意一个在也能驱动（桌面/移动端断点下互斥显示）
  if (!bar && !topBar) return;
  // 页面切换后旧监听要摘掉，避免叠加
  if (progressCleanup) progressCleanup();

  // 可滚动总高度缓存起来：滚动回调里读 scrollHeight 会强制同步布局导致抖动
  let total = 0;
  let raf = 0;
  const measure = () => {
    total = document.documentElement.scrollHeight - window.innerHeight;
  };
  const paint = () => {
    raf = 0;
    const ratio = total > 0 ? Math.min(1, Math.max(0, window.scrollY / total)) : 0;
    // 桌面竖向进度线用 scaleY；移动端顶部横线用 scaleX。
    if (bar) bar.style.transform = `scaleY(${ratio})`;
    if (topBar) topBar.style.transform = `scaleX(${ratio})`;
  };
  // 滚动时只排一帧，每帧最多绘制一次
  const onScroll = () => {
    if (!raf) raf = requestAnimationFrame(paint);
  };
  const update = () => {
    measure();
    paint();
  };

  update();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', update);
  // 图片等资源加载完会改变文档高度，补一次测量
  window.addEventListener('load', update);
  progressCleanup = () => {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', update);
    window.removeEventListener('load', update);
    if (raf) cancelAnimationFrame(raf);
  };
}


/**
 * 移动端目录：点「目录」按钮滑出抽屉，再点收起；点遮罩或某条目也收起。
 * 桌面端（≥1080px）TOC 是固定的右栏，这个逻辑不生效（按钮隐藏）。
 */
let tocCloseTimer: number | undefined;
function initMobileToc() {
  const toggle = document.getElementById('toc-toggle');
  const panel = document.getElementById('toc-panel');
  const backdrop = document.getElementById('toc-backdrop');
  if (!toggle || !panel || !backdrop) return;

  // 焦点管理：抽屉是移动端的模态层，打开时焦点进入第一项、Tab 在面板内循环，
  // 关闭时回到触发按钮。全部用 preventScroll（否则 focus 会把被锁定的背景滚偏）。
  // data-focus-restore：focus() 是同步派发 focusin 的，scrollGuard 看到这个标记就不把
  // 视口外的 toggle 滚进视口——关闭抽屉还焦点时用户期望原地不动（CI Linux 实测在
  // scrollY=500 时 toggle 恰在视口上方，scrollGuard 一滚把页面拉回 383）。
  const focusToggle = () => {
    toggle.setAttribute('data-focus-restore', '');
    toggle.focus({ preventScroll: true });
    toggle.removeAttribute('data-focus-restore');
  };
  const focusFirstItem = () => {
    panel.querySelector<HTMLAnchorElement>('[data-toc-link]')?.focus({ preventScroll: true });
  };

  const settleBackdrop = () => {
    if (tocCloseTimer) {
      window.clearTimeout(tocCloseTimer);
      tocCloseTimer = undefined;
    }
    backdrop.classList.remove('closing');
    backdrop.hidden = true;
  };

  const open = () => {
    // 退场途中重新打开：取消挂起的收尾，立刻回到不透明的显示态。
    if (tocCloseTimer) {
      window.clearTimeout(tocCloseTimer);
      tocCloseTimer = undefined;
    }
    backdrop.classList.remove('closing');
    panel.classList.add('open');
    backdrop.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    document.body.classList.add('toc-open');
    // 等 .open 样式生效（visibility 由 hidden 变 visible）后再聚焦。
    window.requestAnimationFrame(focusFirstItem);
  };
  const close = (restoreFocus = true) => {
    const wasOpen = panel.classList.contains('open');
    panel.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('toc-open');
    if (restoreFocus && wasOpen) focusToggle();
    if (!backdrop.classList.contains('closing')) {
      // 关抽屉时遮罩走 0.18s 淡出（见 post-extras.css），结束后再 hidden。
      backdrop.classList.add('closing');
      const finish = () => {
        // 退场途中若已重开（或又关一次），这次收尾已经过期，不能再藏遮罩。
        if (!backdrop.classList.contains('closing') || panel.classList.contains('open')) return;
        settleBackdrop();
      };
      backdrop.addEventListener('animationend', finish);
      // 兜底：动画缺失或被禁用时 animationend 可能不来，220ms 后强制收尾。
      if (tocCloseTimer) window.clearTimeout(tocCloseTimer);
      tocCloseTimer = window.setTimeout(() => {
        backdrop.removeEventListener('animationend', finish);
        finish();
      }, 220);
    }
  };

  toggle.addEventListener('click', () => {
    if (panel.classList.contains('open')) close();
    else open();
  });
  // 抽屉顶部显式「关闭」按钮：鼠标/触屏直接点按关闭并归还焦点；
  // tabindex=-1 不插进 Tab 序列（保持目录链接间的首尾循环不被拆散），键盘仍用 Esc。
  document.getElementById('toc-close')?.addEventListener('click', () => close());
  // backdrop 点击会把 MouseEvent 传给监听器：显式包一层，避免 close(restoreFocus) 被当成 Event。
  backdrop.addEventListener('click', () => close());
  // 选了某条目录就收起，移动端避免停在抽屉里。此时不把焦点抢回 toggle ——
  // 链接点击的默认动作要跳到锚点，焦点留给目标标题。
  panel
    .querySelectorAll<HTMLAnchorElement>('[data-toc-link]')
    .forEach((a) => a.addEventListener('click', () => close(false)));
  // 抽屉打开时 Tab / Shift+Tab 在面板链接之间循环，不跑到被遮罩挡住的背景里。
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !panel.classList.contains('open')) return;
    const items = [...panel.querySelectorAll<HTMLAnchorElement>('a[href]')];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !panel.contains(active))) {
      e.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus({ preventScroll: true });
    }
    // 用 preventScroll：抽屉内滚动交给面板自身，不让焦点滚动连带拖动被锁定的
    // html（overflow:hidden 仍可被程序化滚动，CI Linux 实测会把背景 scrollY 从 500 拉到 383）。
  });
  // ESC 关闭
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panel.classList.contains('open')) close();
  });
}


export function initTableOfContents(): void {
  initToc();
  initReadingProgress();
  initMobileToc();
}
