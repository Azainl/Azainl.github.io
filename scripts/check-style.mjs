import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEXT_EXTENSIONS = new Set([
  '.astro',
  '.css',
  '.js',
  '.json',
  '.mjs',
  '.ts',
  '.yaml',
  '.yml',
]);
const SKIPPED_FILES = new Set(['package-lock.json']);

function gitFiles(args) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
}

function displayPath(path) {
  return path.replaceAll('\\', '/');
}

const files = [
  ...new Set([
    ...gitFiles(['ls-files', '-z']),
    ...gitFiles(['ls-files', '--others', '--exclude-standard', '-z']),
  ]),
]
  .filter((path) => TEXT_EXTENSIONS.has(extname(path)))
  .filter((path) => !SKIPPED_FILES.has(path))
  .sort();

const issues = [];

for (const path of files) {
  const text = readFileSync(resolve(ROOT, path), 'utf8');
  const normalized = displayPath(path);

  if (text.includes('\r')) {
    issues.push(`${normalized}: 必须使用 LF 换行`);
  }

  if (!text.endsWith('\n')) {
    issues.push(`${normalized}: 文件末尾必须保留一个换行`);
  }

  text.split(/\r?\n/).forEach((line, index) => {
    if (/[ \t]+$/.test(line)) {
      issues.push(`${normalized}:${index + 1} 行末有多余空白`);
    }
    if (/^\t+/.test(line)) {
      issues.push(`${normalized}:${index + 1} 使用 Tab 缩进，应改为两个空格`);
    }
  });
}

if (issues.length > 0) {
  console.error(issues.join('\n'));
  console.error(`\nFAIL  ${issues.length} style issue(s) in ${files.length} files`);
  process.exitCode = 1;
} else {
  console.log(`PASS  代码格式规范（${files.length} files）`);
}
