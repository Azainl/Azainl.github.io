import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkExternalLinks } from './external-links.mjs';

/** 打印版式 */
export async function runPrintChecks({
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
}) {
  // ---- T-37 打印样式：只留正文，深色主题也印浅色 ----
  // 用 CDP 切换 print 媒体读取计算样式。关键在**恢复 screen**：
  // 不恢复的话后续断言会全部跑在打印版面上，得到一堆假红/假绿。
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      // 屏幕端：打印专用 URL 必须不可见（它是隐藏元素，不是靠颜色藏）
      const screenState = await evaluate(
        cdp,
        `(() => ({
        urlDisplay: getComputedStyle(document.querySelector('.print-url')).display,
        canonical: document.querySelector('link[rel="canonical"]')?.href || '',
        dark: document.documentElement.classList.contains('dark'),
      }))()`,
      );
      check(
        `${label}: 打印专用 URL 在屏幕端隐藏`,
        screenState.urlDisplay === 'none' && !!screenState.canonical,
        `display=${screenState.urlDisplay} canonical=${screenState.canonical ? '有' : '无'}`,
      );

      await cdp.send('Emulation.setEmulatedMedia', {
        media: 'print',
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });

      const printed = await evaluate(
        cdp,
        `(() => {
        const hiddenSelectors = [
          '.site-header', '.site-footer', '.skip-link', '.post-back',
          '.toc-toggle', '.toc-rail', '.toc-backdrop', '.related',
          '.post-series-nav', '.post-nav', '.post-footer .back',
          '.post-actions', '.code-copy',
        ];
        const shownSelectors = ['.prose', '.post-title', '.post-meta', '.post-revision'];
        const state = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const s = getComputedStyle(el);
          return { display: s.display, visibility: s.visibility, opacity: s.opacity };
        };
        const hiddenBad = hiddenSelectors
          .map((sel) => ({ sel, s: state(sel) }))
          .filter(({ s }) => !s || s.display !== 'none')
          .map(({ sel, s }) => sel + '=' + (s ? s.display : 'missing'));
        const shownBad = shownSelectors
          .map((sel) => ({ sel, s: state(sel) }))
          .filter(({ s }) => !s || s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0')
          .map(({ sel, s }) => sel + '=' + (s ? s.display + '/' + s.visibility + '/' + s.opacity : 'missing'));

        const body = getComputedStyle(document.body);
        const url = document.querySelector('.print-url');
        const urlStyle = url ? getComputedStyle(url) : null;

        // 代码块里取一个真实 span，与 --shiki-light / --shiki-dark 的解析值对比。
        // 探针必须挂在 span 内部：两个变量是 Shiki 写在 span 的行内样式上的，
        // 挂到 body 上会解析失败，得到两个相同的继承色，断言就失去判别力。
        const span = document.querySelector('.prose .astro-code span');
        const probe = document.createElement('i');
        probe.style.cssText = 'position:absolute;left:-9999px';
        let light = '';
        let dark = '';
        if (span) {
          span.appendChild(probe);
          probe.style.color = 'var(--shiki-light)';
          light = getComputedStyle(probe).color;
          probe.style.color = 'var(--shiki-dark)';
          dark = getComputedStyle(probe).color;
          probe.remove();
        }
        const codeColor = span ? getComputedStyle(span).color : '';
        const codeBg = span ? getComputedStyle(span).backgroundColor : '';

        // 外链补 URL：临时插入一个正文外链与一个图片链接，读 ::after 后立刻移除
        const prose = document.querySelector('.prose');
        const a = document.createElement('a');
        a.href = 'https://example.com/print-probe';
        a.textContent = '外部链接';
        prose.appendChild(a);
        const linkAfter = getComputedStyle(a, '::after').content;
        const imgA = document.createElement('a');
        imgA.href = 'https://example.com/print-image';
        imgA.innerHTML = '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
        prose.appendChild(imgA);
        const imgAfter = getComputedStyle(imgA, '::after').content;
        a.remove();
        imgA.remove();

        return {
          hiddenBad, shownBad,
          bodyBg: body.backgroundColor, bodyColor: body.color,
          dark: document.documentElement.classList.contains('dark'),
          urlDisplay: urlStyle?.display ?? 'missing',
          urlText: url?.textContent.trim() ?? '',
          canonical: document.querySelector('link[rel="canonical"]')?.href || '',
          hasCode: !!span,
          codeColor, codeBg, light, darkColor: dark,
          linkAfter, imgAfter,
        };
      })()`,
      );

      check(
        `${label}: 打印时隐藏页头、目录、相关文章与操作控件`,
        printed.hiddenBad.length === 0,
        printed.hiddenBad.slice(0, 4).join(' | ') || '全部 display:none',
      );
      check(
        `${label}: 打印时保留正文与元信息`,
        printed.shownBad.length === 0,
        printed.shownBad.slice(0, 4).join(' | ') ||
          '正文/标题/元信息/修订记录均可见',
      );
      check(
        `${label}: 打印 URL 可见且等于 canonical`,
        printed.urlDisplay === 'block' &&
          printed.urlText === `原文：${printed.canonical}`,
        `display=${printed.urlDisplay} text=${printed.urlText.slice(0, 90)}`,
      );
      check(
        `${label}: 深色主题打印强制浅底深字与 Shiki light`,
        printed.dark &&
          printed.bodyBg === 'rgb(255, 255, 255)' &&
          printed.bodyColor === 'rgb(17, 17, 17)' &&
          printed.hasCode &&
          printed.codeColor === printed.light &&
          printed.codeColor !== printed.darkColor,
        `dark=${printed.dark} bg=${printed.bodyBg} ink=${printed.bodyColor} code=${printed.codeColor} light=${printed.light} dark=${printed.darkColor} bg=${printed.codeBg}`,
      );
      check(
        `${label}: 打印时正文外链补 URL、图片链接不补`,
        printed.linkAfter.includes('https://example.com/print-probe') &&
          !printed.imgAfter.includes('https://example.com/print-image'),
        `a::after=${printed.linkAfter.slice(0, 70)} img::after=${printed.imgAfter.slice(0, 40)}`,
      );

      // 必须恢复屏幕媒体，否则后面所有断言都会在打印版面上跑
      await cdp.send('Emulation.setEmulatedMedia', {
        media: 'screen',
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
      const restored = await evaluate(
        cdp,
        `(() => ({
        header: getComputedStyle(document.querySelector('.site-header')).display,
        url: getComputedStyle(document.querySelector('.print-url')).display,
      }))()`,
      );
      check(
        `${label}: 打印断言后恢复 screen 且无样式泄漏`,
        restored.header !== 'none' && restored.url === 'none',
        `header=${restored.header} print-url=${restored.url}`,
      );
    },
    '文章页打印',
    { dark: true },
  );
}
