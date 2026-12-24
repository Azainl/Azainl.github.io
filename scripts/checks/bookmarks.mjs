/** 书签夹：本地收藏、跨页同步、UI 状态与 noindex 规则 */
export async function runBookmarkChecks({ BASE, check, runPage, evaluate, sleep }) {
  // 1. 页面形态与 SEO 规则
  await runPage(
    `${BASE}/bookmarks/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => ({
          noindex: !!document.querySelector('meta[name="robots"][content="noindex"]'),
          canonical: !!document.querySelector('link[rel="canonical"]'),
          emptyVisible: !document.querySelector('[data-bookmark-empty]').hidden,
          listHidden: document.querySelector('[data-bookmark-list]').hidden,
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
        }))()`,
      );
      const sm = await (await fetch(`${BASE}/sitemap-0.xml`)).text();
      check(`${label}: 书签页 noindex 且不输出 canonical、不进 sitemap`,
        !!r && r.noindex && !r.canonical && !sm.includes('/bookmarks/'), JSON.stringify(r));
      check(`${label}: 无书签时显示空态插画卡且无横向溢出`,
        !!r && r.emptyVisible && r.listHidden && !r.overflowX, JSON.stringify(r));
    },
    '书签-空态与收录规则',
  );

  // 2. 夹入书签 → 落签动画与页脚徽标 → 跳转书签页 → 刷新持久化 → 二次确认清空
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const initial = await evaluate(
        cdp,
        `(() => { const b = document.querySelector('[data-bookmark-toggle]'); return { pressed: b.getAttribute('aria-pressed'), saved: b.classList.contains('is-saved') }; })()`,
      );
      await evaluate(cdp, `document.querySelector('[data-bookmark-toggle]').click()`);
      await sleep(320);
      const saved = await evaluate(
        cdp,
        `(() => {
          const b = document.querySelector('[data-bookmark-toggle]');
          const badge = document.querySelector('[data-bookmark-count]');
          const path = b.querySelector('.bookmark-ribbon path');
          const fill = getComputedStyle(path).fill;
          return {
            pressed: b.getAttribute('aria-pressed'),
            cls: b.classList.contains('is-saved'),
            anim: b.classList.contains('bookmark-drop'),
            fill,
            badge: badge.textContent,
            badgeVisible: !badge.hidden,
            stored: JSON.parse(localStorage.getItem('shanyue-bookmarks') || '[]').length,
          };
        })()`,
      );
      check(`${label}: 初始未夹入书签`, !!initial && initial.pressed === 'false' && !initial.saved, JSON.stringify(initial));
      check(`${label}: 点击后变为已夹入、缎带填入朱砂、播落签动画、页脚徽标显示 1`,
        !!saved && saved.pressed === 'true' && saved.cls && saved.anim && saved.badge === '1' && saved.badgeVisible && saved.stored === 1 && saved.fill === 'rgb(180, 68, 31)',
        JSON.stringify(saved));

      await evaluate(cdp, `document.querySelector('.footer-bookmarks').click()`);
      await sleep(1500);
      const shelf = await evaluate(
        cdp,
        `(() => ({ path: location.pathname, rows: document.querySelectorAll('.bookmark-item').length, title: document.querySelector('.bookmark-title')?.textContent || '' }))()`,
      );
      check(`${label}: 点击页脚「书签夹」跳转到书签页并显示夹入的文章`,
        !!shelf && shelf.path === '/bookmarks/' && shelf.rows === 1 && shelf.title.length > 0, JSON.stringify(shelf));

      // 站内 SPA 跳走再跳回（不触发 location.reload，避免 runPage 的 localStorage.clear 隔离桩），
      // 验证书签跨页面持久化且列表能重新渲染。
      await evaluate(cdp, `document.querySelector('.site-nav a[href="/"]').click()`);
      await sleep(1200);
      await evaluate(cdp, `document.querySelector('.footer-bookmarks').click()`);
      await sleep(1400);
      const persisted = await evaluate(cdp, `document.querySelectorAll('.bookmark-item').length`);
      check(`${label}: 站内跳走再跳回书签页后书签持久化仍在`, persisted === 1, 'rows=' + persisted);
      await evaluate(cdp, `document.querySelector('[data-bookmark-clear]').click()`);
      await sleep(80);
      const stillThere = await evaluate(cdp, `document.querySelectorAll('.bookmark-item').length`);
      await evaluate(cdp, `document.querySelector('[data-bookmark-clear]').click()`);
      await sleep(250);
      const cleared = await evaluate(
        cdp,
        `(() => ({ empty: !document.querySelector('[data-bookmark-empty]').hidden, badgeHidden: document.querySelector('[data-bookmark-count]').hidden, stored: localStorage.getItem('shanyue-bookmarks') }))()`,
      );
      check(`${label}: 清空需二次确认，确认后恢复空态并隐藏徽标`,
        stillThere === 1 && !!cleared && cleared.empty && cleared.badgeHidden && cleared.stored === '[]',
        JSON.stringify({ stillThere, cleared }));
    },
    '书签-夹入同步与持久化',
  );
}
