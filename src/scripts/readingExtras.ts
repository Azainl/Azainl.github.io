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

  // 以「阅读视线线」（距视口顶部 1/3 高度处）相对正文起点的位置作为阅读比例，
  // 不把整个屏幕高度误算进已读进度（旧公式多加了 innerHeight*0.7 导致偏差 30%）。
  const readLine = () => window.scrollY + window.innerHeight / 3;
  const getRatio = () => {
    const top = content.getBoundingClientRect().top + window.scrollY;
    const total = content.scrollHeight;
    if (total <= 0) return 0;
    return Math.max(0, Math.min(1, (readLine() - top) / total));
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
    const targetY = top + content.scrollHeight * cur.ratio - window.innerHeight / 3;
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


/** 剪贴板 API 被拒绝或不支持时，退回隐藏 textarea + execCommand('copy') */
function fallbackCopyText(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return fallbackCopyText(text);
  }
}

function initCiteCopy(): void {
  const btn = document.querySelector<HTMLButtonElement>('[data-cite-copy]');
  if (!btn || btn.dataset.inited === '1') return;
  btn.dataset.inited = '1';
  const label = btn.querySelector<HTMLElement>('[data-cite-label]');
  let timer = 0;

  btn.addEventListener('click', async () => {
    const text = btn.dataset.citeText || '';
    const ok = await writeClipboard(text);
    btn.classList.remove('cite-failed');
    if (ok) {
      btn.classList.add('copied');
      if (label) label.textContent = '已复制';
    } else {
      btn.classList.add('cite-failed');
      if (label) label.textContent = '请手动复制';
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      btn.classList.remove('copied', 'cite-failed');
      if (label) label.textContent = '复制引文';
    }, 2000);
  });
}

onPageLoad(() => {
  initReadingResume();
  initCiteCopy();
});
