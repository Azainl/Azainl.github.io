declare global {
  interface Window {
    __bookmarkSyncBound?: boolean;
  }
}

/**
 * 朱砂书签：纯本地收藏（localStorage），不引后端、不上报。
 *
 * 存储格式：[{ id, slug, addedAt }]，只存定位信息（slug = 文章 id）；
 * 展示用的标题/摘要/标签在书签页由构建期注入的目录表里按 slug 查表还原，
 * 这样改了文章标题或删了文章，书签列表会自动跟随最新标题或自动剔除失效项。
 */
import { onPageLoad } from './lifecycle';
import { url } from '../utils/url';

const STORAGE_KEY = 'shanyue-bookmarks';
const CHANGE_EVENT = 'bookmarks:change';

export interface BookmarkEntry {
  slug: string;
  addedAt: number;
}

export function getBookmarks(): BookmarkEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && typeof x.slug === 'string' && typeof x.addedAt === 'number')
      .map((x) => ({ slug: x.slug, addedAt: x.addedAt }));
  } catch {
    return [];
  }
}

function save(list: BookmarkEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    return;
  }
  document.dispatchEvent(new CustomEvent<BookmarkEntry[]>(CHANGE_EVENT, { detail: list }));
}

export function isBookmarked(slug: string): boolean {
  return getBookmarks().some((b) => b.slug === slug);
}

/** 切换书签状态，返回切换后的状态（true=已夹上书签） */
export function toggleBookmark(slug: string): boolean {
  const list = getBookmarks();
  const idx = list.findIndex((b) => b.slug === slug);
  let next: boolean;
  if (idx >= 0) {
    list.splice(idx, 1);
    next = false;
  } else {
    // 新夹入的排在最前（最近夹入优先）
    list.unshift({ slug, addedAt: Date.now() });
    next = true;
  }
  save(list);
  return next;
}

export function clearBookmarks(): void {
  save([]);
}

// 跨标签页同步：storage 事件只在其他标签页触发，本页已由 save() 派发 change 事件
if (typeof window !== 'undefined' && !window.__bookmarkSyncBound) {
  window.__bookmarkSyncBound = true;
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      document.dispatchEvent(new CustomEvent<BookmarkEntry[]>(CHANGE_EVENT, { detail: getBookmarks() }));
    }
  });
}

interface ArticleMeta {
  title: string;
  description: string;
  tags: string[];
}

function readCatalog(): Record<string, ArticleMeta> {
  const el = document.getElementById('bookmarks-catalog');
  if (!el || !el.textContent) return {};
  try {
    return JSON.parse(el.textContent) as Record<string, ArticleMeta>;
  } catch {
    return {};
  }
}

function formatAddedDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 文章题头的书签标记按钮 */
function initBookmarkMark(): void {
  const btn = document.querySelector<HTMLButtonElement>('[data-bookmark-toggle]');
  if (!btn || btn.dataset.inited === '1') return;
  btn.dataset.inited = '1';
  const slug = btn.dataset.bookmarkToggle!;
  const label = btn.querySelector<HTMLElement>('[data-bookmark-label]');

  const sync = () => {
    const on = isBookmarked(slug);
    btn.classList.toggle('is-saved', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? '移出书签夹' : '夹进书签夹');
    btn.title = on ? '移出书签夹' : '夹进书签夹';
    if (label) label.textContent = on ? '已夹入' : '夹书签';
  };
  sync();

  btn.addEventListener('click', () => {
    const on = toggleBookmark(slug);
    // 只在「夹入」瞬间播落签动效；重启动画先移除再加类
    if (on) {
      btn.classList.remove('bookmark-drop');
      void btn.offsetWidth;
      btn.classList.add('bookmark-drop');
    }
    sync();
  });
  btn.addEventListener('animationend', () => btn.classList.remove('bookmark-drop'));

  document.addEventListener(CHANGE_EVENT, sync);
}

/** 页脚「书签夹」入口的数量徽标 */
function initFooterBadge(): void {
  const badge = document.querySelector<HTMLElement>('[data-bookmark-count]');
  if (!badge || badge.dataset.inited === '1') return;
  badge.dataset.inited = '1';
  const sync = () => {
    const n = getBookmarks().length;
    badge.textContent = String(n);
    badge.hidden = n === 0;
  };
  sync();
  document.addEventListener(CHANGE_EVENT, sync);
}

