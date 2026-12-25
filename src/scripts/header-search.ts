/**
 * 页头搜索弹层与命令面板（Ctrl/Cmd + K）。
 *
 * 从 Header.astro 内联脚本原样抽出：弹层开合/键盘导航/按需索引逻辑保持逐字不变。
 * 页头带 transition:persist，DOM 跨页复用，所以全局监听（outside / 快捷键 / before-preparation）
 * 通过模块级布尔守卫只绑一次；input 上的监听通过 dataset.inited 防重复。
 */
import {
  announce,
  buildIndex,
  searchIndex,
  highlight,
  formatDateCn,
  type PostIndex,
} from './search';
import { onPageLoad } from './lifecycle';
import { BASE, url } from '../utils/url';
import { vtName } from '../utils/vtName';

  let index: PostIndex[] = [];
  let indexPromise: Promise<PostIndex[]> | null = null;

  /**
   * 按需加载搜索索引。
   *
   * 此前在模块顶层无条件调用 buildIndex()，而页头出现在**每一个**页面上，
   * 于是连 /about/ 与 404 页都会下载整个索引（gzip 约 22.4 KB，占 /about/
   * 该页传输的 13%，且随文章数线性增长）——绝大多数访问者从未用过搜索。
   * 改为首次聚焦或输入时才发起；buildIndex 自身已做 Promise 缓存，
   * 这里再加一层是为了拿到"加载中"的直接句柄，避免重复触发。
   */
  function ensureIndex(): Promise<PostIndex[]> {
    if (!indexPromise) {
      indexPromise = buildIndex().then((data) => {
        index = data;
        return data;
      });
    }
    return indexPromise;
  }

  interface NavTarget {
    label: string;
    href: string;
    hint: string;
  }

  /** 命令面板的静态目标表：页面 / 标签 / 系列 / 专题 */
  interface NavData {
    pages: NavTarget[];
    tags: NavTarget[];
    series: NavTarget[];
    topics: NavTarget[];
  }

  let nav: NavData | null = null;
  let navPromise: Promise<NavData> | null = null;

  /**
   * 按需加载命令面板的静态目标表（/nav.json，几 KB）。
   *
   * 与 ensureIndex 分开是刻意的：空查询只需要这份表，不必为了列这些入口
   * 就把二十多 KB 的正文索引拉下来。失败时静默降级为空表，面板只剩"继续输入"。
   */
  function ensureNav(): Promise<NavData> {
    if (!navPromise) {
      navPromise = fetch(`${BASE}nav.json`)
        .then((res) => {
          if (!res.ok) throw new Error(`nav.json ${res.status}`);
          return res.json() as Promise<NavData>;
        })
        .then((data) => {
          nav = data;
          return data;
        })
        .catch(() => ({ pages: [], tags: [], series: [], topics: [] }));
    }
    return navPromise;
  }

  /* 主题只有两个状态：浅色 / 深色。
     没选过时「默认跟随系统」——它不是一个可停留的第三态，只是初始值：
     系统是深色就直接渲染深色，此后用户点一下按钮就变成显式偏好并存进
     localStorage，不再随系统变。这样按钮永远只做一件事：把当前主题翻过来。 */
  /** 每次页面加载/切换后重新绑定页头交互（页头节点会被重建） */
  export function initHeaderSearch() {
    const container = document.getElementById('header-search');
    if (!container || container.dataset.inited) return;
    container.dataset.inited = 'true';

    const input = container.querySelector('input') as HTMLInputElement;
    const popover = document.getElementById('search-popover')!;
    const listEl = popover.querySelector('.search-popover-list') as HTMLUListElement;
    const emptyEl = popover.querySelector(
      '.search-popover-empty',
    ) as HTMLParagraphElement;
    const moreEl = popover.querySelector(
      '.search-popover-more',
    ) as HTMLAnchorElement;
    const announceEl = document.getElementById('search-announce');
    let activeIndex = -1;

    /**
     * 播报结果条数；无结果时也要出声，否则读屏用户不知道发生了什么。
     * 空查询时列出的是页面/标签/系列入口，文案必须跟着换，不然会说"找到 21 篇文章"。
     */
    function announceResults(count: number, query: string): void {
      announce(
        announceEl,
        query
          ? count === 0
            ? `没有找到与"${query}"相关的文章`
            : `找到 ${count} 篇文章`
          : `列出 ${count} 个页面与标签`,
      );
    }

    function syncActiveDescendant() {
      const items = listEl.querySelectorAll('.search-popover-item');
      const id = activeIndex >= 0 ? items[activeIndex]?.id : undefined;
      if (id) input.setAttribute('aria-activedescendant', id);
      else input.removeAttribute('aria-activedescendant');
      items.forEach((el, i) => {
        const selected = i === activeIndex ? 'true' : 'false';
        el.setAttribute('aria-selected', selected);
      });
      const hintPos = popover.querySelector('[data-hint-pos]');
      if (hintPos) {
        hintPos.textContent = activeIndex >= 0 ? (activeIndex + 1) + ' / ' + items.length : '';
      }
    }

    // 退场结束（或被取消）时收尾：摘掉 .closing，让面板回到 display:none。
    // 持有句柄：重复关闭/重新打开时先摘旧的监听/定时器，避免叠加。
    let endClose: ((event?: Event) => void) | undefined;
    let closeFallback: number | undefined;
    function finishClose() {
      if (endClose) {
        popover.removeEventListener('animationend', endClose);
        popover.removeEventListener('animationcancel', endClose);
      }
      endClose = undefined;
      if (closeFallback) {
        window.clearTimeout(closeFallback);
        closeFallback = undefined;
      }
      popover.classList.remove('closing');
      // 退出 / 重新打开都要清掉 inert，否则面板虽显示却无法聚焦/点击
      popover.inert = false;
    }

    function closePopover() {
      if (!popover.classList.contains('open')) {
        // 已关闭或无内容：不做退场动画，只同步 ARIA（重复调用保持幂等）
        finishClose();
        input.setAttribute('aria-expanded', 'false');
        activeIndex = -1;
        syncActiveDescendant();
        return;
      }
      finishClose();
      popover.classList.remove('open');
      document.getElementById('header-search')?.classList.remove('is-popover-open');
      popover.classList.add('closing');
      // 退场期间面板仍是 display:block（为了播收缩动画），若不设 inert，
      // 浏览器的顺序焦点导航会把 Tab 移进正在消失的选项里 —— 动画一结束
      // 面板变成 display:none，焦点随即掉回 BODY。inert 让关闭中的弹层
      // 立刻退出焦点顺序 / 可点击 / 可访问性树。
      popover.inert = true;
      // 主路径用 animationend/cancel：prefers-reduced-motion 下动画时长被压到
      // 0.01ms，事件立刻触发，不会留下悬空的面板。
      // 只认弹层自身的动画结束：子元素的 animationend 会冒泡上来，需按 target 过滤。
      endClose = (event?: Event) => {
        const target = event?.target as Node | undefined;
        if (target && target !== popover) return;
        finishClose();
      };
      popover.addEventListener('animationend', endClose);
      popover.addEventListener('animationcancel', endClose);
      // 兜底：若动画没播（样式缺失/被禁用/浏览器不支持），animationend 永不触发，
      // 面板会卡在 display:block 的透明态。0.22s 后强制收尾（略晚于 0.14s 动画）。
      closeFallback = window.setTimeout(() => finishClose(), 220);
      input.setAttribute('aria-expanded', 'false');
      activeIndex = -1;
      syncActiveDescendant();
    }

    let uid = 0;

    /**
     * 建一个可选项。id 用单调递增的 uid 而不是它在列表里的下标——
     * 面板分组后下标会在组内重新计数，两组都从 0 开始就会撞 id，
     * aria-activedescendant 于是指向错误的那一项（T-23）。
     */
    function makeOption(target: {
      href: string;
      label: string;
      hint: string;
      slug?: string;
    }): HTMLAnchorElement {
      const link = document.createElement('a');
      link.className = 'search-popover-item';
      link.id = `search-opt-${uid++}`;
      link.setAttribute('role', 'option');
      link.setAttribute('aria-selected', 'false');
      // combobox 模式的规范做法：选项不进 Tab 序列（WAI-ARIA APG 的 combobox 示例同样如此）。
      // 选项是原生 <a href>，天然可聚焦；不加这行，Tab 会从输入框直接跳进第 1 个结果，
      // 而 aria-activedescendant 仍指着旧值，读屏播报与实际焦点不一致（T-22）。
      // 键盘用户的正确路径是方向键 + Enter，鼠标点击不受影响。
      link.tabIndex = -1;
      link.href = target.href;

      const title = document.createElement('span');
      title.className = 'search-popover-title';
      if (target.slug) title.style.viewTransitionName = vtName(target.slug);
      title.textContent = target.label;

      const meta = document.createElement('span');
      meta.className = 'search-popover-meta';
      meta.textContent = target.hint;

      link.append(title, meta);
      return link;
    }

    /** 建一个组：组标题与组内选项都挂在这个 <ul role="group"> 之下 */
    function makeGroup(label: string, targets: {
      href: string;
      label: string;
      hint: string;
      slug?: string;
    }[]): HTMLLIElement {
      // 只能有一个 listbox（input 的 aria-controls 指着它），所以组是 listbox 的孙节点，
      // 中间必须垫一层 role="presentation" 的 <li>，否则 <ul> 不能直接嵌在 <ul> 里。
      const holder = document.createElement('li');
      holder.setAttribute('role', 'presentation');

      const group = document.createElement('ul');
      group.className = 'search-popover-group';
      group.setAttribute('role', 'group');
      const labelId = `search-group-${uid++}`;
      group.setAttribute('aria-labelledby', labelId);

      const heading = document.createElement('li');
      heading.className = 'search-popover-group-label';
      heading.id = labelId;
      heading.setAttribute('role', 'presentation');
      heading.textContent = label;
      group.appendChild(heading);

      for (const target of targets) {
        const item = document.createElement('li');
        item.setAttribute('role', 'presentation');
        item.appendChild(makeOption(target));
        group.appendChild(item);
      }

      holder.appendChild(group);
      return holder;
    }

    /** 空查询时的面板：页面 / 标签 / 系列 / 专题四组静态入口 */
    function renderNav(data: NavData) {
      listEl.replaceChildren();
      moreEl.hidden = true;
      activeIndex = -1;

      // 专题排在最后：前 8 项是页面这一点被 check 当作方向键跨组的锚点，
      // 而专题是四组里最少人用的，往后放不挡路。
      const groups: [string, { href: string; label: string; hint: string }[]][] = [
        ['页面', data.pages],
        ['标签', data.tags],
        ['系列', data.series],
        ['专题', data.topics],
      ];
      let count = 0;
      for (const [label, targets] of groups) {
        if (!targets.length) continue;
        count += targets.length;
        listEl.appendChild(makeGroup(label, targets));
      }

      emptyEl.hidden = true;
      listEl.hidden = count === 0;
      if (count === 0) {
        emptyEl.textContent = '输入关键词搜索文章';
        emptyEl.hidden = false;
      }
      announceResults(count, '');
      finishClose();
      popover.classList.add('open');
      container?.classList.add('is-popover-open');
      input.setAttribute('aria-expanded', 'true');
      syncActiveDescendant();
    }

    async function render(query: string) {
      // 空查询走静态目标表，不碰正文索引——这正是命令面板比"纯搜索"便宜的地方
      if (!query) {
        if (input.value.trim() !== query) return;
        renderNav(nav ?? (await ensureNav()));
        // 等表的时候用户可能又敲了字，那就让后到的那次渲染接管
        if (input.value.trim() !== query) return;
        return;
      }
      // 索引此刻可能仍在路上：先等它就绪，否则会把"还没加载完"误报成"没有结果"
      await ensureIndex();
      // 等待期间输入可能已被清空或改写，此时这次渲染已过期
      if (input.value.trim() !== query || !query) return;
      const items = searchIndex(index, query);
      listEl.replaceChildren();
      moreEl.hidden = true;
      activeIndex = -1;

      if (items.length === 0) {
        emptyEl.hidden = false;
        emptyEl.textContent = '没有找到相关文章';
        listEl.hidden = true;
        announceResults(0, query);
      } else {
        emptyEl.hidden = true;
        listEl.hidden = false;
        announceResults(items.length, query);
        for (const { post } of items.slice(0, 6)) {
          const li = document.createElement('li');
          li.setAttribute('role', 'presentation');
          const link = makeOption({
            href: url(`/posts/${post.slug}/`),
            label: post.title,
            hint: `${formatDateCn(post.date)}${
              post.tags.length ? ` · ${post.tags.join(' / ')}` : ''
            }`,
            slug: post.slug,
          });
          highlight(
            link.querySelector('.search-popover-title') as HTMLElement,
            post.title,
            query,
          );
          li.appendChild(link);
          listEl.appendChild(li);
        }
        const searchUrl = new URL(url('/search/'), window.location.origin);
        searchUrl.searchParams.set('q', query);
        moreEl.href = searchUrl.toString();
        moreEl.textContent = `查看全部 ${items.length} 条结果`;
        moreEl.hidden = false;
      }
      finishClose();
      popover.classList.add('open');
      input.setAttribute('aria-expanded', 'true');
      syncActiveDescendant();
    }

    let timer: number | undefined;
    input.addEventListener('input', () => {
      window.clearTimeout(timer);
      const q = input.value.trim();
      // 清空 = 回到面板（页面/标签/系列入口），而不是把弹层收起来。
      // 这是命令面板的入口态：Ctrl/Cmd+K 打开后什么都没输时，也得有东西可看。
      timer = window.setTimeout(() => void render(q), q ? 120 : 0);
    });

    input.addEventListener('focus', () => {
      // 聚焦即预取：用户开始输入时索引通常已就绪，兼顾"不浪费字节"与"首次搜索不慢"
      void ensureIndex();
      void render(input.value.trim());
    });

    // 导航切换时用“立即收起”而不是 0.14s pop-out：页头是 transition:persist 的，
    // 若等新页 page-load 再触发 closePopover，旧弹层会在新页面标题上再淡出一次
    // （截图实测：新文章页第一帧仍叠着正在 pop-out 的结果面板），这就是
    // “搜索栏跳转后动画抽搐”的根因之一。
    function hidePopoverImmediately() {
      finishClose();
      popover.classList.remove('open', 'closing');
      document.getElementById('header-search')?.classList.remove('is-popover-open');
      popover.inert = false;
      input.setAttribute('aria-expanded', 'false');
      activeIndex = -1;
      syncActiveDescendant();
    }

    // 外部（点击别处）请求关闭时走带动画的 closePopover；
    // 导航前（before-preparation / page-load 兜底）请求关闭时带 detail.immediate 直接藏。
    container.addEventListener('search:close', (event) => {
      const immediate = (event as CustomEvent<{ immediate?: boolean }>).detail?.immediate === true;
      if (immediate) hidePopoverImmediately();
      else closePopover();
    });

    input.addEventListener('keydown', (event) => {
      // Tab 是「离开这个控件」的信号：收起弹层，但**不能** preventDefault——
      // 焦点要能正常移到下一个元素。选项既然已是 tabindex=-1，Tab 不会落进结果列表。
      if (event.key === 'Tab') {
        closePopover();
        return;
      }
      if (event.key === 'Escape') {
        // Esc 只负责退出面板：输入框里的字是用户自己敲的，不该被顺手擦掉。
        //（此前这里会把值还原成聚焦时的快照，等于把用户输入当成临时状态，反直觉）
        closePopover();
        return;
      }
      if (event.key === 'Enter') {
        const items = listEl.querySelectorAll('.search-popover-item');
        if (activeIndex >= 0 && items[activeIndex]) {
          (items[activeIndex] as HTMLAnchorElement).click();
          return;
        }
        // 空查询 + 没有高亮项：面板展示的是入口列表，回车没有"第一篇文章"可跳
        const q = input.value.trim();
        if (!q) return;
        // 直接回车时索引可能尚未加载完，必须等它，否则会误跳到搜索页
        void ensureIndex().then(() => {
          const hits = searchIndex(index, q);
          if (hits.length) {
            window.location.href = url(`/posts/${hits[0].post.slug}/`);
          } else {
            const searchUrl = new URL(url('/search/'), window.location.origin);
            searchUrl.searchParams.set('q', q);
            window.location.href = searchUrl.toString();
          }
        });
        return;
      }
      const isArrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
      // Home / End 是长列表的基本礼貌：21 个入口靠方向键点 20 次并不现实
      const isJump = event.key === 'Home' || event.key === 'End';
      if (isArrow || isJump) {
        const items = listEl.querySelectorAll('.search-popover-item');
        if (!items.length) return;
        event.preventDefault();
        if (event.key === 'ArrowDown') {
          activeIndex = Math.min(activeIndex + 1, items.length - 1);
        } else if (event.key === 'ArrowUp') {
          activeIndex = Math.max(activeIndex - 1, 0);
        } else if (event.key === 'Home') {
          activeIndex = 0;
        } else {
          activeIndex = items.length - 1;
        }
        items.forEach((el, i) => el.classList.toggle('active', i === activeIndex));
        (items[activeIndex] as HTMLElement).scrollIntoView({ block: 'nearest' });
        syncActiveDescendant();
      }
    });
  }


  // 客户端切换页面后，保持导航高亮与当前页一致
  export function updateNav() {
    const path = window.location.pathname;
    const home = url('/');
    document.querySelectorAll('.site-nav a').forEach((a) => {
      const href = a.getAttribute('href') || home;
      const active = href === home ? path === home : path.startsWith(href);
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  // 导航开始前收起搜索：弹层属于“当前页”的临时浮层，必须在旧页快照前消失。
  // 若拖到新页 page-load 才关，header persist 后会在新页面上再播 0.14s pop-out；
  // 同时把聚焦态的输入框立刻收回半宽（禁止这一次的 width 过渡），避免跳转后
  // 搜索框在新页面标题上一边变窄一边淡出，观感像抽搐。
  let navCloseBound = false;
  function bindSearchNavigationClose() {
    if (navCloseBound) return;
    navCloseBound = true;
    document.addEventListener('astro:before-preparation', () => {
      const container = document.getElementById('header-search');
      if (!container) return;
      container.classList.add('is-navigating');
      const input = container.querySelector<HTMLInputElement>('.header-search-input');
      input?.blur();
      container.dispatchEvent(
        new CustomEvent('search:close', { bubbles: false, detail: { immediate: true } }),
      );
    });
  }

  let outsideBound = false;
  function bindOutsideClick() {
    if (outsideBound) return;
    outsideBound = true;
    document.addEventListener('pointerdown', (event) => {
      const container = document.getElementById('header-search');
      if (!container || container.contains(event.target as Node)) return;
      // 只移除 .open 会让 aria-expanded 停在 "true"（读屏用户以为面板还开着）。
      // 统一走 closePopover() —— 那是 initHeader 闭包里的同一个函数，
      // 这里通过派发一个"请求关闭"的自定义事件来调用它，避免复制一份关闭逻辑。
      container.dispatchEvent(new CustomEvent('search:close', { bubbles: false }));
    });
  }

  /**
   * Ctrl/Cmd + K 打开搜索。
   * 绑定在 document 上（客户端路由切换后 document 对象保留，只需绑一次），
   * 但每次触发都重新查询当前页头的输入框——页头节点每页都会重建。
   */
  let shortcutBound = false;
  function bindSearchShortcut() {
    if (shortcutBound) return;
    shortcutBound = true;
    document.addEventListener('keydown', (event) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() !== 'k') return;
      // 浏览器默认会把 Ctrl/Cmd + K 送给地址栏，必须拦下来
      event.preventDefault();

      const input =
        document.querySelector<HTMLInputElement>('.header-search-input');
      // 窄屏下页头搜索框被隐藏（getClientRects 为空），此时改跳搜索页
      if (input && input.getClientRects().length > 0) {
        input.focus();
        input.select();
        // 把面板带出来。这里**不能**按"有关键词才带"来写：输入框可能本来就聚焦着
        //（比如刚按 Esc 收起面板），此时 focus() 不会再触发 focus 事件，
        // 按一次 Ctrl/Cmd+K 就会毫无反应。空值时 input 事件走的是入口面板，同样正确。
        input.dispatchEvent(new Event('input'));
      } else {
        window.location.href = url('/search/');
      }
    });
  }


// 每次导航后同步搜索弹层兜底与当前页高亮（页头 persist 不重建 DOM）
onPageLoad(() => {
  initHeaderSearch();
  updateNav();
  bindOutsideClick();
  bindSearchShortcut();
  bindSearchNavigationClose();
  // 兜底：若某些整页/无准备阶段的路径让弹层跨页残留，同样不播退场动画，直接藏。
  const searchContainer = document.getElementById('header-search');
  if (searchContainer) {
    searchContainer.classList.remove('is-navigating');
    searchContainer.dispatchEvent(new CustomEvent('search:close', { bubbles: false, detail: { immediate: true } }));
  }
});
