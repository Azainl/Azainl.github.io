import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkExternalLinks } from './external-links.mjs';

/** 导航、主题、搜索与页面基础行为 */
export async function runNavigationChecks({
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
}) {
  const baseChecks = (cdp, label, { dark = false } = {}) =>
    evaluate(
      cdp,
      `(async () => {
    const out = {};
    out.hOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    out.title = document.title;
    out.h1 = document.querySelector('h1')?.textContent.trim().slice(0, 24);
    out.navWrap = (() => {
      const nav = document.querySelector('.site-nav');
      return nav ? nav.getBoundingClientRect().height > 64 : null;
    })();
    out.fonts = {
      geist: document.fonts.check('400 16px "Geist Variable"'),
      serif: document.fonts.check('650 32px "Source Serif 4 Variable"'),
    };
    out.darkApplied = document.documentElement.classList.contains('dark');
    out.images = [...document.images].map(i => i.currentSrc || i.src);
    return out;
  })()`,
    ).then((r) => {
      check(`${label}: 无横向溢出`, !r.hOverflow);
      check(`${label}: 标题`, r.title.length > 0, r.title);
      check(`${label}: H1 存在`, !!r.h1, r.h1);
      check(`${label}: 导航单行`, r.navWrap === false, String(r.navWrap));
      check(`${label}: Geist 字体加载`, r.fonts.geist);
      check(`${label}: Source Serif 4 加载`, r.fonts.serif);
      check(`${label}: 深色主题生效`, r.darkApplied === dark);
    });

  await runPage(
    `${BASE}/`,
    (cdp, label) => baseChecks(cdp, label, { dark: false }),
    '首页-浅色',
    {},
  );
  await runPage(
    `${BASE}/`,
    (cdp, label) => baseChecks(cdp, label, { dark: true }),
    '首页-深色',
    { dark: true },
  );
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    (cdp, label) => baseChecks(cdp, label),
    '文章页',
  );
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
    const prose = document.querySelector('.prose');
    return {
      hasProse: !!prose,
      codeBlocks: prose ? prose.querySelectorAll('.astro-code').length : 0,
      tables: prose ? prose.querySelectorAll('table').length : 0,
      pCount: prose ? prose.querySelectorAll('p').length : 0,
    };
  })()`,
      );
      check(`${label}: 正文容器`, r.hasProse);
      check(`${label}: 代码块高亮`, r.codeBlocks >= 1, `${r.codeBlocks} 个`);
      check(`${label}: 表格渲染`, r.tables >= 1, `${r.tables} 个`);
      check(`${label}: 段落数量`, r.pCount >= 4, `${r.pCount} 段`);
    },
    '文章页',
  );
  // 引文块里守纵向的两件事，横向不管（引文保持左对齐，不做水平居中）。
  // 曾经的真实 bug：.prose p 带 margin-bottom: 1.3em 而 margin-top 是 0，
  // 引文里的 <p> 继承了下外边距 → 实测 1440 宽下上方留白 25.75px、
  // 下方 50.55px，墨迹整体上浮 12.4px。修法是给 :last-child 去掉下外边距。
  // 所以这里守：上下留白相等、墨迹垂直中点对齐容器中点。
  // 另外守一条横向的间接约束——竖线是 ::before 绝对定位在 0.6rem，
  // 文字从 padding-left 起；左内边距一旦被改成和右边对称，线就会贴字。
  await runPage(
    `${BASE}/posts/why-i-write/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
    const bqs = [...document.querySelectorAll('.prose blockquote')];
    return {
      blockquotes: bqs.length,
      detail: bqs.map((bq) => {
        const cs = getComputedStyle(bq);
        const box = bq.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(bq);
        const rects = [...range.getClientRects()];
        if (!rects.length) return { empty: true };
        const inkTop = Math.min(...rects.map((x) => x.top));
        const inkBottom = Math.max(...rects.map((x) => x.bottom));
        return {
          gapAbove: inkTop - box.top,
          gapBelow: box.bottom - inkBottom,
          midDeltaV: (inkTop + inkBottom) / 2 - (box.top + box.bottom) / 2,
        };
      }),
    };
  })()`,
      );
      check(`${label}: 引用渲染`, r.blockquotes >= 1, `${r.blockquotes} 个`);
      const ok = r.detail.filter((d) => !d.empty);
      const badV = ok.filter((d) => Math.abs(d.gapAbove - d.gapBelow) > 1);
      const badMid = ok.filter((d) => Math.abs(d.midDeltaV) > 1);
      check(
        `${label}: 引文上下留白相等`,
        ok.length > 0 && badV.length === 0,
        badV.length
          ? `${badV.length} 块不等（上=${badV[0].gapAbove.toFixed(1)}px 下=${badV[0].gapBelow.toFixed(1)}px）`
          : `${ok.length} 块全部相等（${ok[0]?.gapAbove.toFixed(1)}px）`,
      );
      check(
        `${label}: 引文墨迹垂直居中`,
        ok.length > 0 && badMid.length === 0,
        badMid.length
          ? `${badMid.length} 块偏差 ${badMid.map((d) => d.midDeltaV.toFixed(1)).join(',')}px`
          : `${ok.length} 块偏差 0`,
      );
    },
    '引用页面',
  );
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    const btn = document.getElementById('theme-toggle');
    const before = document.documentElement.classList.contains('dark');
    btn.click();
    await new Promise(r => setTimeout(r, 80));
    const after1 = document.documentElement.classList.contains('dark');
    const stored1 = localStorage.getItem('theme');
    btn.click();
    await new Promise(r => setTimeout(r, 80));
    const after2 = document.documentElement.classList.contains('dark');
    const stored2 = localStorage.getItem('theme');
    return { before, after1, stored1, after2, stored2 };
  })()`,
      );
      check(
        `${label}: 首次点击关闭深色`,
        r.before === true && r.after1 === false,
      );
      check(`${label}: 再次点击恢复深色`, r.after2 === true);
      check(
        `${label}: localStorage 同步`,
        r.stored1 === 'light' && r.stored2 === 'dark',
        `${r.stored1} -> ${r.stored2}`,
      );
    },
    '主题切换',
    { dark: true },
  );
  // 两态语义：没有显式偏好时初始值跟随系统，但它不是一个可停留的第三态
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
    const root = document.documentElement;
    return {
      theme: root.dataset.theme,
      dark: root.classList.contains('dark'),
      stored: localStorage.getItem('theme'),
      label: document.getElementById('theme-toggle').getAttribute('aria-label'),
    };
  })()`,
      );
      check(
        `${label}: 无偏好时取系统深色`,
        r.theme === 'dark' && r.dark === true,
        r.theme,
      );
      check(
        `${label}: 跟随系统不写 localStorage`,
        r.stored === null,
        String(r.stored),
      );
      check(
        `${label}: 按钮预告下一个状态`,
        r.label === '切换到浅色主题',
        r.label,
      );
      // 从未选择过 → 系统换色应当继续跟随
      await cdp.send('Emulation.setEmulatedMedia', {
        media: 'screen',
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      });
      await sleep(260);
      const r2 = await evaluate(
        cdp,
        `(() => ({
    theme: document.documentElement.dataset.theme,
    dark: document.documentElement.classList.contains('dark'),
    stored: localStorage.getItem('theme'),
  }))()`,
      );
      check(
        `${label}: 未选择时跟随系统换色`,
        r2.theme === 'light' && r2.dark === false,
        r2.theme,
      );
      check(
        `${label}: 自动跟随仍不写 localStorage`,
        r2.stored === null,
        String(r2.stored),
      );
    },
    '主题-首屏跟随系统',
    { dark: true },
  );
  // 已有显式偏好时，首屏脚本与按钮读取必须给出同一个结果。
  // 这两处曾各写一份判断（BaseLayout 内联 / Header 的 currentPref），
  // 靠注释维持一致 —— 改一处忘另一处就会「首屏闪一下、按钮说反了」。
  // 现在共享 theme-pref.ts，这条断言守住的是「两边结果等价」这件事本身。
  // 用 initScript 预置偏好：runPage 会先 clear 再执行 initScript，见其注释。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
      const root = document.documentElement;
      return {
        firstPaint: root.dataset.theme,
        dark: root.classList.contains('dark'),
        stored: localStorage.getItem('theme'),
        btnLabel: document.getElementById('theme-toggle')?.getAttribute('aria-label'),
      };
    })()`,
      );
      // 系统偏好是 light，但存了 dark → 首屏必须取 dark，不能被系统值覆盖
      check(
        `${label}: 显式偏好压过系统`,
        r.firstPaint === 'dark' && r.dark === true,
        String(r.firstPaint),
      );
      check(
        `${label}: 未擅自改写存储值`,
        r.stored === 'dark',
        String(r.stored),
      );
      // 按钮文案是按 currentPref() 算的：它也必须认为是 dark，才会说「切到浅色」
      check(
        `${label}: 按钮与首屏同源`,
        r.btnLabel === '切换到浅色主题',
        String(r.btnLabel),
      );
    },
    '主题-显式偏好优先',
    { initScript: "try{localStorage.setItem('theme','dark')}catch{}" },
  );
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    const btn = document.getElementById('theme-toggle');
    const start = document.documentElement.dataset.theme;
    btn.click();
    await new Promise(r => setTimeout(r, 100));
    return {
      start,
      theme: document.documentElement.dataset.theme,
      dark: document.documentElement.classList.contains('dark'),
      stored: localStorage.getItem('theme'),
      label: btn.getAttribute('aria-label'),
    };
  })()`,
      );
      check(
        `${label}: 点击把深色翻成浅色`,
        r.start === 'dark' && r.theme === 'light' && r.dark === false,
        `${r.start} -> ${r.theme}`,
      );
      check(
        `${label}: 点击写入显式偏好`,
        r.stored === 'light',
        String(r.stored),
      );
      check(
        `${label}: 按钮预告回到深色`,
        r.label === '切换到深色主题',
        r.label,
      );
      // 已有显式偏好 → 系统换色不该覆盖用户的选择。
      // 注意这里必须**绕一圈**：本用例起始系统就是 dark，直接切 dark 不产生
      // change 事件，等于没测。先切到 light（有变化），再切回 dark（又有变化），
      // 两跳都触发过监听还能保持 light，才说明偏好真的锁住了。
      await cdp.send('Emulation.setEmulatedMedia', {
        media: 'screen',
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      });
      await sleep(260);
      await cdp.send('Emulation.setEmulatedMedia', {
        media: 'screen',
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
      await sleep(260);
      const r2 = await evaluate(
        cdp,
        `(() => ({
    theme: document.documentElement.dataset.theme,
    dark: document.documentElement.classList.contains('dark'),
    stored: localStorage.getItem('theme'),
  }))()`,
      );
      check(
        `${label}: 显式选择后不再跟随系统`,
        r2.theme === 'light' && r2.dark === false && r2.stored === 'light',
        `${r2.theme} / ${r2.stored}`,
      );
    },
    '主题-显式选择后锁定',
    { dark: true },
  );
  await runPage(
    `${BASE}/`,
    (cdp, label) => baseChecks(cdp, label),
    '首页-移动端',
    { width: 390, height: 844 },
  );

  // 首页标签与翻页
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
    const tags = [...document.querySelectorAll('.post-row .tag')];
    const cs = tags.length ? getComputedStyle(tags[0]) : null;
    const page1Count = document.querySelectorAll('.post-row').length;
    return {
      nested: document.querySelectorAll('.post-row a a').length,
      tagCount: tags.length,
      fontSize: cs?.fontSize,
      padTop: cs?.paddingTop,
      height: tags[0] ? Math.round(tags[0].getBoundingClientRect().height) : 0,
      visibleRows: [...document.querySelectorAll('.post-row')].filter((el) => !el.hidden).length,
      navVisible: document.getElementById('pagination').hidden === false,
      page1Count,
    };
  })()`,
      );
      check(`${label}: 无嵌套链接`, r.nested === 0, `${r.nested} 个`);
      check(`${label}: 标签数量`, r.tagCount >= 8, `${r.tagCount} 个`);
      check(`${label}: 标签字号统一`, r.fontSize === '13px', r.fontSize);
      // 上内边距只守区间不守字面量：它是视觉调参（0.15rem→0.2rem 都合理），
      // 真正要防的是标签被压扁成 19px 或胖成按钮。
      const padTopPx = parseFloat(r.padTop);
      check(
        `${label}: 标签高度正常`,
        padTopPx >= 2 && padTopPx <= 5 && r.height < 30,
        `pad=${r.padTop} h=${r.height}`,
      );
      check(
        `${label}: 首页第 1 页文章数`,
        r.visibleRows === r.page1Count && r.page1Count > 0,
        `${r.visibleRows} 篇`,
      );
      check(`${label}: 翻页控件显示`, r.navVisible);
    },
    '首页标签与翻页',
  );

  await runPage(
    `${BASE}/page/2/`,
    async (cdp, label) => {
      await evaluate(cdp, `new Promise((r) => setTimeout(r, 400))`);
      const r = await evaluate(
        cdp,
        `(() => {
    const total = Number(document.getElementById('pagination').dataset.total);
    const page2Count = document.querySelectorAll('.post-row').length;
    const visible = [...document.querySelectorAll('.post-row')].filter((el) => !el.hidden).length;
    const active = document.querySelector('.page-number[aria-current="page"]');
    const prev = document.querySelector('[data-dir="prev"]');
    const next = document.querySelector('[data-dir="next"]');
    return {
      total,
      page2Count,
      visible,
      activePage: active?.dataset.page || '',
      prevDisabled: prev.hasAttribute('aria-disabled'),
      nextDisabled: next.hasAttribute('aria-disabled'),
      path: location.pathname,
    };
  })()`,
      );
      check(
        `${label}: 第 2 页文章数`,
        r.visible === r.page2Count && r.page2Count > 0,
        `共 ${r.total} 页，第 2 页 ${r.visible} 篇`,
      );
      check(`${label}: 当前页码高亮`, r.activePage === '2', r.activePage);
      check(`${label}: 上一页可用`, r.prevDisabled === false);
      check(`${label}: 下一页可用`, r.nextDisabled === false);
      check(`${label}: URL 静态分页`, r.path === '/page/2/', r.path);
    },
    '首页翻页-第2页',
  );

  // 超出范围的分页地址应返回 404 页面（静态分页没有"回退到末页"的逻辑）
  await runPage(
    `${BASE}/page/999`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => ({
    title: document.title,
    h1: document.querySelector('h1')?.textContent.trim(),
    hasArchive: !!document.querySelector('.archive'),
  }))()`,
      );
      check(`${label}: 返回 404 页`, r.h1 === '页面走丢了', r.h1);
      check(`${label}: 无文章列表`, r.hasArchive === false);
    },
    '首页翻页-越界',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    const page2Count = document.querySelectorAll('.post-row').length;
    document.querySelector('.page-number[data-page="2"]').click();
    await new Promise((r) => setTimeout(r, 600));
    const rows = [...document.querySelectorAll('.post-row')].filter((el) => !el.hidden);
    return {
      visibleRows: rows.length,
      page2Count,
      path: location.pathname,
      paging: document.querySelector('.archive').classList.contains('paging'),
    };
  })()`,
      );
      check(
        `${label}: 点击翻页`,
        r.visibleRows === r.page2Count && r.page2Count > 0,
        `${r.visibleRows} 篇`,
      );
      check(`${label}: 跳转到 /page/2/`, r.path === '/page/2/', r.path);
      check(`${label}: 无残留 paging 类`, r.paging === false);
    },
    '首页翻页-点击',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      await evaluate(cdp, `new Promise((r) => setTimeout(r, 300))`);
      const r = await evaluate(
        cdp,
        `(async () => {
    const prev = document.querySelector('[data-dir="prev"]');
    const page1Count = document.querySelectorAll('.post-row').length;
    prev.click();
    await new Promise((r) => setTimeout(r, 300));
    const rows = [...document.querySelectorAll('.post-row')].filter((el) => !el.hidden);
    return {
      visibleRows: rows.length,
      page1Count,
      url: location.search,
      prevDisabled: prev.getAttribute('aria-disabled'),
      tabindex: prev.getAttribute('tabindex'),
    };
  })()`,
      );
      check(
        `${label}: 首页点上一页不越界`,
        r.visibleRows === r.page1Count && r.page1Count > 0 && r.url === '',
        `${r.visibleRows} 篇 url=${r.url}`,
      );
      check(
        `${label}: 上一页正确禁用`,
        r.prevDisabled === 'true' && r.tabindex === '-1',
        `disabled=${r.prevDisabled} tabindex=${r.tabindex}`,
      );
    },
    '翻页边界-首页',
  );

  // 末页：先取总页数，再直接访问 /page/{total} 验证下一页禁用
  {
    const totalTab = await fetch(
      `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(`${BASE}/`)}`,
      { method: 'PUT' },
    ).then((r) => r.json());
    const totalCdp = connect(totalTab.webSocketDebuggerUrl);
    await totalCdp.ready;
    await totalCdp.send('Page.enable');
    await totalCdp.send('Page.navigate', { url: `${BASE}/` });
    await sleep(800);
    const totalPages = await evaluate(
      totalCdp,
      `Number(document.getElementById('pagination')?.dataset.total || '1')`,
    );
    totalCdp.ws.close();
    await fetch(`http://127.0.0.1:${PORT}/json/close/${totalTab.id}`);

    if (totalPages >= 2) {
      await runPage(
        `${BASE}/page/${totalPages}/`,
        async (cdp, label) => {
          const r = await evaluate(
            cdp,
            `(async () => {
        const next = document.querySelector('[data-dir="next"]');
        const pageRows = document.querySelectorAll('.post-row').length;
        return {
          pageRows,
          total: Number(document.getElementById('pagination').dataset.total),
          nextDisabled: next.getAttribute('aria-disabled'),
          path: location.pathname,
        };
      })()`,
          );
          check(`${label}: 末页文章数 > 0`, r.pageRows > 0, `${r.pageRows} 篇`);
          check(
            `${label}: 末页路径正确`,
            r.path === `/page/${r.total}/`,
            r.path,
          );
          check(
            `${label}: 下一页正确禁用`,
            r.nextDisabled === 'true',
            `disabled=${r.nextDisabled}`,
          );
        },
        '翻页边界-末页',
      );
    } else {
      check('翻页边界-末页: 仅一页，跳过', true);
    }
  }

  // View Transitions：客户端切换页面
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    window.__vtMarker = 'alive';
    const link = document.querySelector('.post-row a');
    const href = decodeURIComponent(link.getAttribute('href'));
    link.click();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (decodeURIComponent(location.pathname) === href) break;
    }
    await new Promise((r) => setTimeout(r, 700));
    const h1 = document.querySelector('.post-title')?.textContent?.trim() || '';
    const navOnPost = document.querySelector('.site-nav a[aria-current="page"]')?.textContent?.trim() || '';
    const backBtn = document.getElementById('back-button');
    const backVisible = !backBtn.hidden;
    const before = document.documentElement.classList.contains('dark');
    // 主题是三态循环 light → dark → system：最多点 3 次直到进入深色
    let toggled = false;
    for (let i = 0; i < 3; i++) {
      document.getElementById('theme-toggle')?.click();
      await new Promise((r) => setTimeout(r, 120));
      if (document.documentElement.classList.contains('dark') !== before) {
        toggled = true;
      }
      if (document.documentElement.classList.contains('dark')) break;
    }
    const after = document.documentElement.classList.contains('dark');
    return {
      path: decodeURIComponent(location.pathname),
      href,
      marker: window.__vtMarker,
      h1,
      navOnPost,
      backVisible,
      toggleWorks: toggled && after === true,
      darkOnPost: document.documentElement.classList.contains('dark'),
    };
  })()`,
      );
      check(
        `${label}: 客户端导航到文章`,
        r.path === r.href && r.h1.length > 0,
        r.href.slice(0, 24),
      );
      check(`${label}: 未整页刷新`, r.marker === 'alive');
      check(
        `${label}: 文章页无残留高亮`,
        r.navOnPost === '',
        r.navOnPost || '(none)',
      );
      check(
        `${label}: 返回按钮显示`,
        r.backVisible === true,
        String(r.backVisible),
      );
      check(`${label}: 主题切换仍可用`, r.toggleWorks);
      check(
        `${label}: 主题在文章页保持`,
        r.darkOnPost === true,
        String(r.darkOnPost),
      );

      // 点击返回按钮回首页（站内导航栈 + 客户端路由，不应整页刷新）
      await evaluate(
        cdp,
        `document.getElementById('back-button').click(); 'ok'`,
      );
      let home = null;
      for (let i = 0; i < 10 && !home; i++) {
        try {
          home = await evaluate(
            cdp,
            `(() => {
        if (location.pathname !== '/' || !document.querySelectorAll('.post-row').length) return null;
        return {
          navOnHome: document.querySelector('.site-nav a[aria-current="page"]')?.textContent?.trim() || '',
          marker: window.__vtMarker,
          darkOnHome: document.documentElement.classList.contains('dark'),
        };
      })()`,
          );
        } catch {}
        if (!home) await sleep(1000);
      }
      check(`${label}: 返回首页`, !!home, home ? home.navOnHome : '(未返回)');
      check(
        `${label}: 返回未整页刷新`,
        home?.marker === 'alive',
        String(home?.marker),
      );
      check(
        `${label}: 返回后导航高亮恢复`,
        home?.navOnHome === '首页',
        home?.navOnHome || '(none)',
      );
      check(
        `${label}: 主题返回后保持`,
        home?.darkOnHome === true,
        String(home?.darkOnHome),
      );

      let pageTurn = null;
      for (let i = 0; i < 6 && !pageTurn; i++) {
        try {
          pageTurn = await evaluate(
            cdp,
            `(async () => {
        const nav = document.getElementById('pagination');
        if (!nav || nav.hidden) return null;
        document.querySelector('.page-number[data-page="2"]')?.click();
        await new Promise((r) => setTimeout(r, 450));
        const visible = [...document.querySelectorAll('.post-row')].filter((el) => !el.hidden).length;
        return {
          visible,
          page2Count: document.querySelectorAll('.post-row').length,
        };
      })()`,
          );
        } catch {}
        if (!pageTurn) await sleep(800);
      }
      check(
        `${label}: 返回后翻页可用`,
        !!pageTurn &&
          pageTurn.visible === pageTurn.page2Count &&
          pageTurn.page2Count > 0,
        pageTurn ? `第 2 页 ${pageTurn.visible} 篇` : '(不可用)',
      );
    },
    '页面切换-往返',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => ({
    exists: !!document.getElementById('back-button'),
  }))()`,
      );
      check(`${label}: 首页无返回按钮`, r.exists === false, String(r.exists));
    },
    '返回按钮-首页',
  );

  await runPage(
    `${BASE}/posts/hello-world/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    const btn = document.getElementById('back-button');
    const visible = !btn.hidden;
    const indexAtLoad = window.history.state?.index ?? null;
    btn.click();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (location.pathname === '/') break;
    }
    await new Promise((r) => setTimeout(r, 500));
    return { visible, indexAtLoad, path: location.pathname, hash: location.hash };
  })()`,
      );
      check(`${label}: 文章页显示返回按钮`, r.visible === true);
      check(`${label}: 点击回首页`, r.path === '/', r.path);
      // 直进时本页是该标签页的第一个条目（index 0），不存在来源页，
      // 必须回首页且不残留锚点 —— 该判定不依赖可能被污染的历史栈
      check(
        `${label}: 直进时无来源页可回（index=0）`,
        r.indexAtLoad === 0,
        `index=${r.indexAtLoad}`,
      );
      check(`${label}: 回首页后无锚点残留`, r.hash === '', r.hash || '(none)');
    },
    '返回按钮-文章页直进',
  );

  // 目录锚点跳转后，返回按钮必须回到「来源页」，而不是上一个锚点。
  // 回归背景：TOC 锚点会压入同页历史条目，若直接 history.back() 只会退一条，
  // 落在正文中间的锚点上 —— 本轮修复的正是这个行为。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, 900);
    await sleep(250);
    const yBefore = Math.round(window.scrollY);
    // 客户端导航进文章页（走 View Transitions，与用户点击一致）。
    // 目标文章**从首页实际渲染的第一篇文章取**，不写死 slug ——
    // 首页只列最近 PER_PAGE 篇，写死任何一篇都会随新文章发布而落到第二页（历史坑：
    // 这里曾写死 /posts/writing-short/，新增三篇后它掉出首页，link 变 undefined 直接抛错）。
    const link = [...document.querySelectorAll('a[href^="/posts/"]')][0];
    link.click();
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      if (location.pathname.startsWith('/posts/')) break;
    }
    await sleep(400);
    const tocCount = document.querySelectorAll('.toc-list a').length;
    // 连点两个目录锚点：每次都会压入一个同页历史条目
    for (const k of [1, 2]) {
      const a = document.querySelectorAll('.toc-list a')[k];
      if (a) {
        a.click();
        await sleep(900);
      }
    }
    const hashBefore = location.hash;
    const idxBefore = window.history.state?.index ?? null;
    document.getElementById('back-button').click();
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      if (location.pathname === '/') break;
    }
    await sleep(700);
    return {
      tocCount,
      hashBefore,
      idxBefore,
      path: location.pathname,
      hash: location.hash,
      yBefore,
      yAfter: Math.round(window.scrollY),
    };
  })()`,
      );
      check(
        `${label}: 目录锚点可跳转`,
        r.tocCount >= 2 && r.hashBefore.length > 1,
        `${r.tocCount} 个锚点 · idx=${r.idxBefore}`,
      );
      check(
        `${label}: 目录跳转后返回来源页（不停在上一锚点）`,
        r.path === '/' && r.hash === '',
        `${r.path}${r.hash}`,
      );
      check(
        `${label}: 返回后来源页滚动位置恢复`,
        Math.abs(r.yAfter - r.yBefore) <= 2,
        `${r.yBefore} -> ${r.yAfter}`,
      );
    },
    '返回按钮-目录锚点后返回',
  );

  // 标签页与搜索页
  await runPage(
    `${BASE}/tags/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => ({
    tags: document.querySelectorAll('.tag-cloud .tag').length,
    counts: [...document.querySelectorAll('.tag-cloud .count')].map((e) => e.textContent),
    sizes: [...new Set([...document.querySelectorAll('.tag-cloud .tag')].map(
      (a) => getComputedStyle(a).fontSize,
    ))],
    backVisible: (() => {
      const b = document.getElementById('back-button');
      return !!b && !b.hidden;
    })(),
  }))()`,
      );
      check(`${label}: 标签云渲染`, r.tags >= 8, `${r.tags} 个标签`);
      check(
        `${label}: 标签带数量`,
        r.counts.every((c) => /^\d+$/.test(c)),
        r.counts.join(','),
      );
      check(`${label}: 标签字号统一`, r.sizes.length === 1, r.sizes.join(','));
      check(`${label}: 显示返回按钮`, r.backVisible === true);
    },
    '标签总览',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.value = 'PowerShell';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
    const popover = document.querySelector('.search-popover');
    const items = document.querySelectorAll('.search-popover-item');
    const more = document.querySelector('.search-popover-more');
    return {
      open: popover.classList.contains('open'),
      count: items.length,
      firstHref: items[0]?.getAttribute('href') || '',
      markCount: document.querySelectorAll('.search-popover mark').length,
      moreText: more.hidden ? '' : more.textContent,
    };
  })()`,
      );
      check(`${label}: 下拉打开`, r.open);
      check(`${label}: 结果条目`, r.count >= 1, `${r.count} 条`);
      check(
        `${label}: 结果链接正确`,
        r.firstHref.startsWith('/posts/'),
        r.firstHref,
      );
      check(`${label}: 下拉关键词高亮`, r.markCount >= 1, `${r.markCount} 个`);
      check(
        `${label}: 查看全部链接`,
        r.moreText.includes('查看全部'),
        r.moreText,
      );
      const closed = await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    return document.querySelector('.search-popover').classList.contains('open');
  })()`,
      );
      check(`${label}: Esc 关闭`, closed === false);
    },
    '页头搜索',
  );

  // ---- T-22 搜索面板 Tab 键缺陷（2026-10-19）----
  // 这条缺陷肉眼完全看不出：面板里的选项是原生 <a href>，Tab 会从输入框直接跳进
  // 第 1 个结果，而 aria-activedescendant 仍指着旧值 —— 只有读屏用户能感知到不一致。
  // **必须用 CDP Input.dispatchKeyEvent**：new KeyboardEvent 是合成事件，不触发浏览器的
  // 默认 Tab 行为（焦点移动是 UA 行为，不是 JS 可合成的），所以本文件在此之前从未用过
  // Input 域。keyDown 与 keyUp 必须成对发送，否则 Chrome 会把按键当成一直按住。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      // 先让搜索面板打开且有结果
      await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.focus();
    input.value = 'PowerShell';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
  })()`,
      );

      const before = await evaluate(
        cdp,
        `(() => ({
    open: document.querySelector('.search-popover').classList.contains('open'),
    count: document.querySelectorAll('.search-popover-item').length,
    tabIndexes: [...document.querySelectorAll('.search-popover-item')]
      .map((el) => el.tabIndex),
    focused: document.activeElement?.className || '',
  }))()`,
      );
      check(
        `${label}: 面板已打开且有结果`,
        before.open && before.count >= 1,
        `open=${before.open} count=${before.count}`,
      );
      check(
        `${label}: 选项不进 Tab 序列（tabIndex 全为 -1）`,
        before.tabIndexes.length > 0 &&
          before.tabIndexes.every((t) => t === -1),
        before.tabIndexes.join(','),
      );
      check(
        `${label}: Tab 前焦点在输入框`,
        before.focused.includes('header-search-input'),
        before.focused,
      );

      // 真发一次 Tab（CDP Input 域），观察焦点落到哪里、面板是否收起
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Tab',
        code: 'Tab',
        windowsVirtualKeyCode: 9,
        nativeVirtualKeyCode: 9,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Tab',
        code: 'Tab',
        windowsVirtualKeyCode: 9,
        nativeVirtualKeyCode: 9,
      });
      await sleep(200);

      const after = await evaluate(
        cdp,
        `(() => {
    const a = document.activeElement;
    return {
      role: a?.getAttribute('role') || '',
      cls: a?.className || '',
      tag: a?.tagName || '',
      open: document.querySelector('.search-popover').classList.contains('open'),
      expanded: document.querySelector('.header-search-input')?.getAttribute('aria-expanded'),
      activeDesc: document.querySelector('.header-search-input')?.getAttribute('aria-activedescendant') ?? null,
    };
  })()`,
      );
      check(
        `${label}: Tab 后焦点不落在 option 上`,
        after.role !== 'option',
        `activeElement=${after.tag}.${after.cls} role=${after.role || '(none)'}`,
      );
      check(
        `${label}: Tab 后面板收起`,
        after.open === false,
        `open=${after.open}`,
      );
      check(
        `${label}: Tab 后 aria-expanded 复位`,
        after.expanded === 'false',
        String(after.expanded),
      );
      check(
        `${label}: Tab 后 activedescendant 已移除`,
        after.activeDesc === null,
        String(after.activeDesc),
      );
      check(
        `${label}: Tab 仍能移到下一个元素（未 preventDefault）`,
        after.tag !== 'BODY' && after.cls !== '',
        `${after.tag}.${after.cls}`,
      );
    },
    '页头搜索-Tab 键',
  );

  // 反向守卫：鼠标点击选项必须仍能跳转（tabindex=-1 不该影响鼠标路径）
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const href = await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.focus();
    input.value = 'PowerShell';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
    const first = document.querySelector('.search-popover-item');
    return first ? first.getAttribute('href') : '';
  })()`,
      );
      check(
        `${label}: 选项 href 仍可点击跳转`,
        href.startsWith('/posts/'),
        href,
      );

      // 方向键 + Enter 的原有路径不回归（合成 KeyboardEvent 足够：这条是 JS 逻辑不是 UA 行为）
      const enterOk = await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    const active = document.querySelector('.search-popover-item.active');
    const desc = input.getAttribute('aria-activedescendant');
    return { hasActive: !!active, desc: desc || '', activeId: active?.id || '' };
  })()`,
      );
      check(
        `${label}: 方向键仍能高亮选项`,
        enterOk.hasActive,
        JSON.stringify(enterOk),
      );
      check(
        `${label}: activedescendant 与高亮项一致`,
        enterOk.desc !== '' && enterOk.desc === enterOk.activeId,
        `desc=${enterOk.desc} active=${enterOk.activeId}`,
      );
    },
    '页头搜索-Tab 键回归',
  );

  // ---- T-23 命令面板：空查询的页面跳转入口（2026-10-19）----
  // 判定标准全部落在"用户可观察的行为"上：面板里有几项、在不在同一个 listbox 里、
  // 方向键能不能跨组连续走、Home/End 是否直达两端、Esc 之后焦点与 ARIA 是否复位。
  // Ctrl/Cmd+K 必须走 CDP Input 域：本文件原有实现里它零断言，从未被真正按过。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const pressK = async (modifiers) => {
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'k',
          code: 'KeyK',
          windowsVirtualKeyCode: 75,
          nativeVirtualKeyCode: 75,
          modifiers,
        });
        await cdp.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'k',
          code: 'KeyK',
          windowsVirtualKeyCode: 75,
          nativeVirtualKeyCode: 75,
          modifiers,
        });
        await sleep(400);
      };
      const snapshot = () =>
        evaluate(
          cdp,
          `(() => ({
    focused: document.activeElement?.className || '',
    focusedTag: document.activeElement?.tagName || '',
    open: document.querySelector('.search-popover')?.classList.contains('open'),
    expanded: document.querySelector('.header-search-input')?.getAttribute('aria-expanded'),
    groups: [...document.querySelectorAll('.search-popover-group')].map((g) => g.getAttribute('aria-labelledby')),
  }))()`,
        );

      // Windows 上 Ctrl=2；Mac 上 Meta=4。两个都派发，两条路径都要能开面板。
      await pressK(2);
      const ctrl = await snapshot();
      check(
        `${label}: Ctrl+K 打开面板`,
        ctrl.open === true,
        `open=${ctrl.open}`,
      );
      check(
        `${label}: Ctrl+K 后焦点在搜索框`,
        ctrl.focused.includes('header-search-input'),
        `${ctrl.focusedTag}.${ctrl.focused}`,
      );
      check(
        `${label}: Ctrl+K 后 aria-expanded=true`,
        ctrl.expanded === 'true',
        String(ctrl.expanded),
      );

      // Esc 收起，再试 Meta+K（Mac 的主路径）
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      });
      await sleep(200);
      await pressK(4);
      const meta = await snapshot();
      check(
        `${label}: Meta+K 打开面板`,
        meta.open === true,
        `open=${meta.open}`,
      );
      check(
        `${label}: Meta+K 后焦点在搜索框`,
        meta.focused.includes('header-search-input'),
        `${meta.focusedTag}.${meta.focused}`,
      );
    },
    '搜索面板-CtrlK',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      // 聚焦但不输入：这时的面板是"入口态"，列出页面/标签/系列三组静态目标
      const nav = await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.focus();
    await new Promise((r) => setTimeout(r, 600));
    const popover = document.querySelector('.search-popover');
    const list = document.getElementById('search-popover-list');
    const options = [...document.querySelectorAll('.search-popover-item')];
    const groups = [...document.querySelectorAll('.search-popover-group')];
    const nav2 = await fetch('/nav.json').then((r) => r.json());
    return {
      open: popover?.classList.contains('open'),
      listHidden: list?.hidden,
      role: list?.getAttribute('role'),
      count: options.length,
      expected: nav2.pages.length + nav2.tags.length + nav2.series.length + nav2.topics.length,
      expectedPages: nav2.pages.length,
      expectedTags: nav2.tags.length,
      expectedSeries: nav2.series.length,
      expectedTopics: nav2.topics.length,
      groups: groups.length,
      groupLabels: groups.map((g) => document.getElementById(g.getAttribute('aria-labelledby'))?.textContent || ''),
      labels: [...document.querySelectorAll('.search-popover-group-label')].map((e) => e.textContent),
      insideList: options.every((el) => el.closest('[role=listbox]')?.id === 'search-popover-list'),
      listboxCount: document.querySelectorAll('[role=listbox]').length,
      ids: options.map((el) => el.id),
      hrefs: options.map((el) => el.getAttribute('href')),
      tabIndexes: options.map((el) => el.tabIndex),
      ariaExpanded: document.querySelector('.header-search-input')?.getAttribute('aria-expanded'),
    };
  })()`,
      );
      check(`${label}: 空查询面板打开`, nav.open === true, `open=${nav.open}`);
      check(
        `${label}: 空查询面板列出全部静态目标`,
        nav.count === nav.expected && nav.count > 0,
        `${nav.count} 项 / 期望 ${nav.expected}（页面 ${nav.expectedPages} + 标签 ${nav.expectedTags} + 系列 ${nav.expectedSeries} + 专题 ${nav.expectedTopics}）`,
      );
      check(
        `${label}: 分组齐全（页面/标签/系列/专题）`,
        nav.groups >= 2 && nav.groupLabels.length === nav.groups,
        `${nav.groups} 组: ${nav.groupLabels.join(' / ')}`,
      );
      check(
        `${label}: 分组标题可读`,
        nav.labels.join('') === '页面标签系列专题',
        nav.labels.join(' / '),
      );
      check(
        `${label}: 全站只有一个 listbox`,
        nav.listboxCount === 1,
        `${nav.listboxCount} 个`,
      );
      check(
        `${label}: 所有选项都在搜索框指向的 listbox 内`,
        nav.insideList === true,
      );
      check(
        `${label}: 选项 id 全局唯一`,
        new Set(nav.ids).size === nav.ids.length,
        `${new Set(nav.ids).size}/${nav.ids.length} 唯一`,
      );
      check(
        `${label}: 选项仍不进 Tab 序列`,
        nav.tabIndexes.every((t) => t === -1),
        nav.tabIndexes.join(','),
      );
      check(
        `${label}: 选项 href 有效`,
        nav.hrefs.every((h) => typeof h === 'string' && h.startsWith('/')),
        `${nav.hrefs.filter((h) => h && h.startsWith('/')).length}/${nav.hrefs.length}`,
      );
      check(
        `${label}: 列出后 aria-expanded=true`,
        nav.ariaExpanded === 'true',
        String(nav.ariaExpanded),
      );

      // 方向键必须跨组连续：走完第一组（页面）后，下一次 ArrowDown 应落到第一个标签上。
      // 锚点从 nav.json 的 pages 数量反推，不写死下标 —— 页面组增减一项时这里会自动跟上。
      const steps = nav.expectedPages + 1;
      const walk = await evaluate(
        cdp,
        `(async () => {
    const steps = ${steps};
    const input = document.querySelector('.header-search-input');
    const press = (key) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const state = () => {
      const active = document.querySelector('.search-popover-item.active');
      if (!active) return null;
      const group = active.closest('.search-popover-group');
      const labelId = group?.getAttribute('aria-labelledby') || '';
      return {
        id: active.id,
        group: document.getElementById(labelId)?.textContent || '',
        desc: input.getAttribute('aria-activedescendant') || '',
        index: [...document.querySelectorAll('.search-popover-item')].indexOf(active),
      };
    };
    const seen = [];
    for (let i = 0; i < steps; i++) { press('ArrowDown'); await new Promise((r) => setTimeout(r, 20)); seen.push(state()); }
    press('End'); await new Promise((r) => setTimeout(r, 20));
    const end = state();
    press('Home'); await new Promise((r) => setTimeout(r, 20));
    const home = state();
    press('ArrowUp'); await new Promise((r) => setTimeout(r, 20));
    const upAtTop = state();
    return { seen, end, home, upAtTop, total: document.querySelectorAll('.search-popover-item').length };
  })()`,
      );
      const last = walk.seen[walk.seen.length - 1];
      const firstTagIndex = nav.expectedPages;
      check(
        `${label}: 方向键跨组连续`,
        last?.index === firstTagIndex && last?.group === '标签',
        `第 ${firstTagIndex + 1} 次 ArrowDown → index=${last?.index} group=${last?.group}`,
      );
      check(
        `${label}: 跨组后 activedescendant 仍唯一且对齐`,
        walk.seen.every((s, i) => s && s.desc === s.id && s.index === i),
        walk.seen.map((s) => `${s?.index}:${s?.group}`).join(' '),
      );
      check(
        `${label}: End 直达最后一项`,
        walk.end?.index === walk.total - 1,
        `index=${walk.end?.index} total=${walk.total}`,
      );
      check(
        `${label}: Home 直达第一项`,
        walk.home?.index === 0,
        `index=${walk.home?.index}`,
      );
      check(
        `${label}: 在首项再按 ArrowUp 不越界`,
        walk.upAtTop?.index === 0,
        `index=${walk.upAtTop?.index}`,
      );
    },
    '搜索面板-页面跳转',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      // Esc 只负责退出面板：输入框里的字是用户自己敲的，不该被顺手擦掉
      const after = await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.focus();
    input.value = 'PowerShell';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 500));
    const beforeClose = {
      open: document.querySelector('.search-popover').classList.contains('open'),
      count: document.querySelectorAll('.search-popover-item').length,
    };
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    return {
      beforeClose,
      value: input.value,
      open: document.querySelector('.search-popover').classList.contains('open'),
      expanded: input.getAttribute('aria-expanded'),
      desc: input.getAttribute('aria-activedescendant'),
      activeKept: document.querySelectorAll('.search-popover-item.active').length,
    };
  })()`,
      );
      check(
        `${label}: 有查询时仍走正文搜索`,
        after.beforeClose.open && after.beforeClose.count >= 1,
        `${after.beforeClose.count} 条`,
      );
      check(
        `${label}: Esc 后关键词保留原样`,
        after.value === 'PowerShell',
        JSON.stringify(after.value),
      );
      check(`${label}: Esc 后面板关闭`, after.open === false);
      check(
        `${label}: Esc 后 aria-expanded 复位`,
        after.expanded === 'false',
        String(after.expanded),
      );
      check(
        `${label}: Esc 后 activedescendant 移除`,
        after.desc === null,
        String(after.desc),
      );
      check(
        `${label}: Esc 后高亮态清空`,
        after.activeKept === 0,
        `${after.activeKept} 个`,
      );
    },
    '搜索面板-Esc 复位',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      // 页头有 transition:persist，DOM 不随导航重建 —— 弹层若只靠 onPageLoad 重置，
      // 用户点了结果跳到新页面后会看到上一条遗留的面板。
      const r = await evaluate(
        cdp,
        `(async () => {
    const input = document.querySelector('.header-search-input');
    input.focus();
    await new Promise((r) => setTimeout(r, 600));
    const opened = document.querySelector('.search-popover').classList.contains('open');
    const link = [...document.querySelectorAll('.site-nav a')].find((a) => a.getAttribute('href')?.endsWith('/tags/'));
    if (link) link.click();
    await new Promise((r) => setTimeout(r, 1600));
    return {
      opened,
      path: location.pathname,
      open: document.querySelector('.search-popover')?.classList.contains('open'),
      expanded: document.querySelector('.header-search-input')?.getAttribute('aria-expanded'),
      desc: document.querySelector('.header-search-input')?.getAttribute('aria-activedescendant'),
    };
  })()`,
      );
      check(
        `${label}: 导航前面板是打开的`,
        r.opened === true,
        `open=${r.opened}`,
      );
      check(`${label}: 客户端导航确实发生了`, r.path === '/tags/', r.path);
      check(`${label}: 跨页后面板不残留`, r.open === false, `open=${r.open}`);
      check(
        `${label}: 跨页后 aria-expanded 复位`,
        r.expanded === 'false',
        String(r.expanded),
      );
      check(
        `${label}: 跨页后 activedescendant 移除`,
        r.desc === null,
        String(r.desc),
      );
    },
    '搜索面板-跨页残留',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => ({
    box: getComputedStyle(document.querySelector('.header-search')).display,
    link: getComputedStyle(document.querySelector('.header-search-link')).display,
  }))()`,
      );
      check(`${label}: 搜索框隐藏`, r.box === 'none', r.box);
      check(
        `${label}: 图标按钮显示`,
        r.link === 'inline-flex' || r.link === 'flex',
        r.link,
      );
    },
    '页头搜索-移动端',
    { width: 390, height: 844 },
  );

  // 标签详情页必须用英文 slug URL（中文 URL 自 P1-5 起只是重定向桩，
  // 走它测到的是重定向页而不是标签页本身）
  await runPage(
    `${BASE}/tags/essays/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => ({
    h1: document.querySelector('h1')?.textContent.trim(),
    rows: document.querySelectorAll('.post-row').length,
    desc: document.querySelector('.page-head p:last-child')?.textContent || '',
    back: [...document.querySelectorAll('a')].some((a) => a.textContent.includes('全部标签')),
    current: document.querySelectorAll('.tag-current').length,
  }))()`,
      );
      check(`${label}: 标题`, r.h1 === '#随笔', r.h1);
      check(`${label}: 文章列表`, r.rows >= 2, `${r.rows} 篇`);
      check(`${label}: 标签描述`, r.desc.length > 0, r.desc);
      check(`${label}: 返回链接`, r.back);
      check(`${label}: 当前标签高亮`, r.current >= 1, `${r.current} 个`);
    },
    '标签详情',
  );

  // 旧的中文标签 URL 是已发布的对外链接，必须继续 301 到 slug（astro.config.mjs
  // 的 redirects）；这是重定向桩而不是标签页，单独一条用例守住它
  await runPage(
    `${BASE}/tags/随笔/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    // meta refresh 需要时间落定，轮询等 URL 稳定
    for (let i = 0; i < 40; i++) {
      if (location.pathname === '/tags/essays/') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return {
      path: location.pathname,
      h1: document.querySelector('h1')?.textContent.trim(),
    };
  })()`,
      );
      check(`${label}: 重定向到 slug URL`, r.path === '/tags/essays/', r.path);
      check(`${label}: 重定向后页面正常`, r.h1 === '#随笔', r.h1);
    },
    '旧标签URL重定向',
  );

  await runPage(
    `${BASE}/tags/essays/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
    const btn = document.getElementById('back-button');
    const visible = !!btn && !btn.hidden;
    if (btn) {
      btn.click();
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if (location.pathname === '/') break;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
    return { visible, path: location.pathname };
  })()`,
      );
      check(`${label}: 显示返回按钮`, r.visible === true);
      check(`${label}: 直进点击回首页`, r.path === '/', r.path);
    },
    '返回按钮-标签详情直进',
  );

  await runPage(
    `${BASE}/no-such-page/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
    const root = document.querySelector('.not-found');
    const links = root ? [...root.querySelectorAll('a[href]')] : [];
    const hrefs = [...new Set(links.map((a) => a.getAttribute('href')))];
    const internal = hrefs.filter((h) => h && h.startsWith('/'));
    const form = root?.querySelector('form');
    return {
      title: document.title,
      h1: document.querySelector('h1')?.textContent.trim(),
      internalCount: internal.length,
      internal,
      hasSearchForm: !!form && form.getAttribute('action') === '/search/' && form.getAttribute('method') === 'get',
      hasSearchInput: !!root?.querySelector('input[name="q"]'),
      recentCount: root ? [...root.querySelectorAll('.not-found-list a[href^="/posts/"]')].length : 0,
      tagCount: root ? [...root.querySelectorAll('.not-found-tags a[href^="/tags/"]')].length : 0,
      pageLinks: root ? [...root.querySelectorAll('.not-found-pages a[href]')].map((a) => a.getAttribute('href')) : [],
      h2Count: root ? [...root.querySelectorAll('h2')].length : 0,
    };
  })()`,
      );
      check(`${label}: 标题包含站点名`, r.title.includes('Azain'), r.title);
      check(`${label}: 404 文案`, r.h1 === '页面走丢了', r.h1);

      // ---- T-33 404 页要有真正的出路（2026-10-20）----
      // 改动前这一页只有 h1 + 一句话 + 一个「回到首页」链接（全文 2 个 href）。
      // 现在的门槛：至少 10 条站内链接、5 篇最近文章、6 个标签入口、4 个常用页面，
      // 外加一个能用的搜索框。数值都是下限，将来加内容不会红，砍内容会红。
      check(
        `${label}: 站内链接不少于 10 条`,
        r.internalCount >= 10,
        `${r.internalCount} 条`,
      );
      check(
        `${label}: 提供搜索表单并指向 /search/`,
        r.hasSearchForm && r.hasSearchInput,
      );
      check(
        `${label}: 列出最近文章`,
        r.recentCount >= 5,
        `${r.recentCount} 篇`,
      );
      check(`${label}: 提供标签入口`, r.tagCount >= 6, `${r.tagCount} 个`);
      check(
        `${label}: 提供归档/标签/关于入口`,
        ['/archive/', '/tags/', '/about/'].every((h) =>
          r.pageLinks.includes(h),
        ),
        r.pageLinks.join(' '),
      );
      // 结构：两个分组标题（最近更新 / 按标签找），h2 不能为空，否则屏幕阅读器读不出分区
      check(`${label}: 分区块有标题`, r.h2Count >= 2, `${r.h2Count} 个 h2`);

      // 这些链接是本页独有的（404 不进 sitemap），全站链接扫描覆盖不到。
      // 逐个 fetch 一次，确认没有埋死链 —— 曾经这里只有 1 个链接，想埋死链也没机会。
      const dead = [];
      for (const h of r.internal) {
        const res = await fetch(`${BASE}${h}`);
        if (!res.ok) dead.push(`${h} HTTP ${res.status}`);
      }
      check(
        `${label}: 页内链接全部可达`,
        dead.length === 0,
        dead.slice(0, 3).join(' | ') || `${r.internalCount} 条已探测`,
      );
    },
    '404页',
  );

  await runPage(
    `${BASE}/search/`,
    async (cdp, label) => {
      await evaluate(cdp, `new Promise((r) => setTimeout(r, 900))`);
      const emptyShown = await evaluate(
        cdp,
        `document.getElementById('search-empty').hidden === false`,
      );
      check(`${label}: 初始空状态`, emptyShown);

      const r = await evaluate(
        cdp,
        `(async () => {
    const input = document.getElementById('search-input');
    input.value = 'PowerShell';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 600));
    const rows = document.querySelectorAll('#search-results .post-row');
    return {
      count: rows.length,
      meta: document.getElementById('search-meta').textContent,
      marks: document.querySelectorAll('#search-results mark').length,
      firstTitle: rows[0]?.querySelector('h3')?.textContent || '',
      snippet: rows[0]?.querySelector('.search-snippet')?.textContent || '',
    };
  })()`,
      );
      check(`${label}: 搜索命中`, r.count >= 1, `${r.count} 条`);
      check(`${label}: 结果显示标题`, r.firstTitle.length > 0, r.firstTitle);
      check(`${label}: 关键词高亮`, r.marks >= 1, `${r.marks} 个 mark`);
      check(`${label}: 正文片段`, r.snippet.length > 0, r.snippet.slice(0, 24));

      const nr = await evaluate(
        cdp,
        `(async () => {
    const input = document.getElementById('search-input');
    input.value = '完全不存在的关键词xyz';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 600));
    return {
      noneShown: document.getElementById('search-none').hidden === false,
      resultsHidden: document.getElementById('search-results').hidden === true,
    };
  })()`,
      );
      check(`${label}: 无结果提示`, nr.noneShown && nr.resultsHidden);
    },
    '搜索页',
  );

  await runPage(
    `${BASE}/search/?q=阅读`,
    async (cdp, label) => {
      await evaluate(cdp, `new Promise((r) => setTimeout(r, 900))`);
      const r = await evaluate(
        cdp,
        `(() => ({
    value: document.getElementById('search-input').value,
    count: document.querySelectorAll('#search-results .post-row').length,
  }))()`,
      );
      check(`${label}: 参数预填充`, r.value === '阅读', r.value);
      check(`${label}: 自动检索`, r.count >= 1, `${r.count} 条`);
    },
    '搜索-URL参数',
  );
}
