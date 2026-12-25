/**
 * 给 Markdown 里的图片补一个**正确的 sizes**。
 *
 * 为什么需要：Astro 的 `image.layout: 'constrained'` 生成的 sizes 是
 * `(min-width: {原图宽}px) {原图宽}px, 100vw` —— 用的是**图片自身的像素宽度**。
 * 但本站正文图受外层 `.prose` 的 `max-width: var(--measure)`（34rem = 544px）约束，
 * 桌面端实际最多只显示 **544px**。按原图宽度或旧值 36rem 选档都会多下字节。
 *
 * 实测（caliper-1 构建后 WebP：640w→28.5KB / 750w→39.7KB / 828w→49.2KB / 1080w→79.5KB / 1152w→90.7KB）：
 *   按 544px 选档时 DPR 1.5 需求宽 816px（选 828w = 49.2KB）；误报 576px 时需求宽 864px，跳到 1080w = 79.5KB，多下约 30.3KB。
 *
 * 窄屏为什么要减 2.5rem：
 *   `.post` 两侧各有 `--gutter: 1.25rem`（20px）内边距；视口 < 36.5rem（`.post` 最大宽度）时，
 *   正文图实际宽度 = `100vw - 2.5rem`；视口 ≥ 36.5rem 后正文列封顶在 34rem。
 *
 * 为什么是 satteri hastPlugin 而不是 markdown.rehypePlugins：
 * Astro 7 的默认 Markdown 处理器是 Sätteri，`markdown.rehypePlugins` 会退回 unified 通路。
 * 这里用 Sätteri 原生 hastPlugin 排在 `image-marker` 之前写入 sizes，覆盖 Astro 按原图宽算的默认值。
 *
 * ⚠️ 34rem 对应 `src/styles/base.css` 的 `--measure`（由 `.prose` 的 `max-width` 消费），
 * 2.5rem 对应 `--gutter`（1.25rem）的两侧之和。改这两处 CSS 变量时必须同步这里。
 */
export const MAX_DISPLAY_PX = 34 * 16; // 544px，对应 --measure: 34rem

export const PROSE_SIZES = `(min-width: ${MAX_DISPLAY_PX}px) ${MAX_DISPLAY_PX}px, calc(100vw - 2.5rem)`;

export default function markdownImageSizes() {
  // 每篇正文只把**第一张**图设为即时加载（LCP 候选），其余保持懒加载。
  // Sätteri 的 `before` 钩子每次编译运行一次，正好是文档边界，故在那里清零。
  let seenImages = 0;

  return {
    name: 'markdown-image-sizes',
    before() {
      seenImages = 0;
    },
    element: {
      filter: ['img'],
      visit(node, ctx) {
        const props = node.properties ?? {};
        const isFirst = seenImages === 0;
        seenImages += 1;

        // 只补、不覆盖：作者显式写了 sizes 就尊重作者
        if (!props.sizes) {
          ctx.setProperty(node, 'sizes', PROSE_SIZES);
        }

        // 首图：立即加载并抬高抓取优先级，让它能成为 LCP 元素。
        // 必须用 Astro 自己的 `priority` 开关，不能直接写 loading/fetchpriority。
        if (isFirst) {
          ctx.setProperty(node, 'priority', true);
        }
      },
    },
  };
}
