import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERIES } from '../src/data/series.ts';
import { TAGS } from '../src/data/tags.ts';
import { TOPICS } from '../src/data/topics.ts';
import { isReleased } from '../src/utils/release.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const POSTS_DIR = resolve(ROOT, 'src/content/posts');
const PUBLIC_DIR = resolve(ROOT, 'public');
const MIN_DESCRIPTION = 20;
const MAX_DESCRIPTION = 120;
const tagNames = new Set(TAGS.map((tag) => tag.name));
const seriesNames = new Set(SERIES.map((series) => series.name));

interface ParsedPost {
  file: string;
  id: string;
  frontmatter: string;
  body: string;
}

interface ContentIssue {
  file: string;
  message: string;
}

function parsePost(file: string): ParsedPost {
  const text = readFileSync(file, 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) {
    throw new Error('缺少合法的 YAML frontmatter');
  }

  const filename = basename(file);
  return {
    file: filename,
    id: filename.slice(0, -extname(filename).length),
    frontmatter: match[1],
    body: match[2],
  };
}

function field(frontmatter: string, key: string): string | undefined {
  return new RegExp(`^${key}:\\s*(.*?)\\s*$`, 'm').exec(frontmatter)?.[1];
}

function quotedField(frontmatter: string, key: string): string | undefined {
  const raw = field(frontmatter, key);
  if (raw === undefined) return undefined;
  if (!raw.startsWith('"')) return raw;

  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${key} 使用了无法解析的引号字符串`);
  }
}

function tagsOf(frontmatter: string): string[] {
  const raw = field(frontmatter, 'tags');
  if (!raw) return [];

  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((tag) => typeof tag === 'string')
      ? parsed
      : [];
  } catch {
    throw new Error('tags 必须是 JSON 风格的单行数组');
  }
}

function withoutFences(markdown: string): string {
  return markdown.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\s*$/gm, '');
}

function pushIssue(issues: ContentIssue[], file: string, message: string): void {
  issues.push({ file, message });
}

function checkImages(post: ParsedPost, issues: ContentIssue[]): number {
  const body = withoutFences(post.body);
  const lines = body.split(/\r?\n/);
  let count = 0;

  lines.forEach((line, index) => {
    const image = /^!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line);
    if (!image) return;
    count += 1;

    const [, alt, source] = image;
    if (!alt.trim()) {
      pushIssue(issues, post.file, `第 ${index + 1} 行图片缺少 alt`);
    }
    if (/\.(?:avif|gif|jpe?g|png|webp)$/i.test(alt)) {
      pushIssue(issues, post.file, `第 ${index + 1} 行 alt 不能只是文件名`);
    }

    if (!/^https?:/i.test(source)) {
      const imagePath = resolve(POSTS_DIR, source);
      if (!existsSync(imagePath) || !statSync(imagePath).isFile()) {
        pushIssue(issues, post.file, `图片不存在：${source}`);
      }
    }

    const credit = lines.slice(index + 1, index + 4).some((next) => /^\*题图来自 .+\*$/.test(next.trim()));
    if (!credit) {
      pushIssue(issues, post.file, `第 ${index + 1} 行图片缺少紧随其后的题图署名行`);
    }
  });

  return count;
}

const issues: ContentIssue[] = [];
const files = readdirSync(POSTS_DIR)
  .filter((name) => name.endsWith('.md'))
  .sort();
let imageCount = 0;
/** 系列名 → 成员（file + seriesOrder）。循环里收集，循环后查重复与单篇。 */
const seriesMembers = new Map<string, { file: string; order: number | null }[]>();

for (const name of files) {
  let post: ParsedPost;
  try {
    post = parsePost(resolve(POSTS_DIR, name));
  } catch (error) {
    pushIssue(issues, name, error instanceof Error ? error.message : String(error));
    continue;
  }

  try {
    const description = quotedField(post.frontmatter, 'description') ?? '';
    if (description.length < MIN_DESCRIPTION || description.length > MAX_DESCRIPTION) {
      pushIssue(
        issues,
        post.file,
        `description 长度 ${description.length}，应为 ${MIN_DESCRIPTION}–${MAX_DESCRIPTION} 字`,
      );
    }

    const tags = tagsOf(post.frontmatter);
    for (const tag of tags) {
      if (!tagNames.has(tag)) {
        pushIssue(issues, post.file, `未登记标签「${tag}」，请先添加到 src/data/tags.ts`);
      }
    }

    const series = quotedField(post.frontmatter, 'series');
    if (series && !seriesNames.has(series)) {
      pushIssue(issues, post.file, `未登记系列「${series}」，请先添加到 src/data/series.ts`);
    }
    // 系列是手写 frontmatter 维护的，漏写 seriesOrder 不会让构建失败——
    // 页面照常渲染，只是顺序静默变错。这里显式拦下来。
    if (series) {
      const order = field(post.frontmatter, 'seriesOrder');
      if (order === undefined) {
        pushIssue(issues, post.file, `属于系列「${series}」但没有 seriesOrder`);
      } else if (!/^\d+$/.test(order)) {
        pushIssue(issues, post.file, `seriesOrder 必须是整数，实际为「${order}」`);
      }
      const entry = seriesMembers.get(series) ?? [];
      entry.push({ file: post.file, order: order === undefined ? null : Number(order) });
      seriesMembers.set(series, entry);
    }

    const draft = field(post.frontmatter, 'draft')?.toLowerCase() === 'true';
    if (!draft) {
      const ogPath = resolve(PUBLIC_DIR, 'og', `${post.id}.png`);
      if (!existsSync(ogPath)) {
        pushIssue(issues, post.file, `缺少 OG 图 public/og/${post.id}.png，请运行 npm run og`);
      }
    }

    imageCount += checkImages(post, issues);
  } catch (error) {
    pushIssue(issues, post.file, error instanceof Error ? error.message : String(error));
  }
}

// 系列整体的一致性：单拎出来查，因为它跨多篇文件。
for (const [name, members] of seriesMembers) {
  if (members.length < 2) {
    pushIssue(issues, members[0].file, `系列「${name}」只有 1 篇，至少 2 篇才有顺序可言`);
  }
  const seen = new Map<number, string>();
  for (const m of members) {
    if (m.order === null) continue;
    const prev = seen.get(m.order);
    if (prev) {
      pushIssue(issues, m.file, `系列「${name}」的 seriesOrder=${m.order} 与 ${prev} 重复`);
    } else {
      seen.set(m.order, m.file);
    }
  }
  // 序号必须从 1 连续到 N，中间断号会让「第 k 篇 / 共 N 篇」显示错位。
  const orders = [...seen.keys()].sort((a, b) => a - b);
  if (orders.length > 0 && (orders[0] !== 1 || orders[orders.length - 1] !== orders.length)) {
    pushIssue(
      issues,
      members[0].file,
      `系列「${name}」的 seriesOrder 应从 1 连续排到 ${orders.length}，实际为 ${orders.join(',')}`,
    );
  }
}


// 专题（TOPICS）跨文件一致性校验：不依赖浏览器套件，纯数据对拍（替代已移除的 T-41）。
interface TopicCheckItem {
  slug: string;
  draft: boolean;
  date: string;
  tags: string[];
}

const topicCandidates = new Map<string, TopicCheckItem>();
for (const file of files) {
  const id = file.slice(0, -extname(file).length);
  const fm = parsePost(resolve(POSTS_DIR, file)).frontmatter;
  const rawDate = field(fm, 'date') ?? '';
  topicCandidates.set(id, {
    slug: id,
    draft: (field(fm, 'draft') ?? '').toLowerCase() === 'true',
    date: rawDate,
    tags: tagsOf(fm),
  });
}

const seenTopicSlugs = new Set<string>();
const now = new Date();
for (const topic of TOPICS) {
  const label = `topics.ts（专题「${topic.name}」/${topic.slug}）`;
  if (seenTopicSlugs.has(topic.slug)) {
    pushIssue(issues, label, `专题 slug「${topic.slug}」与其他专题重复`);
  }
  seenTopicSlugs.add(topic.slug);

  const seenIds = new Set<string>();
  const memberTags = new Set<string>();
  let publishedCount = 0;

  for (const id of topic.posts) {
    if (seenIds.has(id)) {
      pushIssue(issues, label, `专题内重复引用文章 id「${id}」`);
      continue;
    }
    seenIds.add(id);

    const item = topicCandidates.get(id);
    if (!item) {
      pushIssue(issues, label, `引用了不存在的文章 id「${id}」（检查文件名是否与 posts 列表一致）`);
      continue;
    }
    if (item.draft) {
      pushIssue(issues, label, `引用了草稿文章「${id}」（draft: true 不会出现在线上专题页）`);
    }
    const pubDate = new Date(item.date);
    if (item.draft || (Number.isNaN(pubDate.getTime()) ? false : !isReleased(pubDate, now))) {
      continue;
    }
    publishedCount += 1;
    for (const tag of item.tags) memberTags.add(tag);
  }

  if (publishedCount === 0) {
    pushIssue(issues, label, `专题没有任何可发布的文章，线上会被静默隐藏`);
  }
  if (memberTags.size < 3 && publishedCount < 6) {
    pushIssue(issues, label, `专题太薄：线上可展示 ${publishedCount} 篇、跨 ${memberTags.size} 个标签，需满足「跨 3 个标签或满 6 篇」`);
  }
}

if (issues.length > 0) {
  console.error(issues.map((issue) => `${issue.file}: ${issue.message}`).join('\n'));
  console.error(`\nFAIL  ${issues.length} 个内容问题（${files.length} 篇文章）`);
  process.exitCode = 1;
} else {
  console.log(`PASS  内容校验（${files.length} 篇文章 / ${imageCount} 张正文图）`);
}
