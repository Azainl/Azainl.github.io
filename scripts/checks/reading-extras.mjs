/** 阅读辅助增强：断点续读提示与引用本文复制 */
export async function runReadingExtrasChecks({ BASE, check, runPage, evaluate, sleep }) {
  // 1. 断点续读：预置进度 → 打开页面出现提示 → 点击继续滚动到对应位置并隐藏提示 → 点关闭不再显示
  await runPage(
    `${BASE}/posts/waiting-is-work/`,
    async (cdp, label) => {
      // 先真实滚动到约 50% 的正文位置触发保存，再访问该页查看提示
      await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.prose');
          const top = p.getBoundingClientRect().top + window.scrollY;
          window.scrollTo({ top: top + p.scrollHeight * 0.45, behavior: 'instant' });
        })()`,
      );
      await sleep(400);
      const storedRatio = await evaluate(
        cdp,
        `(() => { const d = JSON.parse(localStorage.getItem('shanyue-reading-progress') || '{}'); return d['waiting-is-work']?.ratio || 0; })()`,
      );
      // 回到顶部后手动触发一次页面内重评估（模拟再次打开此文的场景由后续新 runPage 覆盖）
      check(`${label}: 滚动超过阈值后进度已写入 localStorage`, storedRatio > 0.15, 'ratio=' + storedRatio);
    },
    '续读-进度落盘',
    {
      initScript: '',
    },
  );

  // 预置一条 50% 的进度后首次打开文章：提示条出现，文案带百分比，点击「继续阅读」后跳到正文并隐藏提示
  await runPage(
    `${BASE}/posts/waiting-is-work/`,
    async (cdp, label) => {
      const initial = await evaluate(
        cdp,
        `(() => {
          const b = document.querySelector('[data-reading-resume]');
          return { hidden: b.hidden, text: b.querySelector('[data-resume-note]').textContent.trim(), y: window.scrollY };
        })()`,
      );
      await evaluate(cdp, `document.querySelector('[data-resume-continue]').click()`);
      await sleep(1400);
      const after = await evaluate(
        cdp,
        `(() => ({ hidden: document.querySelector('[data-reading-resume]').hidden, y: Math.round(window.scrollY) }))()`,
      );
      check(
        `${label}: 有历史进度时显示续读提示（含百分比且初始不自动滚动）`,
        !!initial && initial.hidden === false && initial.text.includes('%') && initial.y === 0,
        JSON.stringify(initial),
      );
      check(
        `${label}: 点击「继续阅读」滚离页首并隐藏提示条`,
        !!after && after.hidden === true && after.y > 300,
        JSON.stringify(after),
      );
    },
    '续读-提示与跳转',
    {
      initScript: `localStorage.setItem('shanyue-reading-progress', JSON.stringify({ 'waiting-is-work': { ratio: 0.5, updatedAt: Date.now() } }));`,
    },
  );

  // 2. 引用本文：文本含标题与 canonical，复制后按钮反馈「已复制」
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await evaluate(
        cdp,
        `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__citedText = t; } } })`,
      );
      const before = await evaluate(
        cdp,
        `(() => { const b = document.querySelector('[data-cite-copy]'); return { text: b.dataset.citeText, visible: b.getBoundingClientRect().height > 0 }; })()`,
      );
      await evaluate(cdp, `document.querySelector('[data-cite-copy]').click()`);
      await sleep(120);
      const after = await evaluate(
        cdp,
        `(() => { const b = document.querySelector('[data-cite-copy]'); return { label: b.querySelector('[data-cite-label]').textContent, copied: b.classList.contains('copied'), copiedText: window.__citedText }; })()`,
      );
      check(
        `${label}: 引用文本包含作者、书名、站点名与 canonical 链接`,
        !!before && before.visible && before.text.includes('Azain') && before.text.includes('blog-build-notes') && before.text.includes('https://azainl.github.io/posts/blog-build-notes/'),
        JSON.stringify(before),
      );
      check(
        `${label}: 点击复制引文写入剪贴板并切换为「已复制」状态`,
        !!after && after.label === '已复制' && after.copied && after.copiedText === before.text,
        JSON.stringify(after),
      );
    },
    '引用-复制本文',
  );
  // 3. 命令面板快捷键提示底栏与位置进度
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const box = await evaluate(cdp, `(() => { const r = document.querySelector('.header-search-input').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await sleep(700);
      const visible = await evaluate(cdp, `(() => { const h = document.querySelector('.search-popover-hint'); return { h: h ? h.getBoundingClientRect().height : 0, kbds: h ? h.querySelectorAll('kbd').length : 0, pos: document.querySelector('[data-hint-pos]')?.textContent || '' }; })()`);
      await evaluate(cdp, `document.querySelector('.header-search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
      await sleep(100);
      const posAfter = await evaluate(cdp, `document.querySelector('[data-hint-pos]')?.textContent || ''`);
      check(
        `${label}: 弹层底部展示快捷键提示键帽，方向键选择后右侧显示位置进度`,
        !!visible && visible.h > 20 && visible.kbds === 3 && visible.pos === '' && posAfter.startsWith('1 ') && posAfter.includes('/'),
        JSON.stringify({ visible, posAfter }),
      );
    },
    '交互-命令面板快捷键提示栏',
  );

  // 4. 回到顶部按钮进度圆环与 Aa 字号调节
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, 900)`);
      await sleep(300);
      const ring = await evaluate(
        cdp,
        `(() => {
          const b = document.getElementById('back-to-top');
          const bar = b.querySelector('.btt-ring-bar');
          const icon = b.querySelector('svg');
          return {
            dashoffset: parseFloat(getComputedStyle(bar).strokeDashoffset),
            iconRotate: getComputedStyle(icon).transform,
            radius: getComputedStyle(b).borderRadius,
          };
        })()`,
      );
      check(
        `${label}: 回到顶部按钮有随滚动绘制的朱砂进度环（dashoffset < 100），首 SVG 仍为箭头不旋转污染`,
        !!ring && ring.dashoffset < 100 && ring.dashoffset >= 0 && ring.iconRotate === 'matrix(0, 1, -1, 0, 0, 0)',
        JSON.stringify(ring),
      );

      const fsInit = await evaluate(
        cdp,
        `(() => { const p = document.querySelector('.prose'); return { size: getComputedStyle(p).fontSize, pressed: document.querySelector('.fs-btn[aria-pressed="true"]')?.dataset.fs }; })()`,
      );
      await evaluate(cdp, `document.querySelector('.fs-btn[data-fs="large"]').click()`);
      await sleep(300);
      const fsLarge = await evaluate(
        cdp,
        `(() => { const p = document.querySelector('.prose'); return { size: getComputedStyle(p).fontSize, pressed: document.querySelector('.fs-btn[aria-pressed="true"]')?.dataset.fs, stored: localStorage.getItem('shanyue-font-scale'), status: document.querySelector('[data-fs-status]').textContent }; })()`,
      );
      check(
        `${label}: 正文字号默认 18px（标准档），点「大字」变为 20.5px、记住偏好且根字号不受影响`,
        !!fsInit && fsInit.size === '18px' && fsInit.pressed === 'normal' &&
          !!fsLarge && fsLarge.size === '20.5px' && fsLarge.pressed === 'large' && fsLarge.stored === 'large' && fsLarge.status.includes('大字') &&
          (await evaluate(cdp, `getComputedStyle(document.documentElement).fontSize`)) === '16px',
        JSON.stringify({ fsInit, fsLarge }),
      );
    },
    '交互-进度环与正文字号调节',
  );
}
