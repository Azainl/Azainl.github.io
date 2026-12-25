// 复制 / 已复制 用内联 SVG 图标，避免多余文字
const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline class="check-path" pathLength="1" points="20 6 9 17 4 12"/></svg>';
const WRAP_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4"/><path d="m16 15-3 3 3 3M3 18h7"/></svg>';

const STORAGE_KEY = 'code-wrap-mode';

function getStoredNowrap(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === 'nowrap';
  } catch {
    return false;
  }
}

/** 代码块：加语言标签 + 折行切换 + 复制按钮 */
export function initCodeBlocks() {
  const nowrap = getStoredNowrap();
  const blocks = document.querySelectorAll('.prose pre.astro-code');
  for (const pre of blocks) {
    if (pre.parentElement?.classList.contains('code-wrap')) continue;

    const lang = pre.getAttribute('data-language') || 'text';
    const wrap = document.createElement('div');
    wrap.className = 'code-wrap' + (nowrap ? ' is-nowrap' : '');
    pre.parentElement?.insertBefore(wrap, pre);
    wrap.appendChild(pre);

    const label = document.createElement('span');
    label.className = 'code-lang';
    label.textContent = lang;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'code-wrap-toggle';
    toggleBtn.innerHTML = WRAP_ICON;
    const syncLabel = () => {
      const isNowrap = wrap.classList.contains('is-nowrap');
      const tip = isNowrap ? '切换为自动换行' : '切换为横向滚动（不换行）';
      toggleBtn.setAttribute('aria-label', tip);
      toggleBtn.title = tip;
      toggleBtn.setAttribute('aria-pressed', String(isNowrap));
    };
    syncLabel();
    toggleBtn.addEventListener('click', () => {
      wrap.classList.toggle('is-nowrap');
      const active = wrap.classList.contains('is-nowrap');
      try {
        sessionStorage.setItem(STORAGE_KEY, active ? 'nowrap' : 'wrap');
      } catch {
        /* 隐私模式下忽略存储异常 */
      }
      syncLabel();
      // 当前页其他代码块同步，保持一致视图
      document.querySelectorAll('.code-wrap').forEach((w) => {
        w.classList.toggle('is-nowrap', active);
      });
      document.querySelectorAll<HTMLButtonElement>('.code-wrap-toggle').forEach((b) => {
        const tip = active ? '切换为自动换行' : '切换为横向滚动（不换行）';
        b.setAttribute('aria-label', tip);
        b.title = tip;
        b.setAttribute('aria-pressed', String(active));
      });
    });

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy';
    btn.innerHTML = COPY_ICON;
    btn.setAttribute('aria-label', `复制 ${lang} 代码`);
    btn.addEventListener('click', async () => {
      const codeEl = pre.querySelector('code');
      const text = (codeEl?.textContent ?? pre.textContent ?? '').trimEnd();
      try {
        await navigator.clipboard.writeText(text);
        btn.innerHTML = CHECK_ICON;
        btn.classList.add('copied');
      } catch {
        btn.classList.add('copy-failed');
        window.setTimeout(() => btn.classList.remove('copy-failed'), 1600);
        return;
      }
      window.setTimeout(() => {
        btn.innerHTML = COPY_ICON;
        btn.classList.remove('copied');
      }, 1600);
    });

    wrap.append(label, toggleBtn, btn);

    // 横向滚动时右侧若还有未显示内容，加边缘暖纸渐隐遮罩提示
    const syncEdgeFade = () => {
      const isNoWrap = wrap.classList.contains('is-nowrap');
      const hasMoreRight = isNoWrap && pre.scrollLeft + pre.clientWidth < pre.scrollWidth - 4;
      wrap.classList.toggle('has-more-right', hasMoreRight);
    };
    pre.addEventListener('scroll', syncEdgeFade, { passive: true });
    toggleBtn.addEventListener('click', () => window.requestAnimationFrame(syncEdgeFade));
    syncEdgeFade();
  }
}
