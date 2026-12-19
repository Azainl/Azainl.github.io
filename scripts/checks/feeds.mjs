import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkExternalLinks } from './external-links.mjs';

/** RSS、JSON Feed、sitemap 与搜索索引 */
export async function runFeedChecks({
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
}) {
  const rssRes = await fetch(`${BASE}/rss.xml`);
  const rssText = await rssRes.text();
  check('RSS 返回 200', rssRes.ok);
  check(
    'RSS 包含文章',
    rssText.includes('<item>'),
    `${(rssText.match(/<item>/g) || []).length} 篇`,
  );

  const sitemapRes = await fetch(`${BASE}/sitemap-index.xml`);
  check('站点地图存在', sitemapRes.ok);

  // ---- T-25 feed 抽取后的行为金标准（2026-10-19）----
  // 背景：rss.xml.js 的 6 段逻辑被抽到 src/utils/feed.ts，重构前后产物必须逐字节相同
  // （sha256 93b71be7… 已一次性存档比对过）。但一次性比对无法守护将来，
  // 这 4 条断言把「当前主 feed 的关键结构」固定下来，防止后续 T-26 重构悄悄丢字段。
  // 断言口径全部是「主 feed 必须有」，不看具体值 —— 值会随文章增删变化。
  {
    check(
      'T-25 主 feed 输出全文正文',
      rssText.includes('<content:encoded>'),
      `content:encoded ${(rssText.match(/<content:encoded>/g) || []).length} 条`,
    );
    check(
      'T-25 主 feed 有 lastBuildDate',
      /<lastBuildDate>[^<]+<\/lastBuildDate>/.test(rssText),
      (rssText.match(/<lastBuildDate>([^<]+)<\/lastBuildDate>/) || [])[1] ??
        '缺失',
    );
    check('T-25 主 feed 声明语言', /<language>zh-cn<\/language>/.test(rssText));
    // T-32 改了这条的口径：从「条数 ≤ 30」变成「条数 == 全部已发布文章数」。
    // 旧断言守护的是「截断生效」，而截断本身就是 bug —— 它守护的是一个错误行为，
    // 所以主 feed 覆盖 30/32 时它反而是绿的。真正的守护对象是「不漏文章」。
    // 期望值从 sitemap 的文章条目反推（独立口径，不读源码常量）。
    const smForCount = await (await fetch(`${BASE}/sitemap-0.xml`)).text();
    const publishedN = (
      smForCount.match(/<loc>[^<]*\/posts\/[^<]+<\/loc>/g) || []
    ).length;
    const mainItems = (rssText.match(/<item>/g) || []).length;
    check(
      'T-32 主 feed 条目数等于全部已发布文章数',
      publishedN > 0 && mainItems === publishedN,
      `${mainItems} vs sitemap 文章页 ${publishedN}`,
    );
    check(
      'T-32 主 feed 只对最近若干篇输出全文',
      (rssText.match(/<content:encoded>/g) || []).length === 20 &&
        mainItems > 20,
      `content:encoded ${(rssText.match(/<content:encoded>/g) || []).length} 条 / item ${mainItems} 条`,
    );
  }

  // ---- T-26 分发能力：子 feed / JSON Feed / 订阅页（2026-10-19）----
  // 背景：P2-3 把「一个订阅源」变成「可分发的一族订阅源」。这里只做三件事：
  //   ① 产物必须真的落盘且数量对得上（12 个标签 + 1 个系列）；
  //   ② 每个子 feed 的条数必须等于该标签/系列已发布文章数 —— 用 dist 反查，
  //      不读源码口径，避免「源码改了但产物没变」这种假绿；
  //   ③ JSON Feed 与 RSS 的日期格式不同（RFC3339 vs RFC822），必须分别校验。
  // 注意：静态构建会丢弃端点里设的 Content-Type，.xml/.json 靠扩展名定类型，
  // 所以这里不断言 Content-Type，只断言内容结构。
  {
    const fs = await import('node:fs');
    const distRss = join(ROOT, 'dist', 'rss');
    const tagDir = join(distRss, 'tag');
    const seriesDir = join(distRss, 'series');
    const tagFiles = readdirSync(tagDir)
      .filter((f) => f.endsWith('.xml'))
      .sort();
    const seriesFiles = readdirSync(seriesDir)
      .filter((f) => f.endsWith('.xml'))
      .sort();
    // 期望数量从数据源推导，不写死 —— 加一个系列/标签不该让断言假红。
    // 与下文 2209 行解析 tags.ts 的做法一致（正则抠出 name/slug 对）。
    const countMeta = (file) =>
      [
        ...readFileSync(join(ROOT, 'src/data', file), 'utf8').matchAll(
          /\{\s*name:\s*'[^']+',\s*slug:\s*'[^']+'/g,
        ),
      ].length;
    const expectedTags = countMeta('tags.ts');
    const expectedSeries = countMeta('series.ts');
    check(
      `T-26 标签子 feed 落盘 ${expectedTags} 个`,
      tagFiles.length === expectedTags,
      `${tagFiles.length} 个`,
    );
    check(
      `T-26 系列子 feed 落盘 ${expectedSeries} 个`,
      seriesFiles.length === expectedSeries,
      seriesFiles.join(','),
    );

    // 用 dist 里的标签页目录名反查 slug → 该标签的文章页数，作为子 feed 条数的独立口径
    const tagPageCounts = new Map();
    for (const e of readdirSync(join(ROOT, 'dist', 'tags'), {
      withFileTypes: true,
    })) {
      if (!e.isDirectory()) continue;
      const idxFile = join(ROOT, 'dist', 'tags', e.name, 'index.html');
      if (!fs.existsSync(idxFile)) continue;
      const html = readFileSync(idxFile, 'utf8');
      // 中文标签的重定向桩不是真实标签页，跳过
      if (/http-equiv=["']refresh["']/i.test(html)) continue;
      tagPageCounts.set(
        e.name,
        (html.match(/<li class="post-row">/g) || []).length,
      );
    }

    const mismatched = [];
    for (const file of tagFiles) {
      const slug = file.replace(/\.xml$/, '');
      const xml = readFileSync(join(tagDir, file), 'utf8');
      const n = (xml.match(/<item>/g) || []).length;
      const expected = tagPageCounts.get(slug);
      if (expected !== undefined && n !== expected)
        mismatched.push(`${slug}: feed=${n} 页面=${expected}`);
    }
    check(
      'T-26 每个标签子 feed 的条数等于该标签的文章数',
      mismatched.length === 0,
      mismatched.slice(0, 3).join(' | ') || `${tagFiles.length} 个已核对`,
    );

    // 随笔：子 feed 必须是全部随笔条目。
    // 期望值从标签页反推（与上面每个标签子 feed 的对拍同一口径），
    // 不硬编码篇数 —— 否则每加一篇随笔这条就红，而它真正要守的是下面那条。
    // T-32 之前这里还断言过「子 feed 覆盖面 > 主 feed 截断面」—— 那时主 feed 只留 30 条，
    // 随笔排在后面的 2 篇进不去。现在主 feed 覆盖全部文章，那条比较失去意义，
    // 改成更直接、也更有价值的守护：**主 feed 里必须能找到全部随笔文章**。
    // 这条能抓住「T-32 又退回去截断条目」的回归，而旧断言抓不到。
    const essays = readFileSync(join(tagDir, 'essays.xml'), 'utf8');
    const essaysN = (essays.match(/<item>/g) || []).length;
    check(
      'T-26 随笔子 feed 含全部随笔',
      tagPageCounts.has('essays') && essaysN === tagPageCounts.get('essays'),
      `feed=${essaysN} 标签页=${tagPageCounts.get('essays')}`,
    );
    const mainN = (rssText.match(/<item>/g) || []).length;
    const essaysLinks = [
      ...essays.matchAll(/<link>([^<]*\/posts\/[^<]+)<\/link>/g),
    ].map((m) => m[1]);
    const lostInMain = essaysLinks.filter(
      (u) => !rssText.includes(`<link>${u}</link>`),
    );
    check(
      'T-32 主 feed 覆盖全部随笔文章（不再被条数上限砍掉）',
      essaysLinks.length === essaysN && lostInMain.length === 0,
      lostInMain.length
        ? lostInMain.join(',')
        : `随笔 ${essaysN} 篇全部在主 feed 中（主 feed ${mainN} 条）`,
    );

    // 每个子 feed 都必须是「可独立订阅」的合法 feed：全文、语言、自引用、带 xmlns
    const badFeed = [];
    for (const file of [...tagFiles, ...seriesFiles]) {
      const dir = tagFiles.includes(file) ? tagDir : seriesDir;
      const xml = readFileSync(join(dir, file), 'utf8');
      const issues = [];
      if (!xml.includes('<content:encoded>')) issues.push('无全文');
      if (!/<language>[^<]+<\/language>/.test(xml)) issues.push('无语言');
      if (!/<atom:link[^>]+rel="self"/.test(xml)) issues.push('无自引用');
      // 声明了 atom: 前缀就必须同时声明 xmlns:atom，否则是非法 XML
      if (xml.includes('atom:link') && !xml.includes('xmlns:atom='))
        issues.push('缺 xmlns:atom');
      if (issues.length) badFeed.push(`${file}: ${issues.join('/')}`);
    }
    check(
      'T-26 子 feed 结构完整（全文/语言/自引用/命名空间）',
      badFeed.length === 0,
      badFeed.slice(0, 3).join(' | ') ||
        `${tagFiles.length + seriesFiles.length} 个`,
    );

    // 子 feed 的地址不能落到中文重定向桩上 —— 桩是 meta refresh，订阅器拿到的是 HTML 不是 XML
    const stubFeed = [...tagFiles, ...seriesFiles].filter((f) =>
      /[\u4e00-\u9fa5]/.test(f),
    );
    check(
      'T-26 子 feed 文件名只用 slug，不含中文',
      stubFeed.length === 0,
      stubFeed.join(',') || '全部为 slug',
    );

    // ---- JSON Feed 1.1 ----
    const jsonFeedPath = join(ROOT, 'dist', 'feed.json');
    check('T-26 JSON Feed 已落盘', fs.existsSync(jsonFeedPath));
    let jsonFeed = null;
    try {
      jsonFeed = JSON.parse(readFileSync(jsonFeedPath, 'utf8'));
    } catch (e) {
      check('T-26 JSON Feed 可被 JSON.parse', false, String(e).slice(0, 120));
    }
    if (jsonFeed) {
      check(
        'T-26 JSON Feed 可被 JSON.parse',
        true,
        `${jsonFeed.items?.length ?? 0} 条`,
      );
      check(
        'T-26 JSON Feed 版本号为 1.1',
        jsonFeed.version === 'https://jsonfeed.org/version/1.1',
        jsonFeed.version,
      );
      check(
        'T-26 JSON Feed 条数与主 feed 一致',
        jsonFeed.items?.length === mainN,
        `${jsonFeed.items?.length} vs ${mainN}`,
      );
      check(
        'T-26 JSON Feed 声明语言且与站点一致',
        jsonFeed.language === 'zh-CN',
        jsonFeed.language,
      );
      // RFC3339 必须能被 Date 解析且含 T/Z；toUTCString() 产出的 'GMT' 格式不合规范
      const badDate = (jsonFeed.items ?? []).filter(
        (it) =>
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(
            it.date_published ?? '',
          ),
      );
      check(
        'T-26 JSON Feed 的 date_published 是 RFC3339',
        badDate.length === 0,
        badDate
          .slice(0, 2)
          .map((i) => i.date_published)
          .join(' | ') || `${jsonFeed.items?.length ?? 0} 条合规`,
      );
      // T-32 之后只有最近 FEED_FULLTEXT_LIMIT 篇带全文，其余只有 summary。
      // 断言改为「既有带全文的、也有只有摘要的」，且两者之和等于总条数。
      const itemsWithContent = (jsonFeed.items ?? []).filter(
        (it) =>
          typeof it.content_html === 'string' && it.content_html.length > 100,
      );
      const itemsWithSummaryOnly = (jsonFeed.items ?? []).filter(
        (it) =>
          !it.content_html &&
          typeof it.summary === 'string' &&
          it.summary.length > 0,
      );
      check(
        'T-26 JSON Feed 全文与摘要两档并存',
        itemsWithContent.length === 20 &&
          itemsWithContent.length + itemsWithSummaryOnly.length ===
            (jsonFeed.items ?? []).length,
        `全文 ${itemsWithContent.length} / 摘要 ${itemsWithSummaryOnly.length} / 共 ${jsonFeed.items?.length ?? 0}`,
      );
      // 正文里的站内相对链接必须被绝对化，否则在阅读器里全部断链
      const relLinks = (jsonFeed.items ?? []).flatMap(
        (it) => (it.content_html ?? '').match(/(?:src|href)="\/(?!\/)/g) ?? [],
      );
      check(
        'T-26 JSON Feed 正文链接已绝对化',
        relLinks.length === 0,
        relLinks.length + ' 条相对链接',
      );
      // 每条 item 的 id 与 url 必须同值（与 RSS guid 的口径一致）
      const idMismatch = (jsonFeed.items ?? []).filter(
        (it) => it.id !== it.url,
      );
      check(
        'T-26 JSON Feed 的 id 与 url 同值',
        idMismatch.length === 0,
        idMismatch.length + ' 条不一致',
      );
    }

    // ---- 订阅页 ----
    const subRes = await fetch(`${BASE}/subscribe/`);
    const subText = await subRes.text();
    check('T-26 订阅页返回 200', subRes.ok);
    check(
      'T-26 订阅页列出全部 12 个标签 feed',
      (subText.match(/\/rss\/tag\/[a-z-]+\.xml/g) || []).length >= 12,
      `${(subText.match(/\/rss\/tag\/[a-z-]+\.xml/g) || []).length} 个`,
    );
    check(
      'T-26 订阅页列出系列 feed',
      /\/rss\/series\/[a-z-]+\.xml/.test(subText),
    );
    check('T-26 订阅页列出 JSON Feed', /href="\/feed\.json"/.test(subText));
    // T-32：订阅页曾写死「全部文章，最近 30 篇带全文」与「不限最近 30 篇」，
    // 那两条文案在解除条目截断后就是错的（读者会以为只有 30 篇能订到）。
    // 现在必须说清「全部 N 篇 + 最近 20 篇带全文」，且 N 与主 feed 条数一致。
    check(
      'T-32 订阅页说明全部篇数与全文篇数',
      new RegExp(`全部 ${mainN} 篇，最近 20 篇带全文`).test(subText),
      (subText.match(/全部[^<]{0,20}篇[^<]{0,20}全文/) || [])[0] ??
        '未找到该文案',
    );
    check(
      'T-32 订阅页不再声称「不限最近 30 篇」',
      !/不限最近 30 篇/.test(subText),
    );
    // 页脚文字链指向订阅页，图标仍是一键订阅（两者分工不同，不能都改也不能都不改）
    const homeHtml = await (await fetch(`${BASE}/`)).text();
    check(
      'T-26 页脚文字链指向订阅页',
      homeHtml.includes('class="footer-rss-text" href="/subscribe/"'),
    );
    check(
      'T-26 页脚图标仍直指 /rss.xml',
      /class="icon-link footer-rss-icon" href="\/rss\.xml"/.test(homeHtml),
    );
    // 关于页的订阅段应指向订阅页，而不是只提 RSS
    const aboutHtml = await (await fetch(`${BASE}/about/`)).text();
    check(
      'T-26 关于页的订阅段指向订阅页',
      /href="\/subscribe\/"/.test(aboutHtml) && aboutHtml.includes('订阅'),
    );

    // 新增订阅页必须被 sitemap 收录（否则全站链接扫描覆盖不到它）；
    // 而 feed 端点不该进 sitemap —— 它不是页面。
    const smRes = await fetch(`${BASE}/sitemap-0.xml`);
    const smText = await smRes.text();
    check(
      'T-26 订阅页被 sitemap 收录',
      smText.includes('/subscribe/'),
      `sitemap ${(smText.match(/<loc>/g) || []).length} 条`,
    );
    check(
      'T-26 feed 端点不进 sitemap',
      !/rss\/tag\/|rss\/series\/|\/feed\.json/.test(smText),
    );
  }

  const searchJsonRes = await fetch(`${BASE}/search.json`);
  check('搜索索引返回 200', searchJsonRes.ok);
  if (searchJsonRes.ok) {
    const searchIndex = await searchJsonRes.json();
    check(
      '搜索索引包含文章',
      searchIndex.length >= 5,
      `${searchIndex.length} 篇`,
    );
    check(
      '搜索索引含正文文本',
      searchIndex.every((p) => p.content.length > 50),
      searchIndex.map((p) => p.content.length).join(','),
    );
  }

  // ---- T-21 搜索索引体积门禁（2026-10-19）----
  // 背景：这条门禁原本只是 src/pages/search.json.ts 里的 console.warn，从不出现在
  // check 输出里，等于没人看得见。截断从 2000 字降到 500 字后，把体积变成硬断言。
  // 口径统一用 gzip：规划原文「100 篇 < 100 KB」没写口径，raw 口径必须截到 240 字，
  // gzip 口径 500 字在 100 篇时约 69 KB 即达标（见 docs/后续功能开发计划.md §1.3）。
  {
    const searchBody = await (await fetch(`${BASE}/search.json`)).text();
    const searchBuf = Buffer.from(searchBody, 'utf8');
    const idx = JSON.parse(searchBody);

    // 体积上限按**当前篇数**推导，不写死绝对值：正文已截断到 500 字，
    // 单篇体积有上界（500 个汉字 = 1500 B + 标题/标签/日期等元数据），
    // 所以「每篇预算 × 篇数」是比常数更诚实的口径 —— 新增文章不会假红，
    // 而把 CONTENT_LIMIT 调回 2000 会让单篇预算立刻被击穿，回归照样抓得住。
    // 每篇预算取实测均值上浮：raw 1700 B/篇、gzip 730 B/篇（2026-10 实测 raw≈1636、gzip≈716）。
    const rawBudget = idx.length * 1700;
    const gzipBudget = idx.length * 730;
    check(
      'T-21 搜索索引 raw 体积达标',
      searchBuf.length <= rawBudget,
      `${searchBuf.length} B ≤ ${rawBudget} B（${idx.length} 篇 × 1700 B）`,
    );
    const gzLen = gzipSync(searchBuf).length;
    check(
      'T-21 搜索索引 gzip 体积达标',
      gzLen <= gzipBudget,
      `${gzLen} B ≤ ${gzipBudget} B（${idx.length} 篇 × 730 B）`,
    );

    // 条目数从 frontmatter 独立重算（非 draft + 北京日历日已到），不写死常量。
    const idxPostsDir = join(ROOT, 'src', 'content', 'posts');
    const idxToday = new Date(Date.now() + 8 * 3600_000)
      .toISOString()
      .slice(0, 10);
    const expectedIdx = readdirSync(idxPostsDir).filter((file) => {
      if (!file.endsWith('.md')) return false;
      const src = readFileSync(join(idxPostsDir, file), 'utf8');
      const date = (/^date:\s*["']?([^"'\n]+)/m.exec(src) || [])[1]?.trim();
      const draft = (/^draft:\s*["']?([^"'\n]+)/m.exec(src) || [])[1]?.trim();
      if (!date || draft?.toLowerCase() === 'true') return false;
      // 与 utils/release.ts 同口径：北京日历日已到才放行
      const bj = (v) =>
        new Date(new Date(v).getTime() + 8 * 3600_000)
          .toISOString()
          .slice(0, 10);
      return bj(date) <= bj(new Date());
    }).length;
    check(
      'T-21 搜索索引条目数等于已发布文章数',
      idx.length === expectedIdx,
      `${idx.length} 篇 / 应为 ${expectedIdx} 篇`,
    );

    // 截断真的生效了：至少一篇 content 长度恰好等于 500（说明 slice 命中上限）
    const atLimit = idx.filter((p) => p.content.length === 500).length;
    check(
      'T-21 正文截断生效',
      atLimit > 0,
      `${atLimit} 篇长度恰好 500（上限为 500）`,
    );

    // 反向守卫：没有任何一篇超过 500，否则说明 CONTENT_LIMIT 被改回去了
    const overLimit = idx.filter((p) => p.content.length > 500).length;
    check('T-21 无正文超上限', overLimit === 0, `${overLimit} 篇超过 500 字`);

    // 短文不该被误伤：hello-world 正文 446 字 < 500，必须原样保留
    const shortPost = idx.find((p) => p.slug === 'hello-world');
    check(
      'T-21 短文不被截断',
      !!shortPost &&
        shortPost.content.length > 400 &&
        shortPost.content.length < 500,
      shortPost
        ? `hello-world = ${shortPost.content.length} 字`
        : 'hello-world 缺失',
    );
  }
}
