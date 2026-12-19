import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkExternalLinks } from './external-links.mjs';

/** 结构化数据、内容派生视图与构建契约 */
export async function runContentChecks({
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
}) {
  // ---- 结构化数据 / 无障碍 / 图片优先级（T-09 固化本次审计成果）----
  // 这三项都是"不会让任何功能失败"的缺陷类型：JSON-LD 缺失、live region 缺失、
  // 首图懒加载，页面看起来与功能上都完全正常。所以只能靠断言守。

  // ① 标签页与分页页的 JSON-LD（T-02）：必须存在且能解析，且条数与页面渲染一致
  for (const path of ['/tags/astro/', '/page/2/']) {
    const res = await fetch(`${BASE}${path}`);
    const html = await res.text();
    const blocks = [
      ...html.matchAll(
        /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
      ),
    ].map((m) => m[1]);
    let parsed = null;
    try {
      parsed = blocks.map((b) => JSON.parse(b));
    } catch {
      parsed = null;
    }
    check(
      `${path}: 含可解析的 JSON-LD`,
      parsed !== null && parsed.length > 0,
      `${blocks.length} 块`,
    );

    if (parsed) {
      // 递归展开 @graph，找出 CollectionPage（T-02 的产物）
      const flat = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(walk);
        flat.push(n);
        Object.values(n).forEach(walk);
      };
      parsed.forEach(walk);
      const cp = flat.find((n) => n['@type'] === 'CollectionPage');
      check(`${path}: 含 CollectionPage`, !!cp);
      // 结构化数据必须与可见内容同源 —— 声明了页面上没有的文章就是欺骗爬虫
      // 只数列表项本身。两个坑：
      //  1) `class="post-row` 也会匹配 `post-row-title`，每篇被算两次（实测 12 vs 6）；
      //  2) 首页/分页页的类名是 `post-row reveal`，标签页是 `post-row` ——
      //     只认收尾引号会漏掉前者（实测 dom=0）。故用 [ "\s] 收尾。
      const domCount = (html.match(/<li class="post-row[ "]/g) || []).length;
      const ldCount = cp?.mainEntity?.numberOfItems ?? -1;
      check(
        `${path}: JSON-LD 条数与页面一致`,
        domCount > 0 && ldCount === domCount,
        `ld=${ldCount} dom=${domCount}`,
      );
      // position 必须从 1 连续递增，跳号会让富结果校验失败
      const positions = (cp?.mainEntity?.itemListElement ?? []).map(
        (x) => x.position,
      );
      check(
        `${path}: breadcrumb/item position 连续`,
        positions.length > 0 && positions.every((v, i) => v === i + 1),
        positions.join(','),
      );
      // 面包屑（T-03）
      const bc = flat.find((n) => n['@type'] === 'BreadcrumbList');
      check(
        `${path}: 含 BreadcrumbList 且首级为首页`,
        !!bc && bc.itemListElement?.[0]?.name === '首页',
        bc ? bc.itemListElement.map((x) => x.name).join(' > ') : '(none)',
      );
    }
  }

  // ② 文章页 og:type 与 BlogPosting.image（T-18）
  {
    const res = await fetch(`${BASE}/posts/blog-build-notes/`);
    const html = await res.text();
    check(
      '文章页 og:type=article',
      /<meta property="og:type" content="article"/.test(html),
    );
    check(
      '文章页含 article:published_time',
      /<meta property="article:published_time"/.test(html),
    );
    const m =
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(
        html,
      );
    let hasImage = false;
    if (m) {
      try {
        const flat = [];
        const walk = (n) => {
          if (!n || typeof n !== 'object') return;
          if (Array.isArray(n)) return n.forEach(walk);
          flat.push(n);
          Object.values(n).forEach(walk);
        };
        walk(JSON.parse(m[1]));
        hasImage = !!flat.find((n) => n['@type'] === 'BlogPosting')?.image;
      } catch {}
    }
    check('BlogPosting 含 image', hasImage);
    // 首页必须仍然是 website，不能被文章页的改动带偏
    const homeRes = await fetch(`${BASE}/`);
    const homeHtml = await homeRes.text();
    check(
      '首页 og:type 仍为 website',
      /<meta property="og:type" content="website"/.test(homeHtml),
    );
  }

  // ③ 搜索 aria-live 播报区（T-04）：页头与搜索页都要有
  for (const path of ['/about/', '/search/']) {
    const res = await fetch(`${BASE}${path}`);
    const html = await res.text();
    // 必须同时存在 aria-live 与 sr-only 容器：只有 sr-only 不播报，
    // 只有 aria-live 则可能被 display:none 挡在可访问性树外
    check(`${path}: 搜索播报区含 aria-live`, /aria-live="polite"/.test(html));
    check(
      `${path}: 播报区用 sr-only（不移出可访问性树）`,
      /class="sr-only"[^>]*aria-live|aria-live[^>]*class="sr-only"/.test(html),
    );
  }

  // ④ 正文首图即时加载（T-05）：修复前全部 lazy，会让首图无法成为 LCP 元素
  {
    const res = await fetch(`${BASE}/posts/small-site/`);
    const html = await res.text();
    const imgs = [...html.matchAll(/<img [^>]*>/g)].map((m) => m[0]);
    check('正文有图片可断言', imgs.length > 0, `${imgs.length} 张`);
    if (imgs.length > 0) {
      check('首图 loading=eager', /loading="eager"/.test(imgs[0]));
      check('首图 fetchpriority=high', /fetchpriority="high"/.test(imgs[0]));
      // 其余图必须仍是 lazy，否则等于把全篇图都提前拉
      check(
        '非首图仍为 lazy',
        imgs.slice(1).every((t) => /loading="lazy"/.test(t)),
        `${imgs.length - 1} 张后续图`,
      );
      // 防 CLS 回归：width/height/srcset 一个都不能少
      check(
        '首图保留 width/height/srcset（防 CLS 回归）',
        imgs.every(
          (t) =>
            /width="\d+"/.test(t) &&
            /height="\d+"/.test(t) &&
            /srcset="/.test(t),
        ),
      );
    }
  }

  // ---- 归档页 / 系列页 / 修订记录（P1 新增功能）----
  // 这三项的共同点：它们都是"新增的**派生视图**"，数据来自 frontmatter 与文章集合。
  // 派生视图最典型的退化是**悄悄少一篇或顺序错乱** —— 页面照样打得开、样式也正常，
  // 只有把集合逐一对拍才看得见。所以这里全部用对拍，不用"存在性"糊过去。

  // ① 归档页：文章集合必须与搜索索引（同一份已发布集合）逐一对拍
  {
    const archiveHtml = await (await fetch(BASE + '/archive/')).text();
    check('归档页存在', archiveHtml.length > 0);

    // 归档页自己吐出的 slug 清单，按顺序（年月倒序）排列
    const m =
      /<script type="application\/json" id="archive-slugs"[^>]*>([\s\S]*?)<\/script>/.exec(
        archiveHtml,
      );
    let archived = null;
    try {
      archived = m ? JSON.parse(m[1]) : null;
    } catch {
      archived = null;
    }
    check(
      '归档页输出了可解析的文章清单',
      Array.isArray(archived) && archived.length > 0,
      (archived ? archived.length : 0) + ' 条',
    );

    if (Array.isArray(archived)) {
      // 与 /search.json 对拍：两份都是"全部已发布文章"，少任何一篇都是缺陷
      const searchIndex = await (await fetch(BASE + '/search.json')).json();
      const a = [...archived].sort();
      const b = searchIndex.map((p) => p.slug).sort();
      const missing = b.filter((s) => !a.includes(s));
      const extra = a.filter((s) => !b.includes(s));
      check(
        '归档页文章集合与搜索索引一致',
        missing.length === 0 && extra.length === 0,
        '归档=' +
          a.length +
          ' 索引=' +
          b.length +
          ' 缺=' +
          (missing.slice(0, 3).join(',') || '无') +
          ' 多=' +
          (extra.slice(0, 3).join(',') || '无'),
      );

      // 列表行数必须与清单长度一致 —— 分组逻辑（年/月）写错会丢行但不改清单
      const rows = (archiveHtml.match(/<li class="post-row[ "]/g) || []).length;
      check(
        '归档页列表行数与清单一致',
        rows === archived.length,
        '行=' + rows + ' 清单=' + archived.length,
      );

      // 年份锚点：每个 section 的 id 都要有对应的跳转链接，否则点了不动
      const ids = [...archiveHtml.matchAll(/id="year-(\d{4})"/g)].map(
        (x) => x[1],
      );
      const links = [...archiveHtml.matchAll(/href="#year-(\d{4})"/g)].map(
        (x) => x[1],
      );
      check(
        '归档页每个年份锚点都有跳转链接',
        ids.length > 0 &&
          ids.length === links.length &&
          ids.every((y) => links.includes(y)),
        '锚点=' + ids.join(',') + ' 链接=' + links.join(','),
      );
      // 月份分组标题数必须 > 0，否则分组循环整个空转（列表会变一条长龙）。
      // 匹配类名**前缀**而不是精确全等：标题还会带 reveal 等修饰类
      // （与上面 post-row 用 [ "] 前缀匹配同一思路）。
      const months = (archiveHtml.match(/class="month-label[ "]/g) || []).length;
      check('归档页按月分组', months > 0, months + ' 个月');
    }
  }

  // ② 系列页：顺序、条数、结构化数据三者必须同源
  {
    const seriesHtml = await (await fetch(BASE + '/series/astro-blog/')).text();
    check('系列页存在', seriesHtml.length > 0);

    const rows = (seriesHtml.match(/<li class="post-row[ "]/g) || []).length;
    check('系列页列出文章', rows > 0, rows + ' 篇');

    // 列表左侧的 time 显示的是**阅读序号**（01/02/…），不是日期。
    // 这是系列页与其它列表页唯一的结构差异 —— 若哪天有人"顺手"改成日期，
    // 系列顺序这一核心语义就静默丢了，必须断言。
    const ordinals = [
      ...seriesHtml.matchAll(/<time[^>]*>(\d{2})<\/time>/g),
    ].map((x) => x[1]);
    check(
      '系列页用两位阅读序号而非日期',
      ordinals.length === rows &&
        ordinals.every((v, i) => v === String(i + 1).padStart(2, '0')),
      ordinals.join(','),
    );

    const blocks = [
      ...seriesHtml.matchAll(
        /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
      ),
    ].map((x) => x[1]);
    let parsed = null;
    try {
      parsed = blocks.map((x) => JSON.parse(x));
    } catch {
      parsed = null;
    }
    check(
      '系列页含可解析的 JSON-LD',
      parsed !== null && parsed.length > 0,
      blocks.length + ' 块',
    );
    if (parsed) {
      const flat = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(walk);
        flat.push(n);
        Object.values(n).forEach(walk);
      };
      parsed.forEach(walk);
      const cp = flat.find((n) => n['@type'] === 'CollectionPage');
      check('系列页含 CollectionPage', !!cp);
      // 与页面行数对拍 —— 声明了页面上没有的文章就是欺骗爬虫
      check(
        '系列页 JSON-LD 条数与页面一致',
        cp && cp.mainEntity && cp.mainEntity.numberOfItems === rows,
        'ld=' +
          ((cp && cp.mainEntity && cp.mainEntity.numberOfItems) ?? -1) +
          ' dom=' +
          rows,
      );
      const bc = flat.find((n) => n['@type'] === 'BreadcrumbList');
      const names = bc ? bc.itemListElement.map((x) => x.name) : [];
      check(
        '系列页面包屑为 首页 > 全部系列 > 系列名',
        !!bc && names[0] === '首页' && names[1] === '全部系列' && !!names[2],
        bc ? names.join(' > ') : '(none)',
      );
    }
  }

  // ②b 系列总览：列表数、链接目标与结构化数据必须同源
  {
    const html = await (await fetch(BASE + '/series/')).text();
    check('系列总览页存在', html.length > 0);

    const rows = (html.match(/<li class="post-row[ "]/g) || []).length;
    const links = [...html.matchAll(/href="\/series\/([^/"]+)\/"/g)].map(
      (match) => match[1],
    );
    check(
      '系列总览列出全部系列',
      rows === 3 && links.length === 3 && new Set(links).size === 3,
      `rows=${rows} links=${links.join(',')}`,
    );

    const m =
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(
        html,
      );
    let parsed = null;
    try {
      parsed = m ? JSON.parse(m[1]) : null;
    } catch {}
    const flat = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(walk);
      flat.push(node);
      Object.values(node).forEach(walk);
    };
    if (parsed) walk(parsed);
    const cp = flat.find((node) => node['@type'] === 'CollectionPage');
    const seriesEntities = flat.filter(
      (node) => node['@type'] === 'CreativeWorkSeries',
    );
    check(
      '系列总览声明 CollectionPage',
      !!cp && cp.mainEntity?.numberOfItems === rows,
      `ld=${cp?.mainEntity?.numberOfItems ?? -1} rows=${rows}`,
    );
    check(
      '系列总览每条可见项都有 CreativeWorkSeries',
      seriesEntities.length === rows,
      `ld=${seriesEntities.length} rows=${rows}`,
    );
  }

  // ③ 文章页的系列上下文：系列条 + 系列内前后篇 + BlogPosting.isPartOf
  //    边界是关键：系列第一篇不能有"系列上一篇"，最后一篇不能有"系列下一篇" ——
  //    若边界判断写反（用全站 newer/older 代替系列前后篇），链接会指向系列外的文章，
  //    读者点"系列下一篇"跳到无关内容，而页面看起来完全正常。
  {
    const first = await (await fetch(BASE + '/posts/blog-build-notes/')).text(); // 系列第 1 篇
    const last = await (await fetch(BASE + '/posts/head-meta/')).text(); // 系列第 7 篇

    check('系列文章页渲染系列条', /class="post-series"/.test(first));
    // 系列条要写明"第 N 篇 / 共 M 篇"，只写系列名等于没给定位
    const bar = (/<p class="post-series">[\s\S]{0,200}?<\/p>/.exec(first) || [
      '(none)',
    ])[0].replace(/\s+/g, ' ');
    check(
      '系列条标明序号与总数',
      /本系列共\s*\d+\s*篇/.test(first) && /第\s*\d+\s*篇/.test(first),
      bar.slice(0, 160),
    );

    const firstNav = (/<nav class="post-series-nav"[\s\S]*?<\/nav>/.exec(
      first,
    ) || [''])[0];
    const lastNav = (/<nav class="post-series-nav"[\s\S]*?<\/nav>/.exec(
      last,
    ) || [''])[0];
    check('系列文章页有系列内导航', firstNav.length > 0 && lastNav.length > 0);
    check(
      '系列第一篇无"系列上一篇"',
      firstNav.length > 0 && !/系列上一篇/.test(firstNav),
    );
    check('系列第一篇有"系列下一篇"', /系列下一篇/.test(firstNav));
    check(
      '系列最后一篇无"系列下一篇"',
      lastNav.length > 0 && !/系列下一篇/.test(lastNav),
    );
    check('系列最后一篇有"系列上一篇"', /系列上一篇/.test(lastNav));

    // 结构化数据：BlogPosting 必须声明所属系列，否则富结果不知道这是一套内容
    const m =
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(
        first,
      );
    if (m) {
      try {
        const flat = [];
        const walk = (n) => {
          if (!n || typeof n !== 'object') return;
          if (Array.isArray(n)) return n.forEach(walk);
          flat.push(n);
          Object.values(n).forEach(walk);
        };
        walk(JSON.parse(m[1]));
        const bp = flat.find((n) => n['@type'] === 'BlogPosting');
        const partOf = bp ? bp.isPartOf : null;
        check(
          '系列文章 BlogPosting.isPartOf 指向 CreativeWorkSeries',
          !!partOf &&
            partOf['@type'] === 'CreativeWorkSeries' &&
            /\/series\//.test(partOf.url || ''),
          JSON.stringify(partOf),
        );
        const bc = flat.find((n) => n['@type'] === 'BreadcrumbList');
        const names = bc ? bc.itemListElement.map((x) => x.name) : [];
        check(
          '系列文章面包屑含总览与系列级',
          names[0] === '首页' &&
            names[1] === '全部系列' &&
            names.some((name) => /Astro 博客实践/.test(name)),
          names.join(' > '),
        );
      } catch {}
    }
  }

  // ④ 修订记录：只在 frontmatter 真有 updated 时才出现，且首发日期必须始终在
  {
    const html = await (await fetch(BASE + '/posts/hello-world/')).text();
    check('文章页渲染修订记录', /class="post-revision"/.test(html));
    const seg = (/<p class="post-revision">[\s\S]*?<\/p>/.exec(html) || [
      '',
    ])[0];
    check(
      '修订记录含首发日期',
      /首次发布/.test(seg) && /<time datetime="\d{4}-\d{2}-\d{2}/.test(seg),
      seg.replace(/\s+/g, ' ').slice(0, 160),
    );
  }

  // ---- T-41 专题页：人工编排的阅读线（2026-10-22）----
  // 专题与标签、系列的根本差别：成员不由文章自己声明，只存在于 src/data/topics.ts。
  // 所以最容易静默出错的是「数据改了、页面没跟上」—— 顺序、条数、结构化数据、
  // sitemap 新鲜度这几处必须同源。这里全部用**独立口径**对拍：直接读 topics.ts 与
  // frontmatter，不 import src/utils/topics.ts，源码写错时测试不跟着一起错。
  {
    const topicsSrc = readFileSync(join(ROOT, 'src/data/topics.ts'), 'utf8');
    const topics = [];
    for (const m of topicsSrc.matchAll(
      /slug:\s*'([^']+)'[\s\S]*?posts:\s*\[([\s\S]*?)\]/g,
    )) {
      const posts = m[2]
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
      topics.push({ slug: m[1], posts });
    }
    check(
      'T-41 topics.ts 能解析出专题',
      topics.length >= 2,
      topics.map((t) => t.slug).join(','),
    );

    // 已发布文章集合（独立口径：frontmatter + 北京日历日 + lastModified 归约）
    const postsDir = join(ROOT, 'src/content/posts');
    const bjDay = (v) =>
      new Date(new Date(v).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
    const today = bjDay(new Date());
    const published = new Map(); // id -> { modified, tags }
    for (const f of readdirSync(postsDir)) {
      if (!f.endsWith('.md')) continue;
      const src = readFileSync(join(postsDir, f), 'utf8');
      const get = (k) =>
        (
          (new RegExp('^' + k + '\\s*:\\s*["\']?([^"\'\\n]+)', 'm').exec(src) ||
            [])[1] || ''
        ).trim();
      const date = get('date');
      if (!date || get('draft').toLowerCase() === 'true' || bjDay(date) > today)
        continue;
      const updated = get('updated');
      const tags = ((/^tags:\s*\[([^\]]*)\]/m.exec(src) || [])[1] || '')
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
      published.set(f.replace(/\.md$/, ''), {
        modified: updated && updated > date ? updated : date,
        tags,
      });
    }

    // ① 数据健康：缺 id、重复、太薄三种都要先在这里挡住。
    //    这些错不会让构建失败——页面照常渲染，只是少一篇或顺序对不上，
    //    读者完全看不出来，只有回归断言能卡住。
    const issues = [];
    for (const t of topics) {
      const seen = new Set();
      for (const id of t.posts) {
        if (seen.has(id)) issues.push(t.slug + ' 重复：' + id);
        seen.add(id);
        if (!published.has(id)) issues.push(t.slug + ' 缺失：' + id);
      }
      const tagSet = new Set();
      for (const id of t.posts)
        for (const tag of published.get(id)?.tags || []) tagSet.add(tag);
      const live = [...seen].filter((id) => published.has(id)).length;
      if (tagSet.size < 3 && live < 6)
        issues.push(
          t.slug + ' 太薄：' + tagSet.size + ' 个标签 / ' + live + ' 篇',
        );
    }
    check(
      'T-41 专题数据无缺篇/重复/太薄',
      issues.length === 0,
      issues.slice(0, 3).join(' | ') || topics.length + ' 个专题',
    );

    // ② 专题总览页：行数 = 专题数，每行指向的 slug 必须真实存在
    const idxHtml = await (await fetch(BASE + '/topics/')).text();
    const idxRows = (idxHtml.match(/<li class="post-row[ "]/g) || []).length;
    const idxHrefs = [
      ...idxHtml.matchAll(/<li class="post-row[ "][\s\S]*?<a href="([^"]+)"/g),
    ].map((x) => x[1]);
    check(
      'T-41 专题总览页列出全部专题',
      idxRows === topics.length,
      '行=' + idxRows + ' 数据=' + topics.length,
    );
    check(
      'T-41 专题总览页链接与数据一致',
      idxHrefs.length === topics.length &&
        topics.every((t) => idxHrefs.includes('/topics/' + t.slug + '/')),
      idxHrefs.join(','),
    );
    const idxLd = [
      ...idxHtml.matchAll(
        /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
      ),
    ].map((x) => x[1]);
    let idxParsed = null;
    try {
      idxParsed = idxLd.map((x) => JSON.parse(x));
    } catch {
      idxParsed = null;
    }
    check(
      'T-41 专题总览页含可解析的 JSON-LD',
      idxParsed !== null && idxParsed.length > 0,
      idxLd.length + ' 块',
    );
    if (idxParsed) {
      const flat = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(walk);
        flat.push(n);
        Object.values(n).forEach(walk);
      };
      idxParsed.forEach(walk);
      const cp = flat.find((n) => n['@type'] === 'CollectionPage');
      const cpItems = cp && cp.mainEntity && cp.mainEntity.numberOfItems;
      check('T-41 专题总览页含 CollectionPage', !!cp);
      check(
        'T-41 专题总览页 JSON-LD 条数与页面一致',
        cpItems === idxRows,
        'ld=' + (cpItems ?? -1) + ' dom=' + idxRows,
      );
      const bc = flat.find((n) => n['@type'] === 'BreadcrumbList');
      const names = bc ? bc.itemListElement.map((x) => x.name) : [];
      check(
        'T-41 专题总览页面包屑为 首页 > 全部专题',
        names[0] === '首页' && names[1] === '全部专题',
        names.join(' > '),
      );
    }

    // ③ 每个专题详情页：条数、阅读序号、链接顺序、结构化数据四者同源。
    //    顺序是专题唯一不可让渡的语义——按日期重排一次就退化成标签页了。
    const detailBad = [];
    for (const t of topics) {
      const expectedOrder = t.posts.filter((id) => published.has(id));
      const html = await (await fetch(BASE + '/topics/' + t.slug + '/')).text();
      const rows = (html.match(/<li class="post-row[ "]/g) || []).length;
      if (rows !== expectedOrder.length) {
        detailBad.push(t.slug + ' 行数 ' + rows + '≠' + expectedOrder.length);
        continue;
      }
      const ordinals = [
        ...html.matchAll(/<span class="post-index"[^>]*>(\d{2})<\/span>/g),
      ].map((x) => x[1]);
      if (
        ordinals.length !== rows ||
        !ordinals.every((v, i) => v === String(i + 1).padStart(2, '0'))
      ) {
        detailBad.push(t.slug + ' 序号 ' + ordinals.join(','));
      }
      const hrefs = [
        ...html.matchAll(/<li class="post-row[ "][\s\S]*?<a href="([^"]+)"/g),
      ].map((x) => x[1]);
      if (
        hrefs.join(',') !==
        expectedOrder.map((id) => '/posts/' + id + '/').join(',')
      ) {
        detailBad.push(t.slug + ' 顺序 ' + hrefs.join(','));
      }
      const blocks = [
        ...html.matchAll(
          /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
        ),
      ].map((x) => x[1]);
      let parsed = null;
      try {
        parsed = blocks.map((x) => JSON.parse(x));
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.length === 0) {
        detailBad.push(t.slug + ' 无 JSON-LD');
        continue;
      }
      const flat = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(walk);
        flat.push(n);
        Object.values(n).forEach(walk);
      };
      parsed.forEach(walk);
      const cp = flat.find((n) => n['@type'] === 'CollectionPage');
      const cpItems = cp && cp.mainEntity && cp.mainEntity.numberOfItems;
      if (cpItems !== rows)
        detailBad.push(t.slug + ' ld 条数 ' + (cpItems ?? -1) + '≠' + rows);
      const bc = flat.find((n) => n['@type'] === 'BreadcrumbList');
      const names = bc ? bc.itemListElement.map((x) => x.name) : [];
      if (
        names.length !== 3 ||
        names[0] !== '首页' ||
        names[1] !== '专题' ||
        !names[2]
      ) {
        detailBad.push(t.slug + ' 面包屑 ' + names.join(' > '));
      }
    }
    check(
      'T-41 专题详情页：条数/序号/顺序/结构化数据同源',
      detailBad.length === 0,
      detailBad.slice(0, 3).join(' | ') || topics.length + ' 个专题',
    );

    // ④ sitemap：详情页的 lastmod 必须取「专题内最新一篇」，不能取全站最新——
    //    后者会让每个专题看起来天天在更新，等于没给新鲜度信号。
    const smText = await (await fetch(BASE + '/sitemap-0.xml')).text();
    const lmOf = (path) => {
      const m = new RegExp(path + '</loc><lastmod>([^<]+)</lastmod>').exec(
        smText,
      );
      return m ? m[1] : '';
    };
    const newerOf = (ids) =>
      ids
        .filter((id) => published.has(id))
        .reduce(
          (acc, id) =>
            published.get(id).modified > acc ? published.get(id).modified : acc,
          '',
        );
    const smBad = [];
    for (const t of topics) {
      const want = newerOf(t.posts);
      const got = lmOf('/topics/' + t.slug + '/').slice(0, 10);
      if (got !== want) smBad.push(t.slug + ' ' + got + '≠' + want);
    }
    check(
      'T-41 sitemap 每个专题页 lastmod 取专题内最新',
      smBad.length === 0,
      smBad.slice(0, 3).join(' | ') || topics.length + ' 个专题',
    );
    const allNewest = [...published.values()].reduce(
      (acc, v) => (v.modified > acc ? v.modified : acc),
      '',
    );
    check(
      'T-41 sitemap 专题总览页 lastmod 取全站最新',
      lmOf('/topics/').slice(0, 10) === allNewest,
      lmOf('/topics/').slice(0, 10) + ' vs ' + allNewest,
    );

    // ⑤ 入口：首页、关于页、命令面板三处都要通得进去。
    //    专题只存在于数据文件里，没有入口就等于不存在，而页面本身看不出来。
    const homeHtml = await (await fetch(BASE + '/')).text();
    const homeTrail =
      (/<nav class="home-block home-trails"[\s\S]*?<\/nav>/.exec(homeHtml) || [
        '',
      ])[0];
    const homeLinks = [...homeTrail.matchAll(/href="(\/topics\/[^"]*)"/g)].map(
      (x) => x[1],
    );
    check(
      'T-41 首页有专题入口且条数与数据一致',
      homeLinks.filter((h) => h !== '/topics/').length === topics.length,
      homeLinks.join(','),
    );
    const aboutHtml = await (await fetch(BASE + '/about/')).text();
    check('T-41 关于页链到专题总览', /href="\/topics\/"/.test(aboutHtml));
    const navData = await (await fetch(BASE + '/nav.json')).json();
    const navTopics = navData.topics;
    check(
      'T-41 命令面板专题组与数据一致',
      Array.isArray(navTopics) &&
        navTopics.length === topics.length &&
        topics.every((t) =>
          navTopics.some((x) => x.href === '/topics/' + t.slug + '/'),
        ),
      'nav=' +
        (Array.isArray(navTopics) ? navTopics.length : '缺失') +
        ' 数据=' +
        topics.length,
    );

    // ⑥ 系列入口：/series/ 总览页做好之后，首页也要能走进去。
    //    此前它只存在于命令面板，首页与页脚都没有入口 —— 页面做好了却没人点得到。
    //    期望值从 /series/ 自己的链接反推，不硬编码系列数（加系列不该让断言假红）。
    const seriesIndexHtml = await (await fetch(BASE + '/series/')).text();
    const seriesSlugs = [
      ...new Set(
        [...seriesIndexHtml.matchAll(/href="\/series\/([^/"]+)\//g)].map(
          (m) => m[1],
        ),
      ),
    ];
    // 专题与系列合并进了同一个「按顺序读」区块（home-trails），
    // 所以这里从那个区块里取系列链接，而不是找独立的 home-series。
    const homeSeriesNav =
      (/<nav class="home-block home-trails"[\s\S]*?<\/nav>/.exec(homeHtml) || [
        '',
      ])[0];
    const homeSeriesLinks = [
      ...homeSeriesNav.matchAll(/href="(\/series\/[^"]*)"/g),
    ].map((m) => m[1]);
    check(
      '首页有系列入口且与 /series/ 数据一致',
      seriesSlugs.length > 0 &&
        homeSeriesLinks.filter((h) => h !== '/series/').length ===
          seriesSlugs.length &&
        seriesSlugs.every((s) => homeSeriesLinks.includes('/series/' + s + '/')),
      `首页=${homeSeriesLinks.filter((h) => h !== '/series/').length} 总览=${seriesSlugs.length} 链接=${homeSeriesLinks.join(',')}`,
    );
    check(
      '首页系列区块链到总览页',
      homeSeriesLinks.includes('/series/'),
      homeSeriesLinks.includes('/series/') ? '有' : '缺失',
    );
  }

  // ---- T-29 启用 updated：修订时间要贯穿四个出口（2026-10-19）----
  // 背景：updated 字段一直存在、PostLayout 也一直在渲染，但全站 0 篇使用，
  // 所以「有 updated 时会发生什么」这条路径从来没有被走过（④ 修订记录只测了
  // 无 updated 的 hello-world）。这里按「一处数据，四个出口」补齐：
  //   frontmatter → 文章页「更新于」/ 页脚「最后修订」/ JSON-LD dateModified /
  //   sitemap lastmod / RSS lastBuildDate
  // 口径：不硬编码篇数与日期，而是「找出真的设了 updated 的文章，再逐项对拍」，
  // 这样将来增删文章不需要改断言。
  {
    const postsDir = join(ROOT, 'src/content/posts');
    const revised = []; // { slug, date, updated }
    // 已发布文章里最新的 lastModified —— 含未修订文章，它们取 date。
    // 必须与 RSS 实际内容同口径：feed 只含已发布文章，所以「全站最新」也只能统计已发布的。
    // 否则仓库里一旦有定时发布的未来文章，源文件的 date 会比 feed 里任何日期都大，断言假红。
    let latest = '';
    const bjDay2 = (v) =>
      new Date(new Date(v).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
    const bjToday2 = bjDay2(new Date());
    for (const f of readdirSync(postsDir)) {
      if (!f.endsWith('.md')) continue;
      const src = readFileSync(join(postsDir, f), 'utf8');
      const get = (k) =>
        (new RegExp('^' + k + '\\s*:\\s*["\']?([^"\'\\n]+)', 'm').exec(src) ||
          [])[1];
      const date = (get('date') || '').trim();
      const updated = (get('updated') || '').trim();
      const draft = (get('draft') || '').trim();
      // 与 getPublishedPosts() 同口径：草稿与北京日历日未到的不出现在 feed 里
      if (!date || draft.toLowerCase() === 'true' || bjDay2(date) > bjToday2)
        continue;
      // 与 src/utils/posts.ts 的 lastModified() 同口径：updated 严格更新才生效
      const modified = updated && updated > date ? updated : date;
      if (modified > latest) latest = modified;
      // 只把「真的修订过」的文章放进 revised，供逐项对拍
      if (!updated || !(updated > date)) continue;
      revised.push({ slug: f.replace(/\.md$/, ''), date, updated });
    }

    check(
      'T-29 有文章启用了 updated',
      revised.length >= 3,
      `${revised.length} 篇：${revised.map((r) => r.slug).join(', ')}`,
    );

    // ① 文章页：「更新于」只在修订后出现，且带修订日期
    const metaBad = [];
    for (const r of revised) {
      const html = await (await fetch(`${BASE}/posts/${r.slug}/`)).text();
      const meta = (/<p class="post-meta">[\s\S]*?<\/p>/.exec(html) || [''])[0];
      const want = `更新于 <time datetime="${r.updated}T00:00:00.000Z"`;
      if (!meta.includes(want)) metaBad.push(`${r.slug} 缺「${want}」`);
    }
    check(
      'T-29 修订过的文章页显示更新于',
      metaBad.length === 0,
      metaBad.slice(0, 3).join(' | ') || `${revised.length} 篇已核对`,
    );

    // ② 页脚修订记录：首发 + 最后修订两段都在，且最后修订值等于 updated
    const revBad = [];
    for (const r of revised) {
      const html = await (await fetch(`${BASE}/posts/${r.slug}/`)).text();
      const seg = (/<p class="post-revision">[\s\S]*?<\/p>/.exec(html) || [
        '',
      ])[0];
      if (!seg.includes('首次发布') || !seg.includes('最后修订'))
        revBad.push(`${r.slug} 缺段`);
      else if (
        !seg.includes(`最后修订<time datetime="${r.updated}T00:00:00.000Z"`)
      )
        revBad.push(`${r.slug} 最后修订日期不对`);
    }
    check(
      'T-29 页脚修订记录含首次发布与最后修订',
      revBad.length === 0,
      revBad.slice(0, 3).join(' | ') || `${revised.length} 篇已核对`,
    );

    // ③ 未修订的文章不得凭空多出「更新于」——防「用 date 兜底 updated」这种假实现
    const never = await (async () => {
      const all = readdirSync(postsDir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => f.replace(/\.md$/, ''));
      return all.filter((s) => !revised.some((r) => r.slug === s));
    })();
    const probe = 'hello-world';
    if (never.includes(probe)) {
      const html = await (await fetch(`${BASE}/posts/${probe}/`)).text();
      const meta = (/<p class="post-meta">[\s\S]*?<\/p>/.exec(html) || [''])[0];
      check('T-29 未修订的文章不显示更新于', !meta.includes('更新于'), probe);
    }

    // ④ JSON-LD dateModified 必须等于 updated（不是 date）
    const ldBound = [];
    for (const r of revised) {
      const html = await (await fetch(`${BASE}/posts/${r.slug}/`)).text();
      const ld =
        (/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(
          html,
        ) || ['', ''])[1];
      let ok = false;
      try {
        const nodes = [];
        const walk = (x) => {
          if (!x || typeof x !== 'object') return;
          if (Array.isArray(x)) return x.forEach(walk);
          nodes.push(x);
          Object.values(x).forEach(walk);
        };
        walk(JSON.parse(ld));
        const post = nodes.find((n) => n.dateModified && n.datePublished);
        ok =
          !!post &&
          post.dateModified === `${r.updated}T00:00:00.000Z` &&
          post.datePublished === `${r.date}T00:00:00.000Z`;
        if (!ok) ldBound.push(`${r.slug} dateModified=${post?.dateModified}`);
      } catch {
        ldBound.push(`${r.slug} JSON-LD 解析失败`);
      }
    }
    check(
      'T-29 JSON-LD dateModified 跟随 updated',
      ldBound.length === 0,
      ldBound.slice(0, 3).join(' | ') || `${revised.length} 篇已核对`,
    );

    // ⑤ sitemap lastmod 与 ⑥ RSS lastBuildDate：两者都取「全站最新修订时间」
    //    sitemap 走 astro.config.mjs 的 readPosts()（pick('updated') || pick('date')），
    //    RSS 走 src/utils/feed.ts 的 feedLastBuildDate()，两条独立链路都要对拍。
    const smUrl = await (await fetch(`${BASE}/sitemap-index.xml`)).text();
    // 注意：sitemap-index.xml 里的 <loc> 是线上绝对地址，不能直接 fetch ——
    // 静态检查必须打在本地 preview 上（也顺带避免本地证书链不认导致 TLS 失败）。
    const smLoc = (/<loc>([^<]+)<\/loc>/.exec(smUrl) || [])[1];
    const smPath = smLoc ? new URL(smLoc).pathname : '';
    const smText2 = smPath ? await (await fetch(BASE + smPath)).text() : '';
    const smMiss = [];
    for (const r of revised) {
      const entry = new RegExp(
        `/posts/${r.slug}/</loc><lastmod>([^<]+)</lastmod>`,
      ).exec(smText2);
      if (!entry) smMiss.push(`${r.slug} 无 lastmod`);
      else if (entry[1] !== `${r.updated}T00:00:00.000Z`)
        smMiss.push(`${r.slug} lastmod=${entry[1]}`);
    }
    check(
      'T-29 sitemap lastmod 跟随 updated',
      smMiss.length === 0,
      smMiss.slice(0, 3).join(' | ') || `${revised.length} 篇已核对`,
    );

    // ---- T-31 sitemap 里没有「无 lastmod」的页面（2026-10-20）----
    // 改动前恰好有 2 条：/about/ 与 /subscribe/ —— serialize() 没有分支接住它们。
    // 健康的 sitemap 不该有半套新鲜度信号：要么全给，要么就别声称自己给了。
    // 这里断言「0 条缺 lastmod」，而不是逐个硬编码页面名，因为将来新增页面时
    // 漏接分支同样会红，这正是我们要的。
    const smEntryNoLm = [];
    for (const m of smText2.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = (/<loc>([^<]+)<\/loc>/.exec(m[1]) || [])[1] || '?';
      if (!/<lastmod>/.test(m[1])) smEntryNoLm.push(new URL(loc).pathname);
    }
    check(
      'T-31 sitemap 每个 <url> 都带 lastmod',
      smEntryNoLm.length === 0,
      smEntryNoLm.length
        ? smEntryNoLm.join(',')
        : `${(smText2.match(/<url>/g) || []).length} 条全部带 lastmod`,
    );
    // lastmod 必须是能被 Date 解析的 ISO 时间，而不是随手写的字符串
    const badLm = [];
    for (const m of smText2.matchAll(
      /<loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod>/g,
    )) {
      if (Number.isNaN(Date.parse(m[2])))
        badLm.push(new URL(m[1]).pathname + '=' + m[2]);
    }
    check(
      'T-31 sitemap 的 lastmod 是可解析的 ISO 时间',
      badLm.length === 0,
      badLm.slice(0, 3).join(' | ') || '全部可解析',
    );
    // 曾经落空的两个页面必须真有 lastmod，且 /subscribe/ 取全站最新
    // （它列出的是随文章增删变化的 feed 清单，属于「派生自文章」的页面）。
    for (const path of ['/about/', '/subscribe/']) {
      check(
        `T-31 ${path} 在 sitemap 里有 lastmod`,
        new RegExp(`${path}</loc><lastmod>[^<]+</lastmod>`).test(smText2),
      );
    }

    // lastBuildDate 取的是「全站最新 lastModified」（feedLastBuildDate 由 lastModified 归约而来），
    // 而不是「最新 updated」——未修订文章的 date 也参与比较，这里必须同口径，否则会算出
    // 2026-10-08（最新一篇的 date）与 2026-09-30（最新修订）这种假红。
    const rssXml = await (await fetch(`${BASE}/rss.xml`)).text();
    const lbd = (/<lastBuildDate>([^<]+)<\/lastBuildDate>/.exec(rssXml) ||
      [])[1];
    const lbdIso = lbd ? new Date(lbd).toISOString().slice(0, 10) : '';
    check(
      'T-29 RSS lastBuildDate 取自最新修订时间',
      !!latest && lbdIso === latest,
      `${lbdIso} vs ${latest}`,
    );

    // ⑦ 子 feed 的 lastBuildDate 同样走 feedLastBuildDate()（lastModified 口径）。
    //    主 feed 那条只证明「最大值对得上」，证明不了「updated 参与比较」——
    //    因为全站最新的那篇恰好没有 updated。要证明 updated 真的进了归约，
    //    必须找一个「该标签最新一篇有 updated、且它的 date 比别的篇晚」的标签：
    //    只有这种标签的 max(date) 与 max(modified) 不相等，两种口径才会分出胜负。
    //    这里动态算出「可判别」的标签，不硬编码是哪一个。
    const tagMetaSrc = readFileSync(join(ROOT, 'src/data/tags.ts'), 'utf8');
    const nameToSlug = new Map();
    for (const m of tagMetaSrc.matchAll(
      /\{\s*name:\s*'([^']+)'\s*,\s*slug:\s*'([^']+)'/g,
    ))
      nameToSlug.set(m[1], m[2]);
    const perTag = new Map(); // slug -> { date, modified } 最大值
    for (const f of readdirSync(postsDir)) {
      if (!f.endsWith('.md')) continue;
      const src = readFileSync(join(postsDir, f), 'utf8');
      const get = (k) =>
        (new RegExp('^' + k + '\\s*:\\s*["\']?([^"\'\\n]+)', 'm').exec(src) ||
          [])[1];
      const date = (get('date') || '').trim();
      const updated = (get('updated') || '').trim();
      const modified = updated && updated > date ? updated : date;
      const arr = (/^tags:\s*\[([^\]]*)\]/m.exec(src) || [])[1] || '';
      for (const raw of arr.split(',')) {
        const name = raw.trim().replace(/^["']|["']$/g, '');
        const slug = nameToSlug.get(name);
        if (!slug) continue;
        const cur = perTag.get(slug) || { date: '', modified: '' };
        if (date > cur.date) cur.date = date;
        if (modified > cur.modified) cur.modified = modified;
        perTag.set(slug, cur);
      }
    }
    const discriminating = [...perTag.entries()].filter(
      ([, v]) => v.modified > v.date,
    );
    const subBad = [];
    for (const [slug, v] of discriminating) {
      const xml = await (await fetch(`${BASE}/rss/tag/${slug}.xml`)).text();
      const got = (/<lastBuildDate>([^<]+)<\/lastBuildDate>/.exec(xml) ||
        [])[1];
      const gotIso = got ? new Date(got).toISOString().slice(0, 10) : '';
      if (gotIso !== v.modified)
        subBad.push(
          `${slug} ${gotIso}≠${v.modified}（date 口径会是 ${v.date}）`,
        );
    }
    check(
      'T-29 子 feed lastBuildDate 也跟随 updated',
      discriminating.length > 0 && subBad.length === 0,
      subBad.slice(0, 3).join(' | ') ||
        `${discriminating.length} 个可判别标签：${discriminating.map(([s]) => s).join(', ')}`,
    );
  }

  // ---- T-34 北京时间放行 + sitemap 只统计已发布文章（2026-10-20）----
  // 两条断言都用**独立口径**：直接读 frontmatter，按固定 UTC+8 换算北京日历日，
  // 不 import src/utils/release.ts，也不复用 astro.config.mjs 的过滤逻辑。
  // 这样源码里的实现写错时，测试不会跟着一起错。
  {
    const postsDir = join(ROOT, 'src/content/posts');
    const beijingDay = (value) => {
      const d = value instanceof Date ? value : new Date(value);
      return new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
    };
    const today = beijingDay(new Date());
    const get = (src, key) =>
      (new RegExp('^' + key + '\\s*:\\s*["\']?([^"\'\\n]+)', 'm').exec(src) ||
        [])[1]?.trim() || '';

    const expected = [];
    const excluded = [];
    for (const f of readdirSync(postsDir)) {
      if (!f.endsWith('.md')) continue;
      const src = readFileSync(join(postsDir, f), 'utf8');
      const slug = f.replace(/\.md$/, '');
      const date = get(src, 'date');
      if (!date) continue;
      const draft = get(src, 'draft').toLowerCase() === 'true';
      // 日期写的是未来（北京日历日）或草稿 → 不应进 sitemap
      if (draft || beijingDay(date) > today) {
        excluded.push(slug);
        continue;
      }
      expected.push(`/posts/${slug}/`);
    }

    const smText = await (await fetch(`${BASE}/sitemap-0.xml`)).text();
    const actual = [...smText.matchAll(/<loc>([^<]+)<\/loc>/g)]
      .map((m) => new URL(m[1]).pathname)
      .filter((p) => /^\/posts\/[^/]+\/$/.test(p));
    const missing = expected.filter((p) => !actual.includes(p));
    const extra = actual.filter((p) => !expected.includes(p));
    check(
      'T-34 sitemap 文章集合只含已发布文章',
      expected.length > 0 && missing.length === 0 && extra.length === 0,
      `期望 ${expected.length} / 实际 ${actual.length}；缺=${missing.slice(0, 3).join(',') || '无'} 多=${extra.slice(0, 3).join(',') || '无'}；排除=${excluded.length}`,
    );

    const futureLm = [];
    for (const m of smText.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = (/<loc>([^<]+)<\/loc>/.exec(m[1]) || [])[1];
      const lastmod = (/<lastmod>([^<]+)<\/lastmod>/.exec(m[1]) || [])[1];
      if (!loc || !lastmod) continue;
      if (beijingDay(lastmod) > today)
        futureLm.push(`${new URL(loc).pathname}=${lastmod}`);
    }
    check(
      'T-34 sitemap 不出现未来 lastmod',
      futureLm.length === 0,
      futureLm.slice(0, 3).join(' | ') || `全部 ≤ 北京今天 ${today}`,
    );
  }

  // ---- T-35 每日定时 CI：未来日期文章真的能到点上线（2026-10-20）----
  // 只检查触发点存在还不够：cron 是 UTC，写成 '10 8 * * *' 依然是合法 cron，
  // 却会在北京时间 16:10 跑。这里把它换算成北京小时，拒绝「看起来有 schedule」的假修复。
  {
    const ciSrc = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const cron =
      (/schedule:\s*\n\s*-\s*cron:\s*['"]([^'"]+)['"]/.exec(ciSrc) || [])[1] ||
      '';
    check(
      'T-35 CI 配置了每日定时触发',
      cron.length > 0,
      cron || '未找到 schedule.cron',
    );

    const fields = cron.trim().split(/\s+/);
    let beijing = '';
    if (fields.length === 5) {
      const minute = Number(fields[0]);
      const hour = Number(fields[1]);
      if (Number.isInteger(minute) && Number.isInteger(hour)) {
        beijing = `${String((hour + 8) % 24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      }
    }
    check(
      'T-35 定时 CI 在 Asia/Shanghai 00:10 运行',
      beijing === '00:10',
      cron ? `cron=${cron} → 北京 ${beijing || '无法解析'}` : '无 cron',
    );
  }

  // ---- T-43 Node 版本三处对齐：package.json engines ↔ ci.yml ↔ deploy.yml（2026-10-20）----
  // `npm run test:unit` 用的是 node --experimental-strip-types，该旗标 22.6.0 才加入。
  // 只改 package.json 的 engines 不改 CI 的 node-version，就会变成「声明了要求但门禁跑在
  // 更低版本上」——本机能跑、CI 报 unknown flag。这条断言把三处拉到一起对拍：
  // 版本号写成 '22.6' / '22.6.0' / 22（数字）都能解析，但下限必须 >= engines 的下限。
  {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const engines = String(pkg.engines?.node ?? '');
    const enginesMin = (/\d+(?:\.\d+){0,2}/.exec(engines) || [])[0] || '';
    const toTriple = (v) => {
      const parts = String(v).replace(/^v/, '').split('.');
      while (parts.length < 3) parts.push('0');
      return parts.slice(0, 3).map((n) => Number(n) || 0);
    };
    // setup-node 的 node-version 有两种写法，语义不同，不能同一种比较：
    //   '22'    → 取 22 系列最新版（当前远高于 22.6.0），只要 major 相同就不会低于下限；
    //   '22.6'  → 钉死 22.6.x，必须逐段比较，低于 engines 下限要报红。
    // 所以先看写了几段：一段只比 major，两段及以上逐段比。
    const compare = (raw, floor) => {
      const a = String(raw)
        .replace(/^v/, '')
        .split('.')
        .filter((s) => s !== '');
      const b = toTriple(floor);
      const x = toTriple(raw);
      if (a.length < 2)
        return { ok: x[0] === b[0] || x[0] > b[0], pinned: false };
      for (let i = 0; i < 3; i += 1) {
        if (x[i] !== b[i]) return { ok: x[i] > b[i], pinned: true };
      }
      return { ok: true, pinned: true };
    };
    check(
      'T-43 package.json engines.node 声明了下限',
      enginesMin.length > 0,
      engines || '未找到 engines.node',
    );

    for (const file of ['ci.yml', 'deploy.yml']) {
      const src = readFileSync(join(ROOT, '.github/workflows', file), 'utf8');
      const raw =
        (/node-version:\s*['"]?([0-9][0-9.]*)['"]?/.exec(src) || [])[1] || '';
      const res =
        raw && enginesMin
          ? compare(raw, enginesMin)
          : { ok: false, pinned: false };
      check(
        `T-43 ${file} 的 node-version 不低于 engines 下限`,
        res.ok,
        `${file} node-version=${raw || '未找到'}（${res.pinned ? '钉死小版本' : '取该 major 最新'}）vs engines >= ${enginesMin}`,
      );
    }
  }

  // ---- T-36 命令面板的 RSS 提示必须与真实订阅源对拍（2026-10-20）----
  // 这条提示以前硬编码「全文 RSS，最近 30 篇」，而 feed 早已改成
  // 「全量条目 + 最近 20 篇全文」。两边各自写死就一定会再次漂移，
  // 所以期望值不取常量，而是数 /rss.xml 里真实的 <item> 与 <content:encoded>。
  {
    const nav = await (await fetch(`${BASE}/nav.json`)).json();
    const rssTarget = nav.pages?.find((page) => page.label === 'RSS 源');
    const rssXml = await (await fetch(`${BASE}/rss.xml`)).text();
    const itemN = (rssXml.match(/<item>/g) || []).length;
    const fullN = (rssXml.match(/<content:encoded>/g) || []).length;
    const expectedHint = `全部 ${itemN} 篇，最近 ${fullN} 篇全文`;
    check(
      'T-36 命令面板 RSS 提示与真实订阅源一致',
      itemN > 0 && rssTarget?.hint === expectedHint,
      rssTarget
        ? `hint="${rssTarget.hint}" / 期望 "${expectedHint}"`
        : 'nav.json 中没有 RSS 源条目',
    );
  }

  // ---- 内容侧工程化（P1-4）：OG 图覆盖 / 图片管线 / 阅读时长 ----
  // 这三项的共同点：缺失时页面照样正常，只是"悄悄变差"。
  //  - 漏跑 npm run og：ogImagePath() 会回退到全站默认图，分享卡片退化但页面不报错；
  //  - 有人往 public/ 塞图片：绕过 Astro 优化管线，原图直出、无 srcset、体积翻倍；
  //  - 命中数/时长的统计口径写错：数字看着像真的，但没人对拍就发现不了。
  // 所以全部用"与真实数据源对拍"，不用存在性判断。

  // ① OG 图覆盖：og-manifest.ts 的 slug 集合必须与文章集合完全一致
  {
    const manifestSrc = readFileSync(
      join(ROOT, 'src/data/og-manifest.ts'),
      'utf8',
    );
    const slugs = [...manifestSrc.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
    const searchIndex = await (await fetch(BASE + '/search.json')).json();
    const postSlugs = searchIndex.map((p) => p.slug).sort();
    const manifest = [...slugs].sort();
    // 清单允许**多于**已发布文章：npm run og 会为全部源文件（含未来日期 / 草稿）
    // 预生成图，这样文章到点上线时分享卡片已经就绪，不必再手动跑一次。
    // 因此断言只守两件事，且两件都是「真会坏用户」的：
    //   ① 每篇已发布文章都必须有对应图 —— 缺了 = 分享卡片退化成通用图；
    //   ② 清单里每个 slug 都必须有真实 png（下面那条断言）。
    // 不守「清单不能多」—— 多出来的正是定时发布要用的预生成图。
    const missing = postSlugs.filter((s) => !manifest.includes(s));
    const extra = manifest.filter((s) => !postSlugs.includes(s));
    check(
      'OG 清单覆盖每篇已发布文章（漏跑 npm run og 会在这里暴露）',
      missing.length === 0 && manifest.length > 0,
      '已发布=' +
        postSlugs.length +
        ' 清单=' +
        manifest.length +
        ' 缺=' +
        (missing.slice(0, 3).join(',') || '无') +
        ' 预生成=' +
        extra.length +
        ' 篇' +
        (extra.slice(0, 3).join(',')
          ? '(' + extra.slice(0, 3).join(',') + ')'
          : ''),
    );
    // 清单里每一个 slug 都必须真有对应文件，否则 ogImagePath 会给出 404 链接
    const fs = await import('node:fs');
    const missingFiles = manifest.filter(
      (s) => !fs.existsSync(join(ROOT, 'public/og', s + '.png')),
    );
    check(
      'OG 清单每项都有对应 png 文件',
      missingFiles.length === 0,
      missingFiles.slice(0, 3).join(',') || '全部存在',
    );
  }

  // ② 图片不得绕过优化管线：public/ 下只允许 og.png（兜底分享图）与非图片资源
  {
    const fs = await import('node:fs');
    const walk = (dir, out = []) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p, out);
        else out.push(p);
      }
      return out;
    };
    const publicFiles = walk(join(ROOT, 'public'));
    const IMG = /\.(jpe?g|png|webp|gif|avif|bmp|tiff?)$/i;
    const offenders = publicFiles
      .map((p) => p.slice(ROOT.length + 1).replace(/\\/g, '/'))
      .filter((p) => IMG.test(p))
      .filter((p) => p !== 'public/og.png' && !p.startsWith('public/og/'));
    check(
      'public/ 下无绕过优化管线的图片（og.png 与 public/og/ 白名单除外）',
      offenders.length === 0,
      offenders.slice(0, 3).join(',') ||
        '仅 ' + publicFiles.filter((p) => IMG.test(p)).length + ' 个白名单文件',
    );
    // 构建产物里也不应出现未压缩的 jpg/gif —— Astro 会把 src/assets 的图转成 webp。
    //
    // 例外（不是缺陷，是定时发布的必然结果）：只被**未发布文章**引用的图不会被任何页面
    // 渲染，Astro 因此走了「未引用资源直接复制」的分支，把源文件原样搬进 dist/_astro。
    // 等文章到点上线，同一次构建就会把这些图重新走优化管线输出 webp。
    // 所以这里判定的口径是：**被已发布页面实际引用**的图有没有以原始格式出现。
    // 只看 dist 里是否存在 jpg 会把「还没轮到发布的图」误判为「有人绕过管线」。
    const distImgs = walk(join(ROOT, 'dist'))
      .map((p) => p.slice(ROOT.length + 1).replace(/\\/g, '/'))
      .filter((p) => /\.(jpe?g|gif)$/i.test(p));
    // 已发布 HTML 里是否引用了这些原始图：引用了才是真问题（页面直出未优化图）
    const referenced = new Set();
    for (const htmlPath of walk(join(ROOT, 'dist')).filter((p) =>
      p.endsWith('.html'),
    )) {
      const html = readFileSync(htmlPath, 'utf8');
      for (const img of distImgs) {
        const name = img.split('/').pop();
        if (html.includes(name)) referenced.add(img);
      }
    }
    const realOffenders = [...referenced];
    check(
      '构建产物无被页面直接引用的未压缩 jpg/gif',
      realOffenders.length === 0,
      realOffenders.length
        ? realOffenders.slice(0, 3).join(',')
        : '0 个' +
            (distImgs.length
              ? `（另有 ${distImgs.length} 个未被引用，属未发布文章的源图副本）`
              : ''),
    );
  }

  // ③ 归档页总阅读时长：必须等于逐篇 readingTime 之和，不能是平均值估算。
  // 口径变更（T-21）：这段原先用 search.json 的 content 独立重算，但 T-21 把索引正文
  // 截断到前 500 字后，两者口径不再等价（页面用 post.body 全文，search.json 只有前 500 字），
  // 重算值会系统性偏小（实测 47 vs 页面 56，ratio 0.84 → 假红）。
  // 改为直接读 Markdown 源文件、剥掉 frontmatter 后用同一公式重算，与页面同源。
  // 前提：getPublishedPosts() 在 PROD 下会滤掉 draft 与未来日期文章。这里的重算**不过滤**，
  // 依赖「当前仓库里没有 draft / 未来日期文章」这个事实（check 跑在 CI 上，date 也都已到达）。
  // 一旦出现 draft 或未来日期文章，本断言会先红 —— 那时要在这里补同口径过滤，不要改期望值。
  {
    const archiveHtml = await (await fetch(BASE + '/archive/')).text();
    // 归档页在总阅读时长 >= 60 分钟时改写成「x 小时 y 分钟」（archive.astro:62-69），
    // 两种形态都要能解析，否则篇数一多断言会以 shown=null 假红。
    const shown = (() => {
      const hm = /读完约\s*(\d+)\s*小时(?:\s*(\d+)\s*分钟)?/.exec(archiveHtml);
      if (hm) return Number(hm[1]) * 60 + Number(hm[2] ?? 0);
      const m = /读完约\s*(\d+)\s*分钟/.exec(archiveHtml);
      return m ? Number(m[1]) : null;
    })();

    const postsDir = join(ROOT, 'src', 'content', 'posts');
    // 重算必须与 getPublishedPosts() 同口径：排除 draft 与「北京日历日未到」的文章，
    // 否则只要仓库里存在定时发布的未来文章，页面（已过滤）与重算（未过滤）就会不等，
    // 断言假红。口径独立实现（不 import release.ts），实现写错时测试不跟着错。
    const bjDay = (v) =>
      new Date(new Date(v).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
    const bjToday = bjDay(new Date());
    const calc = readdirSync(postsDir)
      .filter((f) => f.endsWith('.md'))
      .filter((f) => {
        const raw = readFileSync(join(postsDir, f), 'utf8');
        const date = (/^date:\s*["']?([^"'\n]+)/m.exec(raw) || [])[1]?.trim();
        const draft = (/^draft:\s*["']?([^"'\n]+)/m.exec(raw) || [])[1]?.trim();
        if (!date || draft?.toLowerCase() === 'true') return false;
        return bjDay(date) <= bjToday;
      })
      .reduce((n, f) => {
        const raw = readFileSync(join(postsDir, f), 'utf8');
        const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
        const cjk = (body.match(/[\u4e00-\u9fff]/g) ?? []).length;
        const words = (body.match(/[A-Za-z0-9]+/g) ?? []).length;
        return n + Math.max(1, Math.ceil(cjk / 400 + words / 200));
      }, 0);

    check(
      '归档页阅读时长与逐篇累计一致',
      shown !== null && shown === calc,
      '页面=' + shown + ' 独立重算=' + calc,
    );
    check(
      '归档页阅读时长不是固定值',
      shown !== null && shown !== 1 && shown !== 100,
      String(shown),
    );
  }

  // ---- 渐进增强兜底 & 结构化数据转义（T-12 / A2 的回归防线）----
  // 这两类是「肉眼看不出坏」的缺陷，日常预览永远正常：
  //  - JS 加载失败时正文空白（T-12），只在脚本被拦/网络异常时出现；
  //  - JSON-LD 里 </script> 未转义（A2），只在标题恰好含该串时逃逸。
  // 都只能靠断言守，且必须做故障注入证明断言有牙。

  // ⑤ JS 加载失败时正文不得永久空白（T-12）
  {
    const tabRes = await fetch(
      `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('about:blank')}`,
      { method: 'PUT' },
    );
    const tab = await tabRes.json();
    const cdp = connect(tab.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    // 只拦站点脚本（CSS 照常加载），精确复现「JS 挂了但样式还在」这个最坏情形。
    // 注意不要连 CSS 一起拦 —— 那样兜底反而会生效，测不出真正的问题。
    await cdp.send('Network.setBlockedURLs', {
      urls: ['*/_astro/*.js', '*/_astro/*.js?*'],
    });
    await cdp.send('Page.navigate', { url: `${BASE}/posts/blog-build-notes/` });
    await sleep(1600);
    const r = await evaluate(
      cdp,
      `(() => {
      const p = document.querySelector('.prose');
      if (!p) return { hasProse: false, opacity: null, htmlClass: '', revealReady: null };
      return {
        hasProse: true,
        opacity: getComputedStyle(p).opacity,
        htmlClass: document.documentElement.className,
        revealReady: document.documentElement.dataset.revealReady ?? null,
      };
    })()`,
    );
    check('JS 加载失败: 有正文容器', r.hasProse);
    check(
      'JS 加载失败: 正文仍可见（T-12 兜底生效）',
      r.hasProse && r.opacity === '1',
      `opacity=${r.opacity} class="${r.htmlClass}" revealReady=${r.revealReady}`,
    );
    // 兜底不只是「把一段 CSS 改回去」：它靠撤销 html 上的 .js 标记来生效。
    // 若 .js 被留下，任何一条 `.js .reveal{opacity:0}` 规则都会重新命中。
    check(
      'JS 加载失败: 已撤销 html 的 .js 标记',
      r.hasProse && !/(^|\s)js(\s|$)/.test(r.htmlClass),
      `class="${r.htmlClass}"`,
    );
    cdp.ws.close();
    await fetch(`http://127.0.0.1:${PORT}/json/close/${tab.id}`);
  }

  // ⑥ 结构化数据（A2）：源码契约 + 构建产物双层断言
  {
    // (a) 源码契约：任何产出 <script type="application/ld+json"> 的地方都必须走
    //     safeJsonLd，不许再出现裸 JSON.stringify —— 这是防「改回去」的那道闸。
    const srcFiles = [];
    const walkSrc = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walkSrc(p);
        else if (/\.(astro|ts)$/.test(e.name)) srcFiles.push(p);
      }
    };
    walkSrc(join(ROOT, 'src'));
    const allSrc = srcFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
    const rawCount = (allSrc.match(/JSON\.stringify\(jsonLd\)/g) || []).length;
    // 1 处定义 + 10 处调用（文章页/首页/标签总览/标签页/分页页/归档页/系列页/
    // 关于页/专题总览/专题详情页）。
    // 每新增一个产出 JSON-LD 的页面，这里的下限必须同步上调 —— 否则
    // 新页面完全可以用裸 JSON.stringify 而不被发现（下限是闸门，不是描述）。
    const safeCount = (allSrc.match(/safeJsonLd\(/g) || []).length;
    check(
      '结构化数据: 无裸 JSON.stringify(jsonLd)',
      rawCount === 0,
      `${rawCount} 处`,
    );
    check(
      '结构化数据: safeJsonLd 覆盖定义与全部调用点',
      safeCount >= 11,
      `${safeCount} 处`,
    );
    check(
      '结构化数据: safeJsonLd 转义 < > & U+2028 U+2029',
      /\\u003c/.test(allSrc) &&
        /\\u003e/.test(allSrc) &&
        /\\u0026/.test(allSrc) &&
        /u2028/.test(allSrc) &&
        /u2029/.test(allSrc),
    );

    // (b) 构建产物：遍历**每一篇**构建出的文章页 + 各列表页，逐块解析 JSON-LD。
    //     遍历而非抽查，是因为逃逸只在「标题恰好含 </script>」时触发 ——
    //     将来真有人写一篇讲 HTML 转义的文章，这条断言会自动把它罩住。
    const pages = [];
    for (const entry of readdirSync(join(ROOT, 'dist/posts'), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) pages.push(`/posts/${entry.name}/`);
    }
    for (const p of [
      '/',
      '/tags/',
      '/page/2/',
      '/archive/',
      '/series/astro-blog/',
      '/topics/',
      '/topics/ship-it/',
    ])
      pages.push(p);

    let badBlocks = 0;
    let totalBlocks = 0;
    const badList = [];
    for (const path of pages) {
      const res = await fetch(`${BASE}${path}`);
      if (!res.ok) continue;
      const html = await res.text();
      const blocks = [
        ...html.matchAll(
          /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => m[1]);
      totalBlocks += blocks.length;
      for (const b of blocks) {
        // 判据一：块内不得出现未转义的结束标签（这正是逃逸的形态）
        const escaped = !/<\/script/i.test(b);
        // 判据二：块必须是合法 JSON（逃逸时会被截断）
        let parsable = true;
        try {
          JSON.parse(b);
        } catch {
          parsable = false;
        }
        if (!escaped || !parsable) {
          badBlocks += 1;
          badList.push(`${path}(escaped=${escaped},parsable=${parsable})`);
        }
      }
    }
    check(
      '结构化数据: 全站 JSON-LD 块均可解析且无未转义 </script>',
      totalBlocks > 0 && badBlocks === 0,
      badBlocks
        ? badList.slice(0, 3).join(' | ')
        : `${pages.length} 页 / ${totalBlocks} 块`,
    );
    // 逃逸的真正后果：页面里会多出一段**可执行的**脚本。
    // 断言「ld+json 之外没有因数据注入而新增的 script」，坐实注入不成立。
    {
      const html = await (
        await fetch(`${BASE}/posts/blog-build-notes/`)
      ).text();
      const ldCount = (
        html.match(/<script type="application\/ld\+json"/g) || []
      ).length;
      check(
        '结构化数据: 文章页 JSON-LD 块数为 1（未被数据撑成多块）',
        ldCount === 1,
        `${ldCount} 块`,
      );
    }
  }

  // ---- T-24 SEO 真空缺（about / tags 总览 / 首页聚合语义）----
  // 这一组的由来：实测 56 个真实页里，about 与 tags 总览是**仅有**两个
  // 「有 canonical、未 noindex、却零结构化数据」的页面 —— 搜索引擎知道它们存在，
  // 却拿不到任何实体声明；首页则有 ld 但不含 CollectionPage，与 /page/2/ 结构不一致。
  // 这几条断言全部对着构建产物做，且判据是「真实渲染的条数」，不是「含某个字符串」。
  {
    const ldBlocks = (html) =>
      [
        ...html.matchAll(
          /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
        ),
      ].map((m) => m[1]);

    // 解析后递归收集 @type，用于判断实体类型是否真的存在（不是文本包含）
    const collectTypes = (node, out) => {
      if (Array.isArray(node)) {
        node.forEach((n) => collectTypes(n, out));
      } else if (node && typeof node === 'object') {
        if (typeof node['@type'] === 'string') out.add(node['@type']);
        Object.values(node).forEach((n) => collectTypes(n, out));
      }
      return out;
    };

    const loadLd = async (path) => {
      const res = await fetch(`${BASE}${path}`);
      const html = await res.text();
      const blocks = ldBlocks(html);
      const parsed = [];
      for (const b of blocks) {
        try {
          parsed.push(JSON.parse(b));
        } catch {
          /* 解析失败由上面的通用断言负责计数，这里只收能解析的 */
        }
      }
      const types = new Set();
      parsed.forEach((o) => collectTypes(o, types));
      return { ok: res.ok, blocks, parsed, types, html };
    };

    // ① about：此前 0 块。AboutPage 是 WebPage 的子类型，比笼统的 WebPage 更准。
    {
      const a = await loadLd('/about/');
      check(
        'about 页含可解析的 JSON-LD',
        a.ok && a.parsed.length === 1,
        `${a.blocks.length} 块`,
      );
      check(
        'about 页声明 AboutPage + BreadcrumbList',
        a.types.has('AboutPage') && a.types.has('BreadcrumbList'),
        [...a.types].join(','),
      );
      // 面包屑末级即本页，按全站惯例不带 item（带了就等于自指，会多一环）
      const bc = a.parsed
        .flatMap((o) => o['@graph'] ?? [o])
        .find((n) => n['@type'] === 'BreadcrumbList');
      const last = bc?.itemListElement?.at(-1);
      check(
        'about 面包屑末级不自指',
        last?.item === undefined && last?.name === '关于',
        JSON.stringify(last),
      );
    }

    // ② tags 总览：这一页渲染的是标签云，不是文章列表。
    //    断言条数等于页面上真实渲染的标签数 —— 结构化数据必须与可见内容同源。
    {
      const t = await loadLd('/tags/');
      check(
        '标签总览页含可解析的 JSON-LD',
        t.ok && t.parsed.length === 1,
        `${t.blocks.length} 块`,
      );
      check(
        '标签总览页声明 CollectionPage + BreadcrumbList',
        t.types.has('CollectionPage') && t.types.has('BreadcrumbList'),
        [...t.types].join(','),
      );
      const cp = t.parsed
        .flatMap((o) => o['@graph'] ?? [o])
        .find((n) => n['@type'] === 'CollectionPage');
      const visibleTags = (t.html.match(/<a class="tag" href="\/tags\//g) || [])
        .length;
      check(
        '标签总览: JSON-LD 标签数 === 页面渲染的标签数',
        cp?.mainEntity?.numberOfItems === visibleTags && visibleTags > 0,
        `ld=${cp?.mainEntity?.numberOfItems} 页面=${visibleTags}`,
      );
    }

    // ③ 首页：CollectionPage 的条数必须等于本页真实渲染的 6 篇（PER_PAGE），
    //    而不是全部 32 篇 —— 后者是「声明了页面上没有的内容」，是明确的作弊形态。
    {
      const h = await loadLd('/');
      check(
        '首页声明 CollectionPage',
        h.types.has('CollectionPage'),
        [...h.types].join(','),
      );
      const cp = h.parsed
        .flatMap((o) => o['@graph'] ?? [o])
        .find((n) => n['@type'] === 'CollectionPage');
      // 首页列表用 .post-row 承载每一篇（见 Archive.astro），逐个数出来比对
      const visibleRows = (h.html.match(/class="post-row /g) || []).length;
      check(
        '首页: ItemList 条数 === 页面渲染的文章行数',
        cp?.mainEntity?.numberOfItems === visibleRows && visibleRows > 0,
        `ld=${cp?.mainEntity?.numberOfItems} 页面=${visibleRows}`,
      );
      // WebSite + Person 两个老实体不能因为新增 CollectionPage 而被挤掉
      check(
        '首页仍保留 WebSite 与 Person 实体',
        h.types.has('WebSite') && h.types.has('Person'),
        [...h.types].join(','),
      );
    }

    // ④ 全站扫尾：任何「可收录（有 canonical、未 noindex）」的页面都不许零结构化数据。
    //    这条是防止将来新增页面时又漏一个 —— 单页断言照顾不到新页面。
    {
      const missing = [];
      const htmlFiles = [];
      const walkHtml = (dir) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, e.name);
          if (e.isDirectory()) walkHtml(p);
          else if (e.name.endsWith('.html')) htmlFiles.push(p);
        }
      };
      walkHtml(join(ROOT, 'dist'));
      for (const file of htmlFiles) {
        const html = readFileSync(file, 'utf8');
        // 重定向桩与 noindex 页不参与：它们本来就不该被收录
        if (/http-equiv=["']refresh["']/i.test(html)) continue;
        if (/name=["']robots["'][^>]*noindex/i.test(html)) continue;
        if (!/application\/ld\+json/.test(html))
          missing.push(file.replace(ROOT, ''));
      }
      check(
        '可收录页面均含结构化数据',
        missing.length === 0,
        missing.slice(0, 3).join(' | ') || `${htmlFiles.length} 个 html`,
      );
    }
  }
}
