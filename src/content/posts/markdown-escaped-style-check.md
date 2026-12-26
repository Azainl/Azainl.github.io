---
title: "样式检查不查 Markdown：一次 CRLF 注入测试全过的背后"
description: "editorconfig 规定换行用 LF，但样式检查脚本压根没把 .md 加进扩展名白名单。注入 CRLF 和行尾空格实测，三道门禁全绿。"
date: 2026-12-26
tags: ["流程规范", "工具", "思考"]
draft: false
---

结论：这个仓库的 `.editorconfig` 要求所有文件使用 LF 换行（`end_of_line = lf`），但负责检查代码格式的 `npm run check:style` 根本不会检查 `.md` 文件——因为它的扩展名白名单里没有 `.md`。我做了一次故障注入：往一篇已发布的 Markdown 文章里塞入全文件 CRLF 换行和末尾行末空格，结果 `check:style` 和 `check:content` 双双返回退出码 0。而在仓库现有文件里，也确实有 16 个 `.md` 文件工作区里已经是 CRLF 状态。

![黑暗房间里一扇透进绿意的木格窗](../../assets/images/dark-room-window-208.jpg)

*题图来自 Unsplash，摄影 Martin Wessely*

## 一、故障注入实测：CRLF 和行尾空格都畅通无阻

我挑了 `src/content/posts/why-i-write.md`（测试后已按原始字节完整恢复）做了三步测试：

1. 把文件里的换行全部改成 CRLF（`
`）；
2. 在文件末尾额外加一行，上面只写三个空格；
3. 依次运行 `npm run check:style` 和 `npm run check:content`。

实测结果：

| 检查项 | 退出码 | 输出结论 | 为什么没抓到 |
| --- | --- | --- | --- |
| `npm run check:style` | **0（PASS）** | “代码格式规范（114 files）” | 扩展名集合里没有 `.md` |
| `npm run check:content` | **0（PASS）** | “内容校验（56 篇文章 / 36 张正文图）” | frontmatter 正则写了 `?
` 兼容 CRLF，正文不查行尾空格 |

也就是说，只要一个编辑器或复制粘贴操作把 Markdown 存成 CRLF，或者顺手在行尾留下一串空格，本地检查脚本不会给任何提示。

## 二、检查脚本为什么漏掉了 .md

看 `scripts/check-style.mjs` 第 9 行就明白了：

```js
const TEXT_EXTENSIONS = new Set([
  '.astro', '.css', '.js', '.json', '.mjs', '.ts', '.yaml', '.yml',
]);
```

它的检查逻辑本身是对的——逐行查 CRLF（`text.includes('\r')`）、末尾换行、行末空白和 Tab 缩进——但入口先用 `extname(path)` 过滤了一遍扩展名。`.md` 和 `.mdx` 都不在列表里。

再往上游看，仓库里还有一份 `.editorconfig`：

```ini
[*]
end_of_line = lf
trim_trailing_whitespace = true

[*.md]
trim_trailing_whitespace = false
```

这里甚至专门为 Markdown 写了一条例外规则：允许保留行尾空白（为了 Markdown 的行尾两空格硬换行语法）。这说明 Markdown 在配置层面是被当作重要文本对待的，但到了脚本门禁这一层，反而被整个跳过了。

## 三、仓库现状：16 个 Markdown 文件已经是“库内 LF、本地 CRLF”

我用 `git ls-files --eol` 统计了仓库 302 个已跟踪文件的索引换行符（`i/*`）与工作区换行符（`w/*`）：

| 索引 vs 工作区状态 | 文件数 | 含义 |
| --- | --- | --- |
| `i/lf  w/lf` | 186 | 仓库是 LF，本地也是 LF（正常） |
| `i/-text w/-text` | 91 | 图片、字体等二进制文件，不做换行转换（正常） |
| `i/lf  w/crlf` | **16** | **仓库里是 LF，但本地工作区文件里带 CRLF** |
| `i/none w/none` | 9 | 不含换行的单行文件（正常） |

那 16 个 `i/lf w/crlf` 文件**全部在 `docs/` 目录下**，全是中文名的历史计划书和交接记录。

更有意思的是 git 的行为。我做了两组实测：

- **只改 mtime（内容字节不变）**：把这其中一个文件的最后修改时间改成现在，再跑 `git status --short`，输出是空字符串——git 在 stat 发现文件没实质改动后，规范化对比认为它是干净的。
- **CRLF + 内容改动后 `git add`**：git 触发了警告 `warning: in the working copy of '...', CRLF will be replaced by LF the next time Git touches it`。因为 `.gitattributes` 写了 `* text=auto eol=lf`，暂存区里存的还是 LF。所以最终推上仓库的文件不会带 CRLF，但本地编辑器之间来回保存时，文件就会在 CRLF 和 LF 之间反复横跳。

换句话说：仓库的“防线”实际上只剩 `.gitattributes` 在提交入库时兜底，而本地门禁在 Markdown 上是完全敞开的。如果某次改动用 `git commit` 时没有真正触发行内容变化，或者用了某些绕过属性检查的工具，CRLF 就有可能直接混进版本库。

## 四、最小修法：把 .md 纳入检查，但照顾硬换行规则

修复不需要改什么架构，只改 `scripts/check-style.mjs` 一处：

1. 把 `'.md'` 加进 `TEXT_EXTENSIONS`（`.astro`、`.ts` 已经在里面了）；
2. 对 `.md` 文件的“行尾空白”检查放宽 **恰好两个空格**的合法硬换行，而不是完全不查：判断条件可以写成“行尾空格数大于 2，或以制表符结尾”。这样既允许 Markdown 的换行语法，又能拦住随手多打的一堆空格；
3. CRLF 和“文件末尾必须有换行”两条规则对 Markdown 照常全量执行——`.editorconfig` 对 Markdown 也只是关掉了 `trim_trailing_whitespace`，从来没允许 CRLF。

顺带值得把现有那 16 个本地为 CRLF 的 `docs/` 文件在本地统一转回 LF，消除编辑器保存时的来回转换。

## 五、边界说明

- 注入测试后，`why-i-write.md` 已按原始字节数组完整写回并验证字节数一致，当前工作区无残留改动；
- 本文没有顺手去改 `check-style.mjs` 的代码逻辑，只把实测结果和最小改法记录清楚；
- 如果博客后续新增文章全部由脚本统一写入（例如固定 LF），漏检问题不会立刻显现，但只要有人在 Windows 记事本或默认开 CRLF 的编辑器里手动改一篇文章，风险就会回来。
