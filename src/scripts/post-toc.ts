/**
 * 目录：滚动时高亮当前标题，并让当前项在目录栏内保持可见。
 * 只滚动目录栏自身（不带动页面），体验更顺。
 */
function initToc() {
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

  const setActive = (id: string | null) => {
    for (const [key, a] of map) {
      const on = key === id;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');

      // 让当前项在目录浮层内保持可见；浮层是 fixed 且自带滚动，
      // 用 scrollIntoView 只滚动浮层本身，不改变页面滚动位置。
      if (on && rail) {
        const y = window.scrollY;
        a.scrollIntoView({ block: 'nearest' });
        if (window.scrollY !== y) window.scrollTo(0, y);
      }
    }
  };

  if ('IntersectionObserver' in window) {
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) seen.add(entry.target.id);
          else seen.delete(entry.target.id);
        }
        // 取当前可见且在文档中最靠前的一个
        const active = targets.find((t) => seen.has(t.id));
        setActive(active ? active.id : null);
      },
      { rootMargin: '-15% 0px -70% 0px', threshold: 0 },
    );
    targets.forEach((t) => io.observe(t));
  }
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
function initMobileToc() {
  const toggle = document.getElementById('toc-toggle');
  const panel = document.getElementById('toc-panel');
  const backdrop = document.getElementById('toc-backdrop');
  if (!toggle || !panel || !backdrop) return;

  const open = () => {
    panel.classList.add('open');
    backdrop.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    document.body.classList.add('toc-open');
  };
  const close = () => {
    panel.classList.remove('open');
    backdrop.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('toc-open');
  };

  toggle.addEventListener('click', () => {
    if (panel.classList.contains('open')) close();
    else open();
  });
  backdrop.addEventListener('click', close);
  // 选了某条目录就收起，移动端避免停在抽屉里
  panel
    .querySelectorAll<HTMLAnchorElement>('[data-toc-link]')
    .forEach((a) => a.addEventListener('click', close));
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
