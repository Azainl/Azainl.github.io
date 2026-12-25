/**
 * 搜索索引正文的清洗与截断（纯函数，供 `src/pages/search.json.ts` 与单测共用）。
 *
 * 面向客户端 `includes` 全串匹配：保留用户可能输入的关键词文本，去掉只服务排版的符号。
 * 行内代码保留文字；围栏代码块提取标识符与命令名，去掉括号与缩进噪声。
 */

/** 正文索引长度上限（字符数），覆盖当前正文中位与绝大多数全文。 */
export const CONTENT_LIMIT = 1200;

export function stripMarkdown(md: string): string {
  return md
    // 围栏代码块：提取英文/数字标识符与命令片段（如 Set-Alias、formatDate、git-status）
    .replace(/```[\s\S]*?```/g, (block) => {
      const inner = block.replace(/^```[^\n]*\n/, '').replace(/\n?```\s*$/, '');
      const tokens = inner.match(/[A-Za-z_][A-Za-z0-9_.-]{1,}/g) ?? [];
      return ' ' + [...new Set(tokens)].join(' ') + ' ';
    })
    // 行内代码保留文字，只去掉反引号
    .replace(/`([^`]*)`/g, '$1')
    // 图片保留 alt 文字
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    // 链接保留链接文字
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/\|/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
