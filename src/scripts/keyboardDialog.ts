import { onPageLoad } from './lifecycle';
/**
 * 全局键盘快捷键速查浮层（BaseLayout 引入，全站可用）。
 * 按 ? 键或点击页脚「快捷键」入口打开；原生 <dialog> 支持 Esc 与点背景关闭。
 */
// ---- ? 键键盘快捷键速查浮层 ----
const SHORTCUT_ROWS: [string, string][] = [
  ['Ctrl / ⌘ + K', '打开站内搜索与命令面板'],
  ['↑  ↓', '在搜索弹层中上下选择'],
  ['Enter', '打开当前选中的文章'],
  ['Esc', '收起搜索弹层或关闭浮层'],
  ['/', '在本篇文章内查找文字（仅文章页，Enter 下一处）'],
  ['j', '跳到下一小节（文章页）'],
  ['k', '回到上一小节（文章页）'],
  ['←  →', '在分页列表页翻到上一页 / 下一页'],
  ['n / p', '连续阅读：跳更早一篇 / 更新一篇（文章页）'],
  ['?', '显示 / 隐藏本快捷键速查'],
];

let scDialog: HTMLDialogElement | null = null;

function ensureShortcutsDialog(): HTMLDialogElement {
  if (scDialog) return scDialog;
  const el = document.createElement('dialog');
  el.className = 'shortcut-dialog';
  el.setAttribute('aria-label', '键盘快捷键速查');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'shortcut-dialog-close';
  close.setAttribute('aria-label', '关闭快捷键速查');
  close.textContent = '×';
  close.addEventListener('click', () => el.close());

  const h = document.createElement('h2');
  h.textContent = '键盘快捷键';
  const list = document.createElement('dl');
  list.className = 'shortcut-list';
  for (const [k, desc] of SHORTCUT_ROWS) {
    const dt = document.createElement('dt');
    k.split(' + ').forEach((part, i) => {
      if (i > 0) dt.append(document.createTextNode(' + '));
      const kbd = document.createElement('kbd');
      kbd.textContent = part;
      dt.appendChild(kbd);
    });
    const dd = document.createElement('dd');
    dd.textContent = desc;
    list.append(dt, dd);
  }
  el.append(close, h, list);
  el.addEventListener('click', (e) => {
    if (e.target === el) el.close();
  });
  document.body.appendChild(el);
  scDialog = el;
  return el;
}

document.addEventListener('astro:before-preparation', () => { if (scDialog?.open) scDialog.close(); });

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (e.key !== '?') return;
    const t = e.target as HTMLElement | null;
    if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || t.isContentEditable)) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    const dlg = ensureShortcutsDialog();
    if (dlg.open) dlg.close();
    else dlg.showModal();
  });

export function openShortcutsDialog(): void {
  const d = ensureShortcutsDialog();
  if (!d.open) d.showModal();
}

onPageLoad(() => {
  document.querySelectorAll<HTMLButtonElement>('[data-open-shortcuts]').forEach((btn) => {
    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', openShortcutsDialog);
  });
});
