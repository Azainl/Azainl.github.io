import type { Post } from './posts';
import { TOPICS, type TopicMeta } from '../data/topics';

/**
 * 专题（topic）的解析。
 *
 * 和 series 一样分两层：`src/data/topics.ts` 描述**意图**（我想让读者怎么读），
 * 这里把意图**兑现成文章对象**（保持 meta.posts 的人工编排顺序，不按日期重排）。
 *
 * 缺篇 / 草稿或未来文章 / 重复 / 太薄的健康度校验不在本模块：由 `scripts/check-content.ts`
 * 的专题对拍段直接读取 `TOPICS` 与文章 frontmatter 在构建前拦截（`npm run check:content`），
 * 避免页面渲染层的容错逻辑把坏 id 静默吞掉。
 */

export interface ResolvedTopic {
  meta: TopicMeta;
  /** 按 meta.posts 的顺序解析出来的文章；找不到的 id 不在其中 */
  posts: Post[];
  /** 专题覆盖到的标签（去重，保持首次出现顺序） */
  tags: string[];
}

export function resolveTopics(posts: Post[]): ResolvedTopic[] {
  const byId = new Map(posts.map((post) => [post.id, post]));

  return TOPICS.map((meta) => {
    const resolved: Post[] = [];
    for (const id of meta.posts) {
      const post = byId.get(id);
      if (post) resolved.push(post);
    }

    const tags: string[] = [];
    for (const post of resolved) {
      for (const tag of post.data.tags) {
        if (!tags.includes(tag)) tags.push(tag);
      }
    }

    return { meta, posts: resolved, tags };
  });
}
