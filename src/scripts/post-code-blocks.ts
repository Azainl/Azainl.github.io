// 复制 / 已复制 用内联 SVG 图标，避免多余文字
const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

/** 代码块：加语言标签 + 复制按钮（图标） */
export function initCodeBlocks() {
  const blocks = document.querySelectorAll('.prose pre.astro-code');
  for (const pre of blocks) {
    if (pre.parentElement?.classList.contains('code-wrap')) continue;

    const lang = pre.getAttribute('data-language') || 'text';
    const wrap = document.createElement('div');
    wrap.className = 'code-wrap';
    pre.parentElement?.insertBefore(wrap, pre);
    wrap.appendChild(pre);

    const label = document.createElement('span');
    label.className = 'code-lang';
    label.textContent = lang;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy';
    btn.innerHTML = COPY_ICON;
    btn.setAttribute('aria-label', `复制 ${lang} 代码`);
    btn.addEventListener('click', async () => {
      const code = pre.querySelector('code');
      const text = (code?.textContent ?? pre.textContent ?? '').trimEnd();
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

    wrap.append(label, btn);
  }
}

