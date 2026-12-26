/**
 * 给正文里的 <table> 包一层 .prose-table-wrap 滚动容器。
 *
 * 为什么需要：
 *   1. 裸 <table> 如果直接写 display: block + overflow-x: auto 来做横向滚动，会让
 *      内部 thead/tbody 失去 table 布局上下文；用外层 div 包住后，table 本身保持正常
 *      display: table，圆角、边框与列宽都不受影响。
 *   2. 文章页 ≥1280px 是三列 Grid（左留白 | 正文 --measure | 右目录 --toc-col）。
 *      CSS Grid item 默认 min-width: auto，遇到含长英文文件名/代码的宽表格时会被内容撑宽，
 *      直接侵入右侧目录列。外面包一层 overflow-x: auto 的 wrapper，配合 .prose 的
 *      min-width: 0，超出部分只在表格内部横向滚动，不会推动正文列去撞目录。
 */
export default function markdownTables() {
  return {
    name: 'markdown-table-wrap',
    element: {
      filter: ['table'],
      visit(node, ctx) {
        const parent = ctx.parent(node);
        const parentClass = parent?.properties?.className;
        const alreadyWrapped =
          Array.isArray(parentClass) ? parentClass.includes('prose-table-wrap') : parentClass === 'prose-table-wrap';
        if (alreadyWrapped) return;

        ctx.wrapNode(node, {
          type: 'element',
          tagName: 'div',
          properties: { className: ['prose-table-wrap'] },
          children: [],
        });
      },
    },
  };
}
