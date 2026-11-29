import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkExternalLinks } from './external-links.mjs';

/** 站内与站外链接 */
export async function runLinkChecks({
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
}) {
  // 全站内部链接检查
  const linksRes = await fetch(
    `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(`${BASE}/`)}`,
    { method: 'PUT' },
  );
  const linksTab = await linksRes.json();
  const linksCdp = connect(linksTab.webSocketDebuggerUrl);
  await linksCdp.ready;
  await linksCdp.send('Page.enable');
  await linksCdp.send('Page.navigate', { url: `${BASE}/` });
  await sleep(1000);
  const homeHrefs = await evaluate(
    linksCdp,
    `(() => {
  const links = [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'));
  const out = [];
  for (const h of links) {
    if (h.startsWith('/')) out.push(h);
  }
  return [...new Set(out)];
})()`,
  );
  linksCdp.ws.close();
  await fetch(`http://127.0.0.1:${PORT}/json/close/${linksTab.id}`);

  // 标题曾写「全站」，实际只扫首页。实测首页仅 33 条站内链接，全站去重后 54 条 ——
  // 也就是 21 条从未被任何断言探测过（缺一篇、写错一个 slug 都不会被发现）。
  // 这里改为：从 sitemap 取全部页面 URL，逐页抓 href 合并去重，再逐一探测。
  const sitemapXml = await (await fetch(`${BASE}/sitemap-0.xml`)).text();
  const pagePaths = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => m[1].replace(/^https?:\/\/[^/]+/, ''))
    .filter((p) => p);
  const hrefSet = new Set();
  for (const p of pagePaths) {
    const res = await fetch(`${BASE}${p}`);
    if (!res.ok) continue;
    const html = await res.text();
    for (const m of html.matchAll(/href="(\/[^"]*)"/g)) hrefSet.add(m[1]);
  }
  const hrefs = [...hrefSet];
  // 下限是闸门：真全站扫描必须落在 45 条以上；退回首页单页扫描会立刻跌破
  check(
    '全站链接扫描覆盖 sitemap 全部页面',
    pagePaths.length >= 40 && hrefs.length >= 45,
    `${pagePaths.length} 页 / ${hrefs.length} 个站内链接（首页单页仅 ${homeHrefs.length} 个）`,
  );

  let bad = 0;
  for (const href of hrefs) {
    const res = await fetch(`${BASE}${href}`);
    if (!res.ok) {
      bad++;
      check(`链接 ${href}`, false, `HTTP ${res.status}`);
    }
  }
  check('全站内部链接可达', bad === 0, `${hrefs.length} 个链接`);

  await checkExternalLinks({
    baseUrl: BASE,
    check,
    skip: process.env.CHECK_SKIP_EXTERNAL === '1',
  });
}