/** 书签页渲染：从目录表还原最新标题，自动剔除已删除文章的失效书签 */
function initBookmarkShelf(): void {
  const root = document.querySelector<HTMLElement>('[data-bookmark-shelf]');
  if (!root || root.dataset.inited === '1') return;
  root.dataset.inited = '1';
  const listEl = root.querySelector<HTMLOListElement>('[data-bookmark-list]')!;
  const emptyEl = root.querySelector<HTMLElement>('[data-bookmark-empty]')!;
  const countEl = root.querySelector<HTMLElement>('[data-bookmark-total]')!;
  const actionsEl = root.querySelector<HTMLElement>('[data-bookmark-actions]')!;
  const clearBtn = root.querySelector<HTMLButtonElement>('[data-bookmark-clear]')!;
  const exportBtn = root.querySelector<HTMLButtonElement>('[data-bookmark-export]')!;
  const catalog = readCatalog();

  let clearArmedTimer = 0;

  const render = () => {
    const entries = getBookmarks().filter((e) => !!catalog[e.slug]);
    // 顺带清理失效书签（文章已删除或改 slug 时）
    if (entries.length !== getBookmarks().length) {
      save(entries);
    }

    countEl.textContent = String(entries.length);
    listEl.replaceChildren();

    if (entries.length === 0) {
      root.classList.remove('has-bookmarks');
      listEl.hidden = true;
      emptyEl.hidden = false;
      actionsEl.hidden = true;
      return;
    }

    root.classList.add('has-bookmarks');
    emptyEl.hidden = true;
    listEl.hidden = false;
    actionsEl.hidden = false;

    entries.forEach((entry, i) => {
      const meta = catalog[entry.slug];
      const li = document.createElement('li');
      li.className = 'bookmark-item';
      li.style.setProperty('--i', String(i));

      const link = document.createElement('a');
      link.className = 'bookmark-item-main';
      link.href = url(`/posts/${entry.slug}/`);

      const idx = document.createElement('span');
      idx.className = 'bookmark-index';
      idx.textContent = String(i + 1).padStart(2, '0');

      const body = document.createElement('div');
      body.className = 'bookmark-body';

      const title = document.createElement('h2');
      title.className = 'bookmark-title';
      title.textContent = meta.title;

      const desc = document.createElement('p');
      desc.className = 'bookmark-desc';
      desc.textContent = meta.description;

      body.append(title, desc);
      link.append(idx, body);

      const metaBox = document.createElement('div');
      metaBox.className = 'bookmark-side';
      const time = document.createElement('span');
      time.className = 'bookmark-date';
      time.textContent = `夹入于 ${formatAddedDate(entry.addedAt)}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'bookmark-remove';
      remove.textContent = '抽出书签';
      remove.setAttribute('aria-label', `把《${meta.title}》移出书签夹`);
      remove.addEventListener('click', () => {
        const finish = () => {
          const remaining = getBookmarks().filter((b) => b.slug !== entry.slug);
          save(remaining);
        };
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          finish();
          return;
        }
        li.classList.add('is-removing');
        window.setTimeout(finish, 180);
      });
      metaBox.append(time, remove);

      li.append(link, metaBox);
      listEl.appendChild(li);
    });
  };

  clearBtn.addEventListener('click', () => {
    if (clearBtn.dataset.armed === '1') {
      window.clearTimeout(clearArmedTimer);
      clearBtn.dataset.armed = '0';
      clearBtn.textContent = '清空书签夹';
      clearArmedTimer = 0;
      clearBookmarks();
      return;
    }
    clearBtn.dataset.armed = '1';
    clearBtn.textContent = '再点一次确认清空';
    window.clearTimeout(clearArmedTimer);
    clearArmedTimer = window.setTimeout(() => {
      clearBtn.dataset.armed = '0';
      clearBtn.textContent = '清空书签夹';
    }, 3000);
  });

  exportBtn.addEventListener('click', () => {
    const entries = getBookmarks().filter((e) => !!catalog[e.slug]);
    const data = entries.map((e) => ({
      title: catalog[e.slug].title,
      url: new URL(url(`/posts/${e.slug}/`), window.location.origin).href,
      addedAt: new Date(e.addedAt).toISOString(),
    }));
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'shanyue-bookmarks.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  document.addEventListener(CHANGE_EVENT, render);
  render();
}

onPageLoad(() => {
  initBookmarkMark();
  initFooterBadge();
  initBookmarkShelf();
});
