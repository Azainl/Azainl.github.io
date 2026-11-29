/**
 * 文末分享工具条。
 *
 * 两个按钮在服务端都带 hidden：先绑定事件、再显示，避免无 JS 或脚本报错时
 * 留下按不动的控件。URL 一律取服务端写好的 canonical，不用 location.href。
 */
export function initPostActions() {
  const actions = document.querySelector<HTMLElement>('[data-post-actions]');
  const copyBtn = actions?.querySelector<HTMLButtonElement>('[data-copy-link]');
  const shareBtn = actions?.querySelector<HTMLButtonElement>('[data-share]');
  const status = actions?.querySelector<HTMLElement>('[data-action-status]');
  if (!actions || !copyBtn || !status) return;

  const copyLabel = copyBtn.querySelector<HTMLElement>('[data-copy-label]');
  let restoreTimer = 0;

  const announce = (message: string) => {
    // 先清空再在下一帧写入，同样的话重复触发时读屏也会再播报一次
    status.textContent = '';
    requestAnimationFrame(() => {
      status.textContent = message;
    });
  };

  const copy = async (message = '链接已复制') => {
    try {
      const text = copyBtn.dataset.url ?? '';
      if (!text) throw new Error('empty canonical');
      await navigator.clipboard.writeText(text);
      copyBtn.classList.add('copied');
      if (copyLabel) copyLabel.textContent = '已复制';
      announce(message);
      window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(() => {
        copyBtn.classList.remove('copied');
        if (copyLabel) copyLabel.textContent = '复制链接';
      }, 1600);
      return true;
    } catch {
      announce('复制失败，请从地址栏复制');
      return false;
    }
  };

  copyBtn.addEventListener('click', () => {
    void copy();
  });

  if (shareBtn) {
    const shareUrl = shareBtn.dataset.url ?? '';
    const shareTitle = shareBtn.dataset.title ?? document.title;
    if (typeof navigator.share === 'function') {
      shareBtn.addEventListener('click', async () => {
        try {
          await navigator.share({ title: shareTitle, url: shareUrl });
        } catch (error) {
          // 用户主动取消不是错误，不打扰
          if ((error as DOMException)?.name === 'AbortError') return;
          const copied = await copy('分享不可用，链接已复制');
          if (!copied) announce('分享不可用，请从地址栏复制');
        }
      });
      shareBtn.hidden = false;
    }
  }

  actions.hidden = false;
  copyBtn.hidden = false;
}

