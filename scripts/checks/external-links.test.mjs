import assert from 'node:assert/strict';
import test from 'node:test';
import { collectExternalLinks, probeExternalLink } from './external-links.mjs';

test('外链收集会排除本站并去重', () => {
  const links = collectExternalLinks(
    [
      '<a href="https://example.com/a">A</a><a href="https://example.com/a">A</a>',
      '<a href="https://example.com/b">B</a><a href="http://localhost:4321/posts/">本站</a>',
    ],
    'http://localhost:4321',
  );

  assert.deepEqual(links, ['https://example.com/a', 'https://example.com/b']);
});

test('HEAD 被拒绝时回退 GET', async () => {
  const methods = [];
  const fetchImpl = async (_url, options) => {
    methods.push(options.method);
    return { status: options.method === 'GET' ? 200 : 405 };
  };

  const result = await probeExternalLink('https://example.com/', {
    fetchImpl,
    retries: 0,
  });

  assert.equal(result.ok, true);
  assert.equal(result.method, 'GET');
  assert.deepEqual(methods, ['HEAD', 'GET']);
});

test('重试后仍是 4xx 时判为失败', async () => {
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return { status: 404 };
  };

  const result = await probeExternalLink('https://example.com/missing', {
    fetchImpl,
    retries: 1,
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.equal(requests, 4);
});
