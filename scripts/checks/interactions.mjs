import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkExternalLinks } from './external-links.mjs';

/** 文章工具条、随机阅读与滚动守卫 */
export async function runInteractionChecks({
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
}) {
  // ---- T-38 文末工具条：复制 canonical / 系统分享 ----
  // ① 服务端产物：无 JS 时两块都带 hidden，且 data-url 已由服务端算好
  {
    const t38Html = await (
      await fetch(`${BASE}/posts/blog-build-notes/`)
    ).text();
    const canonical =
      (/<link rel="canonical" href="([^"]+)"/.exec(t38Html) || [])[1] || '';
    const actionsSeg = (/<div class="post-actions"[\s\S]*?<\/div>/.exec(
      t38Html,
    ) || [''])[0];
    const buttons = [...actionsSeg.matchAll(/<button\b[^>]*>/g)].map(
      (m) => m[0],
    );
    const copyTag = buttons.find((tag) => tag.includes('data-copy-link')) || '';
    const shareTag = buttons.find((tag) => /\bdata-share\b/.test(tag)) || '';
    check(
      'T-38 无 JS 时工具条与两个按钮都隐藏',
      /<div class="post-actions"[^>]*\bhidden\b/.test(actionsSeg) &&
        buttons.length === 2 &&
        buttons.every((tag) => /\bhidden\b/.test(tag)),
      `buttons=${buttons.length} hidden=${buttons.filter((t) => /\bhidden\b/.test(t)).length}`,
    );
    check(
      'T-38 服务端 data-url 就是 canonical',
      !!canonical &&
        !!copyTag &&
        !!shareTag &&
        copyTag.includes(`data-url="${canonical}"`) &&
        shareTag.includes(`data-url="${canonical}"`) &&
        !/[?#]/.test(canonical),
      canonical || '未找到 canonical',
    );
    check(
      'T-38 工具条带 aria-live 状态区',
      /data-action-status[^>]*aria-live="polite"/.test(actionsSeg) ||
        /aria-live="polite"[^>]*data-action-status/.test(actionsSeg),
      actionsSeg ? '有' : '未找到工具条',
    );
  }

  // ② 浏览器交互：分享 API 必须在页面脚本执行前打桩，否则按钮不会绑定监听
  const t38Init = `
  Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: async (data) => { window.__shared = data; },
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    get: () => ({ writeText: async (text) => { window.__copied = text; } }),
  });
`;

  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const initial = await evaluate(
        cdp,
        `(() => {
        const actions = document.querySelector('[data-post-actions]');
        const copy = document.querySelector('[data-copy-link]');
        const share = document.querySelector('[data-share]');
        return {
          actionsHidden: actions?.hidden,
          copyHidden: copy?.hidden,
          shareHidden: share?.hidden,
          copyTag: copy?.tagName,
          shareTag: share?.tagName,
          copyUrl: copy?.dataset.url || '',
          canonical: document.querySelector('link[rel="canonical"]')?.href || '',
          pageTitle: document.title,
          live: !!actions?.querySelector('[data-action-status][aria-live="polite"]'),
        };
      })()`,
      );
      check(
        `${label}: JS 就绪后复制按钮出现且可聚焦`,
        initial.copyHidden === false &&
          initial.actionsHidden === false &&
          initial.copyTag === 'BUTTON' &&
          initial.live,
        `actions=${initial.actionsHidden} copy=${initial.copyHidden} tag=${initial.copyTag}`,
      );
      check(
        `${label}: 支持 Web Share 时分享按钮出现`,
        initial.shareHidden === false && initial.shareTag === 'BUTTON',
        `share.hidden=${initial.shareHidden}`,
      );
      check(
        `${label}: data-url 精确等于 canonical`,
        !!initial.canonical &&
          initial.copyUrl === initial.canonical &&
          !/[?#]/.test(initial.copyUrl),
        initial.copyUrl,
      );

      const copied = await evaluate(
        cdp,
        `(async () => {
        const btn = document.querySelector('[data-copy-link]');
        btn.focus();
        btn.click();
        await new Promise((r) => setTimeout(r, 120));
        return {
          text: window.__copied,
          status: document.querySelector('[data-action-status]')?.textContent || '',
          label: btn.querySelector('[data-copy-label]')?.textContent.trim() || '',
          copiedClass: btn.classList.contains('copied'),
          focused: document.activeElement === btn,
        };
      })()`,
      );
      check(
        `${label}: 复制写入的文本精确等于 canonical`,
        copied.text === initial.canonical && copied.focused,
        `copied=${copied.text} focused=${copied.focused}`,
      );
      check(
        `${label}: 复制成功有 aria-live 播报与按钮反馈`,
        copied.status === '链接已复制' &&
          copied.label === '已复制' &&
          copied.copiedClass,
        `status=${copied.status} label=${copied.label}`,
      );

      await sleep(1700);
      const restored = await evaluate(
        cdp,
        `(() => {
        const btn = document.querySelector('[data-copy-link]');
        return {
          label: btn.querySelector('[data-copy-label]')?.textContent.trim() || '',
          copiedClass: btn.classList.contains('copied'),
        };
      })()`,
      );
      check(
        `${label}: 1.6 秒后复制按钮恢复`,
        restored.label === '复制链接' && !restored.copiedClass,
        `label=${restored.label} copied=${restored.copiedClass}`,
      );

      const shared = await evaluate(
        cdp,
        `(async () => {
        document.querySelector('[data-action-status]').textContent = '';
        document.querySelector('[data-share]').click();
        await new Promise((r) => setTimeout(r, 120));
        return {
          payload: window.__shared || null,
          status: document.querySelector('[data-action-status]')?.textContent || '',
        };
      })()`,
      );
      check(
        `${label}: 分享调用传入 {title,url}`,
        shared.payload?.url === initial.canonical &&
          shared.payload?.title ===
            initial.pageTitle.replace(/ · Azain$/, '') &&
          shared.status === '',
        JSON.stringify(shared.payload),
      );

      const fallback = await evaluate(
        cdp,
        `(async () => {
        window.__copied = '';
        document.querySelector('[data-action-status]').textContent = '';
        Object.defineProperty(navigator, 'share', {
          configurable: true,
          value: async () => { throw new Error('share unavailable'); },
        });
        document.querySelector('[data-share]').click();
        await new Promise((r) => setTimeout(r, 150));
        return {
          text: window.__copied,
          status: document.querySelector('[data-action-status]')?.textContent || '',
        };
      })()`,
      );
      check(
        `${label}: 分享失败回退复制并播报`,
        fallback.text === initial.canonical &&
          fallback.status.includes('分享不可用'),
        `status=${fallback.status}`,
      );

      const aborted = await evaluate(
        cdp,
        `(async () => {
        document.querySelector('[data-action-status]').textContent = '';
        window.__copied = '';
        Object.defineProperty(navigator, 'share', {
          configurable: true,
          value: async () => { throw new DOMException('cancel', 'AbortError'); },
        });
        document.querySelector('[data-share]').click();
        await new Promise((r) => setTimeout(r, 150));
        return {
          status: document.querySelector('[data-action-status]')?.textContent || '',
          copied: window.__copied || '',
        };
      })()`,
      );
      check(
        `${label}: 取消分享静默不报错`,
        aborted.status === '' && aborted.copied === '',
        `status=${aborted.status} copied=${aborted.copied}`,
      );

      const copyFailed = await evaluate(
        cdp,
        `(async () => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          get: () => ({ writeText: async () => { throw new Error('denied'); } }),
        });
        document.querySelector('[data-copy-link]').click();
        await new Promise((r) => setTimeout(r, 150));
        return document.querySelector('[data-action-status]')?.textContent || '';
      })()`,
      );
      check(
        `${label}: 复制失败播报可操作提示`,
        copyFailed === '复制失败，请从地址栏复制',
        copyFailed,
      );
    },
    '文章页分享工具条',
    { initScript: t38Init },
  );

  // ---- T-39 随机阅读：/random.json 与页脚「随便看看」----
  // ① 数据源与 sitemap 的文章集合完全一致（draft/未来文章不得混入）
  const t39Res = await fetch(`${BASE}/random.json`);
  const t39Posts = await t39Res.json().catch(() => null);
  const t39Sitemap = await (await fetch(`${BASE}/sitemap-0.xml`)).text();
  const t39SitemapPaths = [...t39Sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => new URL(m[1]).pathname)
    .filter((p) => /^\/posts\/[^/]+\/$/.test(p))
    .sort();
  const t39Paths = Array.isArray(t39Posts)
    ? t39Posts.map((p) => new URL(p.href, BASE).pathname).sort()
    : [];
  {
    const missing = t39SitemapPaths.filter((p) => !t39Paths.includes(p));
    const extra = t39Paths.filter((p) => !t39SitemapPaths.includes(p));
    check(
      'T-39 /random.json 与 sitemap 文章集合一致',
      t39Res.ok &&
        Array.isArray(t39Posts) &&
        t39Posts.length > 1 &&
        missing.length === 0 &&
        extra.length === 0,
      `status=${t39Res.status} 条目=${t39Paths.length}/${t39SitemapPaths.length} 缺=${missing.slice(0, 3).join(',') || '无'} 多=${extra.slice(0, 3).join(',') || '无'}`,
    );
  }

  // ② 无 JS 的服务端 HTML：href 是归档页，随机数据源另放在 data 属性
  {
    const footerOf = async (path) => {
      const html = await (await fetch(`${BASE}${path}`)).text();
      return (/<a class="footer-random"[\s\S]*?<\/a>/.exec(html) || [''])[0];
    };
    const onPost = await footerOf(
      t39Posts?.[0] ? new URL(t39Posts[0].href, BASE).pathname : '/',
    );
    const onHome = await footerOf('/');
    const ok = (tag) =>
      /href="[^"]*\/archive\/"/.test(tag) &&
      /\bdata-random-post\b/.test(tag) &&
      /data-random-src="[^"]*\/random\.json"/.test(tag);
    check(
      'T-39 页脚退路是无 JS 可用的归档页',
      ok(onPost) && ok(onHome),
      `article=${ok(onPost)} home=${ok(onHome)}`,
    );
  }

  // ③ 浏览器：加载时不请求；点击后不跳回当前页
  const t39Start = t39Posts?.[0]
    ? new URL(t39Posts[0].href, BASE).pathname
    : '/posts/hello-world/';
  const t39ExpectedTarget = t39Posts?.[1]
    ? new URL(t39Posts[1].href, BASE).pathname
    : '';
  await runPage(
    `${BASE}${t39Start}`,
    async (cdp, label) => {
      const before = await evaluate(
        cdp,
        `(() => {
        const link = document.querySelector('[data-random-post]');
        return {
          href: link?.getAttribute('href') || '',
          ready: link?.dataset.ready || '',
          randomRequests: performance.getEntriesByType('resource')
            .filter((e) => e.name.includes('/random.json')).length,
        };
      })()`,
      );
      check(
        `${label}: 页面加载时不预取 random.json`,
        before.randomRequests === 0 && before.ready === '1',
        `requests=${before.randomRequests} ready=${before.ready}`,
      );

      const result = await evaluate(
        cdp,
        `(async () => {
        Math.random = () => 0;
        document.querySelector('[data-random-post]').click();
        for (let i = 0; i < 40; i++) {
          if (location.pathname !== ${JSON.stringify(t39Start)}) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        await new Promise((r) => setTimeout(r, 900));
        return {
          path: location.pathname,
          randomRequests: performance.getEntriesByType('resource')
            .filter((e) => e.name.includes('/random.json')).length,
          hasArticle: !!document.querySelector('.post-title'),
        };
      })()`,
      );
      check(
        `${label}: 点击后随机到另一篇文章`,
        result.path === t39ExpectedTarget && result.hasArticle,
        `${result.path}（期望 ${t39ExpectedTarget}）`,
      );
      check(
        `${label}: 只有点击后才请求 random.json`,
        result.randomRequests >= 1,
        `requests=${result.randomRequests}`,
      );
    },
    '随机阅读-点击',
  );

  // ⑤ 真实鼠标点击后必须停在文章顶部
  // 上面几条用的是 element.click()：程序化点击不会让链接获得焦点，
  // 而这个问题恰恰是「链接拿到焦点 + 页脚 transition:persist 留在文档最底部」
  // 让浏览器为保持聚焦元素可见而把视口拉到底。只有 CDP 真实输入才能复现，
  // 所以必须单开一条，别合并进 ③。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const pos = await evaluate(
        cdp,
        `(() => {
        const a = document.querySelector('[data-random-post]');
        a.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = a.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, start: Math.round(scrollY) };
      })()`,
      );
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', {
          type,
          x: pos.x,
          y: pos.y,
          button: 'left',
          clickCount: 1,
        });
      }
      await sleep(2500);
      const after = await evaluate(
        cdp,
        `({ path: location.pathname, y: Math.round(scrollY) })`,
      );
      check(
        `${label}: 鼠标点「随便看看」后停在文章顶部`,
        pos.start > 100 && after.y <= 4 && after.path !== '/',
        `起点 y=${pos.start} → 终 y=${after.y} path=${after.path}`,
      );
    },
    '随机阅读-真实点击落点',
  );

  // ⑥ 换页滚动守卫：persist 容器里获得焦点的链接，换页后不能把视口拉到页面底部
  // 根因见 src/scripts/scrollGuard.ts：页脚带 transition:persist，跨页保留在文档
  // 最底部；点它里面的链接后 Astro 的 restoreFocus 会把焦点还给那个仍在页底的
  // 链接，浏览器为保持聚焦元素可见就把视口重新拉到底。
  // 与 ⑤ 一样必须用 CDP 真实输入：程序化 .click() 不给链接焦点，复现不出来。
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const pos = await evaluate(
        cdp,
        `(() => {
        const a = document.querySelector('a.footer-rss-text');
        a.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = a.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, start: Math.round(scrollY) };
      })()`,
      );
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', {
          type,
          x: pos.x,
          y: pos.y,
          button: 'left',
          clickCount: 1,
        });
      }
      await sleep(2600);
      const after = await evaluate(
        cdp,
        `({ path: location.pathname, y: Math.round(scrollY), maxY: Math.round(document.documentElement.scrollHeight - innerHeight) })`,
      );
      check(
        `${label}: 点页脚「RSS 订阅」后停在订阅页顶部`,
        after.path === '/subscribe/' && after.y <= 4,
        `起点 y=${pos.start} → ${after.path} y=${after.y}/${after.maxY}`,
      );
    },
    '换页滚动-页脚链接',
  );

  // ⑦ 键盘聚焦页面底部的翻页按钮后立刻回车，换页后同样不能滚偏
  // 这条与 ⑥ 是两个独立机制：焦点在页脚之外（分页器在 main 里），走的是
  // 「平滑滚动把聚焦元素带进视口」的动画与换页重叠 —— html 上有
  // scroll-behavior: smooth，动画没跑完就换页，残余动画把新页滚偏。
  // 实测未修复时首页 → /page/2/ 落在 y=129（抖动区间 15–229）。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      await evaluate(cdp, `window.scrollTo({ top: 0, behavior: 'instant' })`);
      await sleep(350);
      const focused = await evaluate(
        cdp,
        `(() => {
        const a = document.querySelector('a.page-btn[data-dir=next]');
        if (!a) return false;
        a.focus();
        return document.activeElement === a;
      })()`,
      );
      // 不等待：竞态正是「聚焦后立刻回车」才出现，加 sleep 就复现不了了
      for (const type of ['keyDown', 'keyUp']) {
        await cdp.send('Input.dispatchKeyEvent', {
          type,
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
      }
      await sleep(3000);
      const after = await evaluate(
        cdp,
        `({ path: location.pathname, y: Math.round(scrollY) })`,
      );
      check(
        `${label}: 键盘聚焦翻页按钮后立刻回车，停在下一页顶部`,
        focused && after.path === '/page/2/' && after.y <= 4,
        `focus=${focused} → ${after.path} y=${after.y}`,
      );
    },
    '换页滚动-键盘翻页',
  );

  // ⑦b 平滑滚动动画正在飞行时换页，落点同样必须在顶部
  // 这条走的是第三条链路（见 src/scripts/scrollGuard.ts 注释 3）：点击那一刻页面上
  // 有平滑滚动在飞（这里用 scrollTo(0, scrollHeight) 启动它），换页时动画被 router 的
  // 归零打断，浏览器会在 astro:page-load **之后的一帧**把视口补回偏移量。
  // 实测未修复时 /posts/docs-for-strangers/ 滚到底再点页头品牌 → / y=104（104/160/160）。
  // 修复点只能在 page-load 之后钳制，所以这条专门守护那段代码。
  await runPage(
    `${BASE}/posts/docs-for-strangers/`,
    async (cdp, label) => {
      const pos = await evaluate(
        cdp,
        `(async () => {
        // html 上有 scroll-behavior: smooth，这一句启动的是动画而非瞬跳，
        // 「动画与换页重叠」正是要复现的现场，不能改成 instant。
        scrollTo(0, document.documentElement.scrollHeight);
        await new Promise((r) => requestAnimationFrame(r));
        const a = document.querySelector('.wordmark');
        const b = a.getBoundingClientRect();
        return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
      })()`,
      );
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', {
          type,
          x: pos.x,
          y: pos.y,
          button: 'left',
          clickCount: 1,
        });
      }
      await sleep(2600);
      const after = await evaluate(
        cdp,
        `({ path: location.pathname, y: Math.round(scrollY), maxY: Math.round(document.documentElement.scrollHeight - innerHeight) })`,
      );
      check(
        `${label}: 平滑滚动飞行中点页头品牌，落在首页顶部`,
        after.path === '/' && after.y <= 4,
        `目标 ${after.path} y=${after.y}/${after.maxY}`,
      );
    },
    '换页滚动-飞行中换页',
  );

  // ⑦c 上面的钳制不能误伤「返回上一页」：traverse 要还原历史滚动位置
  // 与 ⑦b 是同一套代码的两面：钳制条件必须放过 navigationType === 'traverse',
  // 否则用户滚到文章中间按后退，回来会被强行拉到顶部。
  await runPage(
    `${BASE}/posts/docs-for-strangers/`,
    async (cdp, label) => {
      await evaluate(cdp, `window.scrollTo({ top: 900, behavior: 'instant' })`);
      await sleep(200);
      const pos = await evaluate(
        cdp,
        `(() => {
        const a = document.querySelector('.wordmark');
        const b = a.getBoundingClientRect();
        return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
      })()`,
      );
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', {
          type,
          x: pos.x,
          y: pos.y,
          button: 'left',
          clickCount: 1,
        });
      }
      await sleep(2500);
      await evaluate(cdp, `history.back()`);
      await sleep(2500);
      const back = await evaluate(
        cdp,
        `({ path: location.pathname, y: Math.round(scrollY) })`,
      );
      check(
        `${label}: 后退回文章页还原滚动位置（钳制不误伤 traverse）`,
        back.path === '/posts/docs-for-strangers/' && back.y >= 860,
        `${back.path} y=${back.y}（期望 ≥860，离开时 900）`,
      );
    },
    '换页滚动-返回还原',
  );

  // ⑧ 清单拉取失败：退回归档页
  await runPage(
    `${BASE}${t39Start}`,
    async (cdp, label) => {
      await evaluate(
        cdp,
        `(() => {
        window.fetch = () => Promise.reject(new Error('offline'));
        document.querySelector('[data-random-post]').click();
        return true;
      })()`,
      );
      // 退路是 location.assign()，整页导航会让当前执行上下文失效；
      // 必须在 Node 侧等新文档加载完，再单独取一次 location.pathname。
      await sleep(2500);
      const result = await evaluate(
        cdp,
        `({ path: location.pathname, hasArchive: !!document.querySelector('.archive, .archive-list, main') })`,
      );
      check(
        `${label}: fetch 失败落到归档页`,
        result.path === '/archive/' && result.hasArchive,
        result.path,
      );
    },
    '随机阅读-失败退路',
  );
}
