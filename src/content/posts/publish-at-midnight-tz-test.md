---
title: "定时发布的零点陷阱：date 字段背后的时区换算"
description: "frontmatter 写 12-25，z.coerce.date() 解析出的是 UTC 零点。我在三种时区下实测了放行函数，找到那 8 小时的隐形延迟。"
date: 2026-12-25
tags: ["Astro", "终端", "思考"]
draft: false
---

结论：在 frontmatter 里写 `date: 2026-12-25`，Astro 的 `z.coerce.date()` 会把它解析成 `2026-12-25T00:00:00.000Z`（世界时零点）。在北京时间（UTC+8）看来，这一时刻已经是当天早上 8:00。如果发布逻辑直接拿这个 `Date` 和当前时间比大小，写着“25 号发布”的文章在 25 号凌晨 0 点到早上 8 点之间根本不会上线。这个博客用了一个独立的纯函数模块专门处理这件事，我把它放在上海、UTC、纽约三种时区下各跑了一遍，结果如下。

![黑胶唱机上运转的唱片与唱针](../../assets/images/turntable-needle-39.jpg)

*题图来自 Unsplash，摄影 Luke Chesser*

这篇不讨论怎么设置 cron，只讨论一个更基础的问题：**“2026-12-25”这串字符，到底代表时间线上的哪一秒？** 答案取决于你是按 UTC 零点还是按北京时间零点理解它。

## 一、三种时区下的实测结果

我直接 import 项目里的 `src/utils/release.ts`（Node 24 原生支持直接运行 `.ts`），在同一台机器上分别设 `TZ=Asia/Shanghai`、`TZ=UTC`、`TZ=America/New_York` 跑同一个脚本，测试文章日期为 `new Date("2026-12-25")`：

```ts
const postDate = new Date("2026-12-25"); // 2026-12-25T00:00:00.000Z
```

在三个不同的 `TZ` 下，`releaseAt(postDate)` 算出的北京时间零点都是 `2026-12-24T16:00:00.000Z`。接下来看关键的两个时刻：

- 时刻 A：`2026-12-24T16:00:00Z`，也就是**北京时间 12 月 25 日 00:00:00**。`isReleased` 返回 `true`；但如果直接写 `postDate <= now`（拿 UTC 零点的 `postDate` 比），返回的是 **`false`**。
- 时刻 B：`2026-12-25T00:10:00+08:00`，也就是定时任务计划运行的**北京时间 00:10**。`isReleased` 返回 `true`；直接比 UTC 零点的写法依然返回 **`false`**。

换句话说，如果代码里用的是 `postDate <= now` 或者 `post.data.date.getTime() <= Date.now()`，那么每天 00:10 的定时构建在跑的时候，当篇文章的 `postDate` 落在 UTC 当天 0 点，距离现在还有 7 小时 50 分钟——构建器会把它当成“未来文章”过滤掉，要等早上 8 点之后的下一次触发才放行。

## 二、手拼日期字符串是个更大的坑

有人看到这里会想：既然 `YYYY-MM-DD` 被当成 UTC，那写成 `new Date("2026-12-25 00:00:00")`（中间加空格、不写 T）是不是就按本地时间了？

实测确实会按本地时间解析，但“本地时间”是构建机器或运行浏览器的本地时间，不是固定的北京时间。我把同样一段代码在三个 `TZ` 下跑出来的结果列出来：

| 运行环境 TZ | `new Date("2026-12-25")` 的本地显示 | `new Date("2026-12-25 00:00:00").toISOString()` |
| --- | --- | --- |
| Asia/Shanghai | 12 月 25 日 08:00（GMT+0800） | `2026-12-24T16:00:00.000Z` |
| UTC（GitHub Actions 默认） | 12 月 25 日 00:00（GMT+0000） | `2026-12-25T00:00:00.000Z` |
| America/New_York | 12 月 24 日 19:00（GMT-0500） | `2026-12-25T05:00:00.000Z` |

注意 `America/New_York` 那一列：你在本地电脑上拿 `new Date("2026-12-25").getDate()` 去显示日历，看到的会是 **24 号**。这也是为什么 `release.ts` 里不直接用 `.getFullYear()`、`.getMonth()`、`.getDate()` 取日期，而是用 `Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", ... }).formatToParts()` 明确锁定到上海的日历日。

## 三、format() 的输出也不能拿来拼字符串

顺着 `Intl.DateTimeFormat` 我又测了一个顺手写法：`new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", ... }).format(now)`。因为 en-CA（加拿大英语）习惯用 `YYYY-MM-DD` 格式，网上很多教程直接拿它拼日期字符串。

在当前的 Node v24.18.0 上实测：

- `en-CA` 的 `format()` 输出：`2026-12-25`；
- `zh-CN` 的 `format()` 输出：`2026/12/25`；
- `en-US` 的 `format()` 输出：`12/25/2026`。

今天 `en-CA` 看起来没问题，但 locale 默认格式属于 ICU 数据的一部分，不同 Node 或 ICU 版本可能调整分隔符和顺序。用 `formatToParts()` 拿到 `year`、`month`、`day` 三个字段再按 `${y}-${m}-${d}` 拼，才是把格式主动权留在自己代码里。

## 四、纯函数为什么值得单独拆出来测

`release.ts` 只有三个导出函数：`dateKeyInTz`（某个时刻在上海是几月几号）、`releaseAt`（某个日历日对应北京零点的时间戳）、`isReleased`（是否已到放行时刻）。`test:unit` 里给它配了 6 个用例，覆盖了 15:59:59Z 到 16:00:00Z 的跨日切换、跨年（12 月 31 日）和闰日（2028 年 2 月 29 日）。

这套写法对静态博客最友好的一点是确定性：不管文章是在开发者 Windows 电脑上构建，还是在 GitHub Actions 的 Ubuntu（默认 UTC）上构建，同一个 `date: 2026-12-25` 算出来的放行时刻永远一模一样。

## 五、结论与边界

如果你的静态站也有按日期过滤文章的逻辑，检查顺序建议按这个来：

1. 先确认 frontmatter 的 `date` 进 schema 后被转成了什么 ISO 字符串（打印一次 `post.data.date.toISOString()` 比看文档快）；
2. 再确认放行比较的目标时刻是 UTC 零点还是读者所在时区的零点；
3. 最后确保 CI、本地开发机和 sitemap 生成逻辑用的是同一个判断函数——`astro.config.mjs` 里给 sitemap 算 `lastmod` 时也是直接 import `isReleased` 并传同一个 `BUILD_TIME`，这一点这个博客做得是对的。

本文所有结论来自 Node v24.18.0 下对项目 `release.ts` 的真实运行；没有改动仓库里的任何发布逻辑。
