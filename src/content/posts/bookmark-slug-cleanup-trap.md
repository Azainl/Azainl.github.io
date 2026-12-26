---
title: "书签夹把“失效书签”删了，哪怕那篇文章只是改了文件名"
description: "按文档给改名文章配了重定向页，读者访问旧链接不会 404；但书签夹按新 slug 查表，查不到就会把旧书签从 localStorage 永久删掉。"
date: 2026-12-17
tags: ["Astro", "前端", "思考"]
draft: false
---

结论：在这个博客里，如果一篇文章改了一个文件名（slug），站方只要按文档在 `astro.config.mjs` 里配一条重定向，读者点旧链接照样能打开文章；**但之前收藏了这篇文章的书签，下次打开书签夹页面时会被自动判定为“已失效”并从 `localStorage` 里永久删掉**。我按 `src/scripts/bookmarks.ts` 里的原逻辑做了数据模拟：5 个书签里有 1 个指向改名前的旧 slug、1 个指向已删除文章，只进一次书签页，5 个书签就被清理到只剩 3 个，连同指向旧 slug 的那 2 条“还能恢复”的记录一起消失了。

![带数字编号标签的桌面物品与笔记本电脑](../../assets/images/tag-label-119.jpg)

*题图来自 Unsplash，摄影 Nadir Balcikli*

## 一、代码里这条“自动清理”是怎么跑的

书签夹是纯前端的，用 `localStorage` 存一个数组，键名是 `shanyue-bookmarks`，每项只存 `{ slug, addedAt }` 两个字段，不存标题、不存正文。

到了书签页（`/bookmarks/`），脚本会读取构建时注入的一段 JSON 目录表：

```html
<script type="application/json" id="bookmarks-catalog" is:inline set:html={JSON.stringify(catalog)} />
```

这张目录表是页面从 `getPublishedPosts()` 生成的，键名就是**当前最新文章的 `id`（文件名去掉 `.md`）**。接着 `bookmarks.ts` 里的 `render()` 做了两件事：

```ts
const entries = getBookmarks().filter((e) => !!catalog[e.slug]);
// 顺带清理失效书签（文章已删除或改 slug 时）
if (entries.length !== getBookmarks().length) {
  save(entries);
}
```

关键在于这个注释——作者清楚地知道“改 slug 时书签会失效”，并且**主动选择把它删了**，连注释都写得明明白白。

## 二、实测对比：URL 还活着，书签先没了

这个仓库的 `docs/操作文档.md` 第 3.9 节专门教怎么改文章文件名：改完文件名后，在 `astro.config.mjs` 的 `redirects` 里加一条旧路径到新路径的映射。现在仓库里正好配了 5 条这样的旧文章重定向，例如：

- `/posts/RSS 订阅文件自定义配置/` → `/posts/rss-customization/`
- `/posts/VSCode 高效编码习惯与插件清单/` → `/posts/vscode-workflow/`

这两套机制放在一起用，结果就互相打架了。我把两种情况放进同一个模拟里跑了一遍：

| 用户遇到的情况 | 浏览器访问旧 URL 的结果 | 书签夹打开后的处理 | 书签还能找回来吗 |
| --- | --- | --- | --- |
| 文章改名，旧 slug 配置了重定向 | 重定向页跳转到新文章（200） | 旧 slug 在 `catalog` 中不存在，触发 `save(entries)` **永久写回删除** | **不能**，书签记录已从 localStorage 抹除 |
| 文章确实被删除，未配重定向 | 404 | 同样从 `catalog` 查不到并删掉 | 不能（这条符合设计预期） |

实测的数值对比很直观：进入书签页前模拟存储 5 条书签，渲染一次后 `save(entries)` 把存储覆盖成了 3 条。

也就是说，重定向机制保护了“从搜索引擎或外链点进来的人”，但把“站内已经收藏了它的人”放在了需要被清理掉的位置上。而造成这个结果的代码，注释里特意写明了“改 slug 时”，说明不是疏漏，是把“改 slug”和“删文章”合并当成了同一种不可逆失效。

## 三、导出清单也救不了它：导出 JSON 连 slug 都没存，而且没有导入入口

书签页其实有一个“导出清单”按钮，看着像给数据备份兜底的。我把导出逻辑拆开看了一下，它导出的 JSON 结构是这样的：

```json
{
  "title": "文章标题",
  "url": "https://azainl.github.io/posts/xxx/",
  "addedAt": "2026-12-17T03:00:00.000Z"
}
```

问题有两个：

1. **导出的字段是给人看的清单，不是给程序读回的快照**。里面存的是绝对 URL（还带着当前域名和 slug），没有单独的 `slug` 字段。将来站方哪怕把域名从 `azainl.github.io` 换掉，或者给旧 URL 加了路径前缀，想拿这份文件恢复书签也得先写一段 URL 解析代码。
2. **全站根本没有“导入”功能**。我在 `src/pages/bookmarks.astro` 和 `src/scripts/bookmarks.ts` 里搜了 `FileReader`、`type="file"`、“导入”，结果全部为 0——页面上只有“导出清单”和“清空书签夹”两个按钮。

换句话说，导出的文件目前只能当一份只读的书签备忘录，用户没法把它导回网站来还原书签夹。

## 四、最小修法：三层都能独立补上

修这个问题不需要后端，也不用放弃纯 localStorage 方案，按优先级给三条：

1. **先停掉“自动覆盖写回”，改成“只隐藏不删除”或保留墓碑标记**。最省事的做法是去掉 `render()` 里那句 `if (entries.length !== getBookmarks().length) save(entries)`：页面上只渲染在 `catalog` 里找得到的书签，但别动 localStorage 里其余的记录。这样文章改名、草稿改回 `draft: true` 暂时下线、甚至文章下架重发，旧 slug 的记录都还留着，不会在一次页面浏览中被悄悄销毁。
2. **真正想保住改名前的收藏，给旧 slug 建一张别名映射表**。仓库里的重定向表已经知道“旧路径 → 新路径”了，构建书签页的 `catalog` 时，顺手把每个旧文章路径映射到它对应的**新 slug** 上（或者在前端查不到时尝试用旧 slug 查一次别名表再跳转）。这能让改名前的书签直接指向新文章，连页面上的“失效感”都不会出现。
3. **给导出格式补一个 `slug` 字段，并加一个最小导入按钮**。导入时校验数组结构（复用 `getBookmarks()` 里已有的 `typeof x.slug === 'string' && typeof x.addedAt === 'number'` 判断），按 `slug` 去重合并，不做复杂冲突处理。

## 五、边界说明

- 本文的模拟严格按 `bookmarks.ts` 里 `getBookmarks()`、`save()` 与 `render()` 中的过滤和写回代码逐行执行，在 Node 中跑通了 5 条变 3 条的写回过程；我没有启动浏览器去真实点击按钮。
- 当前 `astro.config.mjs` 里那 5 条旧中文路径重定向都指向**仍在 `catalog` 里的新英文 slug**，所以现实中只有在用户收藏之后再次改名 slug，才会触发本文说的情况。
