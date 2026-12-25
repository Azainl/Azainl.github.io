import { getPublishedPosts } from '../utils/posts';
import { CONTENT_LIMIT, stripMarkdown } from '../utils/search-index';

/**
 * 索引正文保留行内代码文字，并从围栏代码块提取可检索标识符；截断上限统一在
 * `src/utils/search-index.ts` 的 `CONTENT_LIMIT` 维护（2026-12-25 从 500 调整为 1200，
 * 避免正文后半段排错与结论无法被搜到；60 篇阈值处再一并评估 Pagefind 分片）。
 */

/**
 * 迁移到 Pagefind 的提醒阈值。
 *
 * 当前实现是「整包下载 + `includes` 全串匹配」：索引体积随文章数线性增长。
 * 实测 51 篇时（截 500 字 + 删代码）raw 80.6 KB / gzip 35.5 KB；
 * 2026-12-25 起保留代码标识符并放宽到 1200 字，体积以构建时实测输出为准，
 * 到那时值得换成 Pagefind（分片按需加载 + 中文分词）。
 *
 * 到达 60 篇先做 Pagefind 评估，到达 80 篇必须做出迁移决定。
 * 这里只报警、不阻断构建：阈值到了就该有人做决定，但不该让发布挂掉。
 * 迁移步骤见 docs/操作文档.md 第 6.4 节。
 */
const PAGEFIND_REVIEW_THRESHOLD = 60;
const PAGEFIND_THRESHOLD = 80;

export async function GET() {
  const posts = await getPublishedPosts();

  const items = posts.map((post) => ({
    slug: post.id,
    title: post.data.title,
    description: post.data.description,
    date: post.data.date.toISOString(),
    tags: post.data.tags,
    // 索引只需要够搜索用，正文截断避免文件随文章数线性膨胀
    // Content Layer API 里 body 是 string | undefined（条目也可能只有 data）
    content: stripMarkdown(post.body ?? '').slice(0, CONTENT_LIMIT),
  }));

  // 体积口径必须用 Buffer.byteLength：JSON.stringify(...).length 数的是 UTF-16 码元，
  // 中文各占 1 个码元但 UTF-8 编成 3 字节，实测会低报 2.4 倍（24 KB vs 59 KB）。
  const bytes = Buffer.byteLength(JSON.stringify(items), 'utf8');

  if (items.length >= PAGEFIND_REVIEW_THRESHOLD) {
    const kb = Math.round(bytes / 1024);
    const action =
      items.length >= PAGEFIND_THRESHOLD ? '必须迁移到 Pagefind' : '应开始评估 Pagefind';
    console.warn(
      `[search] 文章数已达 ${items.length} 篇，search.json 约 ${kb} KB（raw；` +
        `gzip 通常只有 raw 的 45%，约 ${Math.round(bytes * 0.45 / 1024)} KB）。` +
        `${action}（分片索引 + 中文分词），步骤见 docs/操作文档.md 6.4。`,
    );
  }

  return new Response(JSON.stringify(items), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
