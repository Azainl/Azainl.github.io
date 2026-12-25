/**
 * 阅读辅助增强：「断点续读」本地进度记忆 + 「引用本文」一键复制。
 * 纯本地实现，零依赖；所有节点在模板中默认 hidden，由 JS 按需开启。
 */
import { onPageLoad } from './lifecycle';

const STORAGE_KEY = 'shanyue-reading-progress';
const MAX_ITEMS = 40;
const MIN_RATIO = 0.15;
const MAX_RATIO = 0.95;
const THIRTY_DAYS = 30 * 24 * 3600 * 1000;

interface ProgressRecord {
  ratio: number;
  updatedAt: number;
}

function readAll(): Record<string, ProgressRecord> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(data: Record<string, ProgressRecord>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* 隐私模式下忽略 */
  }
}

function cleanExpired(data: Record<string, ProgressRecord>): Record<string, ProgressRecord> {
  const out: Record<string, ProgressRecord> = {};
  const now = Date.now();
  for (const [slug, rec] of Object.entries(data)) {
    if (rec && typeof rec.ratio === 'number' && now - rec.updatedAt < THIRTY_DAYS) out[slug] = rec;
  }
  return out;
}

let progressCleanup: (() => void) | undefined;

function initReadingResume(): void {
  if (progressCleanup) {
    progressCleanup();
    progressCleanup = undefined;
  }
  const bar = document.querySelector<HTMLElement>('[data-reading-resume]');
  const content = document.querySelector<HTMLElement>('.prose');
  if (!bar || !content) return;

  const slug = bar.dataset.readingResume || '';
  if (!slug) return;

  const continueBtn = bar.querySelector<HTMLButtonElement>('[data-resume-continue]')!;
  const dismissBtn = bar.querySelector<HTMLButtonElement>('[data-resume-dismiss]')!;
  const note = bar.querySelector<HTMLElement>('[data-resume-note]')!;

  let dismissed = false;
  let resuming = false;
  let hideTimer = 0;

  const getRatio = () => {
    const top = content.getBoundingClientRect().top + window.scrollY;
    const total = content.scrollHeight;
    if (total <= 0) return 0;
    const readDepth = window.scrollY + window.innerHeight - top - window.innerHeight * 0.3;
    return Math.max(0, Math.min(1, readDepth / total));
  };

  const hideBar = () => {
    bar.classList.add('is-leaving');
    hideTimer = window.setTimeout(() => {
      bar.hidden = true;
      bar.classList.remove('is-leaving');
    }, 180);
  };

  const restore = cleanExpired(readAll());
  writeAll(restore);
  const prev = restore[slug];
  if (prev && prev.ratio >= MIN_RATIO && prev.ratio <= MAX_RATIO) {
    note.textContent = `上次读到约 ${Math.round(prev.ratio * 100)}% 处`;
    bar.hidden = false;
  } else {
    bar.hidden = true;
  }

  const onContinue = () => {
    const cur = readAll()[slug];
    if (!cur) return;
    const top = content.getBoundingClientRect().top + window.scrollY;
    const targetY = top + content.scrollHeight * cur.ratio - window.innerHeight * 0.7;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    resuming = true;
    hideBar();
    window.scrollTo({ top: Math.max(0, Math.round(targetY)), behavior: reduce ? 'auto' : 'smooth' });
    window.setTimeout(() => { resuming = false; }, reduce ? 120 : 1200);
  };

  const onDismiss = () => {
    dismissed = true;
    hideBar();
  };

  continueBtn.addEventListener('click', onContinue);
  dismissBtn.addEventListener('click', onDismiss);

  let raf = 0;
  const save = () => {
    raf = 0;
    if (resuming || dismissed) return;
    const ratio = getRatio();
    const all = readAll();
    if (ratio > MAX_RATIO) {
      delete all[slug];
      writeAll(all);
      return;
    }
    if (ratio < 0.05) return;
    all[slug] = { ratio, updatedAt: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > MAX_ITEMS) {
      keys.sort((a, b) => all[a].updatedAt - all[b].updatedAt);
      for (const k of keys.slice(0, keys.length - MAX_ITEMS)) delete all[k];
    }
    writeAll(all);
  };
  const onScroll = () => {
    if (!raf) raf = window.requestAnimationFrame(save);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  progressCleanup = () => {
    window.removeEventListener('scroll', onScroll);
    continueBtn.removeEventListener('click', onContinue);
    dismissBtn.removeEventListener('click', onDismiss);
    if (raf) window.cancelAnimationFrame(raf);
    window.clearTimeout(hideTimer);
  };
}

function initCiteCopy(): void {
  const btn = document.querySelector<HTMLButtonElement>('[data-cite-copy]');
  if (!btn || btn.dataset.inited === '1') return;
  btn.dataset.inited = '1';
  const label = btn.querySelector<HTMLElement>('[data-cite-label]');
  let timer = 0;

  btn.addEventListener('click', async () => {
    const text = btn.dataset.citeText || '';
    try {
      await navigator.clipboard.writeText(text);
      btn.classList.remove('cite-failed');
      btn.classList.add('copied');
      if (label) label.textContent = '已复制';
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        btn.classList.remove('copied');
        if (label) label.textContent = '复制引文';
      }, 1600);
    } catch {
      btn.classList.add('cite-failed');
      window.setTimeout(() => btn.classList.remove('cite-failed'), 1600);
    }
  });
}


const FS_KEY = 'shanyue-font-scale';
const FS_PRESETS: Record<string, { label: string; px: number; value: string }> = {
  normal: { label: '标准字号', px: 18, value: '18px' },
  comfortable: { label: '舒适字号', px: 19, value: '19px' },
  large: { label: '大字字号', px: 20.5, value: '20.5px' },
};

function applyFontScale(key: string, announceEl: HTMLElement | null, silent = false): void {
  const preset = FS_PRESETS[key] || FS_PRESETS.normal;
  // 只作用于正文 .prose 元素本身：不动全局 --text-md 令牌（首页导语也用它），
  // 也不改根字号（避免影响 rem 版心网格）；换页后新 .prose 在 onPageLoad 重新应用。
  document.querySelectorAll<HTMLElement>('.prose').forEach((el) => {
    el.style.fontSize = preset.value;
  });
  document.querySelectorAll<HTMLButtonElement>('[data-fs]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.fs === (FS_PRESETS[key] ? key : 'normal')));
  });
  if (announceEl && !silent) announceEl.textContent = '正文已切换为' + preset.label;
}

function initFontScale(): void {
  const ctl = document.querySelector<HTMLElement>('[data-font-size-ctl]');
  if (!ctl || ctl.dataset.inited === '1') return;
  ctl.dataset.inited = '1';
  const status = document.querySelector<HTMLElement>('[data-fs-status]');
  let stored = 'normal';
  try {
    const saved = localStorage.getItem(FS_KEY) || 'normal';
    if (FS_PRESETS[saved]) stored = saved;
  } catch { /* ignore */ }
  applyFontScale(stored, status, true);

  ctl.querySelectorAll<HTMLButtonElement>('[data-fs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.fs || 'normal';
      try { localStorage.setItem(FS_KEY, key); } catch { /* ignore */ }
      applyFontScale(key, status);
      ctl.classList.remove('fs-tick');
      void ctl.offsetWidth;
      ctl.classList.add('fs-tick');
    });
  });
}

onPageLoad(() => {
  initReadingResume();
  initCiteCopy();
  initFontScale();
});
