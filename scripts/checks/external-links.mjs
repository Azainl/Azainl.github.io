const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_CONCURRENCY = 4;

/** 从 HTML 中收集站外 href，并去重 */
export function collectExternalLinks(documents, siteUrl) {
  const siteOrigins = new Set(
    (Array.isArray(siteUrl) ? siteUrl : [siteUrl]).map(
      (value) => new URL(value).origin,
    ),
  );
  const links = new Set();

  for (const html of documents) {
    for (const match of html.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"/g)) {
      const href = match[1].replaceAll('&amp;', '&');
      if (!siteOrigins.has(new URL(href).origin)) links.add(href);
    }
  }

  return [...links].sort();
}

async function requestOnce(fetchImpl, url, method, timeoutMs) {
  const response = await fetchImpl(url, {
    method,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'user-agent': 'azainl-blog-link-check/1.0',
    },
  });
  return response.status;
}

/**
 * 外链探测：先 HEAD，非 2xx 时再用 GET 复核；网络失败重试一次。
 * 很多静态站/CDN 不接受 HEAD，因此 GET 回退不是可选优化，而是正确性要求。
 */
export async function probeExternalLink(
  url,
  { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1 } = {},
) {
  let lastStatus = 0;
  let lastError = '';

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      lastStatus = await requestOnce(fetchImpl, url, 'HEAD', timeoutMs);
      if (lastStatus >= 200 && lastStatus < 400) {
        return { ok: true, url, status: lastStatus, method: 'HEAD' };
      }

      lastStatus = await requestOnce(fetchImpl, url, 'GET', timeoutMs);
      if (lastStatus >= 200 && lastStatus < 400) {
        return { ok: true, url, status: lastStatus, method: 'GET' };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    ok: false,
    url,
    status: lastStatus,
    error: lastError,
  };
}

async function mapWithConcurrency(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;

  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

/** 从 sitemap 对应页面收集并探测全部站外链接 */
export async function checkExternalLinks({
  baseUrl,
  check,
  skip = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  concurrency = DEFAULT_CONCURRENCY,
  fetchImpl = fetch,
}) {
  if (skip) {
    check('站外链接可达', true, '已通过 CHECK_SKIP_EXTERNAL=1 跳过');
    return;
  }

  const sitemap = await (await fetchImpl(`${baseUrl}/sitemap-0.xml`)).text();
  const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((match) => new URL(match[1]).pathname)
    .filter(Boolean);
  const siteOrigins = new Set([new URL(baseUrl).origin]);
  for (const match of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    siteOrigins.add(new URL(match[1]).origin);
  }
  const documents = [];

  for (const path of paths) {
    const response = await fetchImpl(`${baseUrl}${path}`);
    if (response.ok) documents.push(await response.text());
  }

  const links = collectExternalLinks(documents, [...siteOrigins]);
  const results = await mapWithConcurrency(links, concurrency, (url) =>
    probeExternalLink(url, { fetchImpl, timeoutMs }),
  );
  const failed = results.filter((result) => !result.ok);
  const detail = failed.length
    ? failed
        .slice(0, 3)
        .map(
          (result) =>
            `${result.url} (${result.status || result.error || 'unknown'})`,
        )
        .join(' | ')
    : `${links.length} 个站外链接`;

  check('站外链接可达', failed.length === 0, detail);
}
