import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTENT_LIMIT, stripMarkdown } from './search-index.ts';

test('行内代码保留文字而只去掉反引号', () => {
  const out = stripMarkdown('运行 `npm run build` 和 `Set-Alias`。');
  assert.equal(out.includes('npm run build'), true);
  assert.equal(out.includes('Set-Alias'), true);
  assert.equal(out.includes('`'), false);
});

test('围栏代码块里的标识符与命令保留，排版噪声被清理', () => {
  const md = '前文\n\n```powershell\nfunction gs { git status @args }\nSet-Alias ll Get-ChildItem\n```\n\n后文';
  const out = stripMarkdown(md);
  assert.equal(out.includes('function'), true);
  assert.equal(out.includes('Set-Alias'), true);
  assert.equal(out.includes('Get-ChildItem'), true);
  assert.equal(out.includes('{'), false);
  assert.equal(out.includes('```'), false);
  assert.equal(out.startsWith('前文 '), true);
});

test('图片保留 alt、链接保留文字，重复代码标识符去重', () => {
  const md = '![卡尺刻度](../../a.jpg) 与 [文档](https://example.com)。\n```js\nfoo(); foo();\n```';
  const out = stripMarkdown(md);
  assert.equal(out.includes('卡尺刻度'), true);
  assert.equal(out.includes('文档'), true);
  assert.equal(out.includes('https://example.com'), false);
  assert.equal((out.match(/\bfoo\b/g) ?? []).length, 1);
});

test('CONTENT_LIMIT 覆盖常用长文中位以上长度', () => {
  assert.equal(CONTENT_LIMIT >= 1000, true);
});
