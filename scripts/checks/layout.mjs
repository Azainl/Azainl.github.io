import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkExternalLinks } from './external-links.mjs';

/** 页面切换、响应式布局与阅读版式 */
export async function runLayoutChecks({
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
}) {
  // ---- 页面切换动画（View Transitions）----
  // 这几项是"改了样式但看不出坏了"的典型：方向性关键帧若选择器不匹配，
  // 页面**照样能正常切换**，只是方向动画静默失效 —— 必须断言。
  //
  // 本轮（动效柔和化）新增三条判据，都是"肉眼看不出、但一改就退化"的：
  //   1. 出场曲线必须从静止起步（y1 === 0）—— ease-out 型曲线的起始斜率很大，
  //      视觉上就是"啪一下没了"，这正是此前生硬的根因。
  //   2. 位移必须足够大 —— 重叠期两层若不分开，溶解就退化成双重曝光。
  //   3. 页头必须独立成层 —— persist 只复用 DOM，不把元素摘出快照；
  //      不显式命名的话，root 位移会把页头渲染两份。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      // 在过渡进行中读 ::view-transition-*(root) 的 computed 样式
      const readTransition = (action) => `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let snap = null;
    let headCounts = [];
    const t0 = performance.now();
    // 共享元素（列表标题 → 文章标题）在导航前先取名字；导航后该元素
    // 属于新文档，名字要靠这里记住才能读到伪元素。
    const titleEl0 = document.querySelector('.post-row-title');
    const tn = titleEl0 ? getComputedStyle(titleEl0).viewTransitionName : '';
    const xy = (tf) => {
      if (!tf || tf === 'none') return [0, 0];
      const m = tf.match(/matrix\\(([^)]+)\\)/);
      if (!m) return [0, 0];
      const p = m[1].split(',').map(Number);
      return p.length >= 6 ? [p[4], p[5]] : [0, 0];
    };
    // 逐帧扫描峰值位移：首帧动画尚未应用，读数恒为 0,0
    const peak = { rootOld: [0, 0], rootNew: [0, 0], titleOld: [0, 0], titleNew: [0, 0] };
    // 共享元素 morph 的载体是 **group 层**，不是 old/new：
    // group 负责把列表标题的位置/尺寸插值到文章标题。它必须真的在动，
    // 否则标题只是原地闪现，"从哪来到哪去"就没了。
    const groupStates = new Set();
    let groupAnimName = null;
    const groupBox = (tf, w, h) => {
      const m = tf && tf !== 'none' ? tf.match(/matrix\(([^)]+)\)/) : null;
      const p = m ? m[1].split(',').map(Number) : null;
      const tr = p && p.length >= 6 ? p[4] + ',' + p[5] : tf;
      return tr + '|' + w + 'x' + h;
    };
    const keep = (slot, v) => {
      if (Math.abs(v[0]) > Math.abs(peak[slot][0])) peak[slot][0] = v[0];
      if (Math.abs(v[1]) > Math.abs(peak[slot][1])) peak[slot][1] = v[1];
    };
    const tick = () => {
      const dir = document.documentElement.getAttribute('data-astro-transition');
      if (dir) {
        keep('rootOld', xy(getComputedStyle(document.documentElement, '::view-transition-old(root)').transform));
        keep('rootNew', xy(getComputedStyle(document.documentElement, '::view-transition-new(root)').transform));
        if (tn) {
          keep('titleOld', xy(getComputedStyle(document.documentElement, '::view-transition-old(' + tn + ')').transform));
          keep('titleNew', xy(getComputedStyle(document.documentElement, '::view-transition-new(' + tn + ')').transform));
          const gcs = getComputedStyle(document.documentElement, '::view-transition-group(' + tn + ')');
          if (gcs.animationName && gcs.animationName !== 'none') groupAnimName = gcs.animationName;
          groupStates.add(groupBox(gcs.transform, Math.round(parseFloat(gcs.width)), Math.round(parseFloat(gcs.height))));
        }
        headCounts.push(document.querySelectorAll('.site-header').length);
        if (!snap) {
          const read = (sel) => {
            const cs = getComputedStyle(document.documentElement, sel);
            return {
              name: cs.animationName,
              dur: cs.animationDuration,
              ease: cs.animationTimingFunction,
            };
          };
          const rootCs = getComputedStyle(document.documentElement);
          snap = {
            dir,
            old: read('::view-transition-old(root)'),
            next: read('::view-transition-new(root)'),
            shift: rootCs.getPropertyValue('--vt-shift').trim(),
            headOldAnim: getComputedStyle(
              document.documentElement,
              '::view-transition-old(site-header)',
            ).animationName,
            titleName: tn,
            titleOldAnim: tn
              ? getComputedStyle(document.documentElement, '::view-transition-old(' + tn + ')').animationName
              : null,
          };
        }
      }
      if (performance.now() - t0 < 1200) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    ${action}
    await sleep(1400);
    if (snap) {
      snap.maxHeads = headCounts.length ? Math.max(...headCounts) : 0;
      snap.rootOldPeak = peak.rootOld;
      snap.rootNewPeak = peak.rootNew;
      snap.titleOldPeak = peak.titleOld;
      snap.titleNewPeak = peak.titleNew;
      snap.groupAnimName = groupAnimName;
      snap.groupStates = groupStates.size;
    }
    return snap;
  })()`;

      const fwd = await evaluate(
        cdp,
        readTransition(`document.querySelector('.post-row a').click();`),
      );
      check(
        `${label}: 前进过渡有方向信息`,
        fwd && fwd.dir === 'forward',
        fwd ? fwd.dir : '(null)',
      );
      check(
        `${label}: 前进用 forward 关键帧`,
        !!fwd &&
          fwd.old.name === 'vt-out-forward' &&
          fwd.next.name === 'vt-in-forward',
        fwd ? `${fwd.old.name} / ${fwd.next.name}` : '(null)',
      );

      // 判据 1：旧层在时间上先让位（时长不等才不会两层同时半透明）
      const outMs = fwd ? parseFloat(fwd.old.dur) : 0;
      const inMs = fwd ? parseFloat(fwd.next.dur) : 0;
      check(
        `${label}: 旧层让位快于新层进入`,
        outMs > 0 && inMs > 0 && outMs < inMs,
        `out ${outMs}s < in ${inMs}s`,
      );

      // 判据 2：出场曲线从静止起步。cubic-bezier(x1,y1,x2,y2) 的 y1 即起始斜率，
      // 必须为 0 —— 否则就是 ease-out 型的"突然启动"，也就是"生硬"。
      const outEase = fwd ? String(fwd.old.ease) : '';
      const y1m = outEase.match(/cubic-bezier\(\s*[-\d.]+\s*,\s*([-\d.]+)/);
      check(
        `${label}: 出场从静止起步（不生硬）`,
        !!y1m && parseFloat(y1m[1]) === 0,
        outEase || '(none)',
      );

      // 判据 3：位移足够大，重叠期两层在空间上分开
      const shift = fwd ? parseFloat(fwd.shift) : NaN;
      check(
        `${label}: 位移足以分开两层（防叠影）`,
        Number.isFinite(shift) && shift >= 16,
        `shift ${fwd ? fwd.shift : '(none)'}`,
      );

      // 判据 4：页头独立成层（不在 root 快照里），且过渡中只渲染一份
      check(
        `${label}: 页头独立成层（不在 root 快照里）`,
        !!fwd && fwd.headOldAnim === 'none',
        fwd ? `site-header old layer: ${fwd.headOldAnim}` : '(null)',
      );
      check(
        `${label}: 过渡中页头不重复渲染`,
        !!fwd && fwd.maxHeads === 1,
        fwd ? `header 元素数 ${fwd.maxHeads}` : '(null)',
      );

      // 判据 5：具名标题层（列表标题 → 文章标题）必须与页面同向同量移动。
      // 这一层会被**抽离** root 快照，默认拿到 Astro 内建的
      // astroFadeOut/astroFadeIn —— 纯淡化、零位移，于是"页面在动、文字不动"。
      // 这正是用户报的"字体移动方向与页面切换不一致"。
      check(
        `${label}: 标题文字不再只做淡化`,
        !!fwd && !!fwd.titleOldAnim && !/Fade/i.test(fwd.titleOldAnim),
        fwd ? `title layer: ${fwd.titleOldAnim || '(none)'}` : '(null)',
      );
      check(
        `${label}: 标题文字与页面同向同量`,
        !!fwd &&
          fwd.titleOldPeak[0] === fwd.rootOldPeak[0] &&
          fwd.titleOldPeak[1] === fwd.rootOldPeak[1] &&
          fwd.titleNewPeak[0] === fwd.rootNewPeak[0] &&
          fwd.titleNewPeak[1] === fwd.rootNewPeak[1] &&
          fwd.titleNewPeak[1] !== 0,
        fwd
          ? `title old=${fwd.titleOldPeak} new=${fwd.titleNewPeak} | root old=${fwd.rootOldPeak} new=${fwd.rootNewPeak}`
          : '(null)',
      );

      // 判据 6：共享元素必须真的**飞**（group 层的 morph 不能被关掉）。
      // 这是一条曾经失守的判据：T-19 给具名元素加 transition:animate="none"
      // 省重复 CSS 时，Astro 连带输出了
      //   @layer astro { ::view-transition-group(<name>) { animation: none } }
      // 而 group 层正是"列表标题 → 文章标题"位置/尺寸插值的唯一载体。
      // 被关掉后标题直接原地闪现（实测 group 状态数 22 → 2、动画名 → none），
      // 而当时 205 条断言全绿 —— 因为没有任何一条读过 group 层。
      // 采样的是**实际计算值**而不是"有没有那条声明"，所以不会随实现方式改变而失效。
      check(
        `${label}: 共享元素真的在飞（group 层有 morph 动画）`,
        !!fwd && !!fwd.groupAnimName && !/^none$/i.test(fwd.groupAnimName),
        fwd ? `group anim: ${fwd.groupAnimName || '(none)'}` : '(null)',
      );
      check(
        `${label}: 共享元素逐帧插值（位置/尺寸在变化，非原地闪现）`,
        !!fwd && fwd.groupStates >= 5,
        fwd ? `group 状态数 ${fwd.groupStates}` : '(null)',
      );

      await evaluate(cdp, `new Promise((r) => setTimeout(r, 400))`);
      const back = await evaluate(cdp, readTransition(`history.back();`));
      check(
        `${label}: 后退过渡有方向信息`,
        back && back.dir === 'back',
        back ? back.dir : '(null)',
      );
      check(
        `${label}: 后退用 back 关键帧`,
        !!back &&
          back.old.name === 'vt-out-back' &&
          back.next.name === 'vt-in-back',
        back ? `${back.old.name} / ${back.next.name}` : '(null)',
      );
      check(
        `${label}: 后退同样从静止起步`,
        !!back &&
          (() => {
            const m = String(back.old.ease).match(
              /cubic-bezier\(\s*[-\d.]+\s*,\s*([-\d.]+)/,
            );
            return !!m && parseFloat(m[1]) === 0;
          })(),
        back ? String(back.old.ease) : '(null)',
      );

      // 页头是 transition:persist 的：导航后节点应被复用（搜索框内容与焦点得以保留）
      await evaluate(cdp, `new Promise((r) => setTimeout(r, 500))`);
      const persist = await evaluate(
        cdp,
        `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const first = document.querySelector('.site-header');
      if (!first) return { reused: false, skip: true };
      first.dataset.probe = 'kept';
      const link = document.querySelector('.post-row a') || document.querySelector('a[href*="/posts/"]');
      if (!link) return { reused: false, skip: true };
      link.click();
      await sleep(700);
      const after = document.querySelector('.site-header');
      return {
        reused: !!after && after.dataset.probe === 'kept',
        skip: false,
        count: document.querySelectorAll('.site-header').length,
      };
    })()`,
      );
      check(
        `${label}: 页头跨导航复用（persist）`,
        !!(persist && persist.reused),
        persist && persist.skip ? '(跳过)' : persist ? '节点已复用' : '(null)',
      );
    },
    '页面切换动画',
  );

  // ---- 左右翻阅：轴向与「哪来哪去」----
  // 这三类控件是横向翻阅（翻页、更早/更新的文章、页码），此前套用的是
  // 纵向动画：点左右两边的控件，画面却上下动。更隐蔽的是「字体与页面
  // 方向不一致」—— 具名标题层默认拿到 Astro 内建的 astroFadeOut/FadeIn
  // （纯淡化、零位移），页面在动而文字不动。二者都不会让页面切换失败，
  // 只会静默变差，所以必须断言。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      // 采样一次横向翻阅：读到首帧位移、方向属性与具名层动画名
      const sampleAxis = (sel, nav) => `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const xy = (tf) => {
      if (!tf || tf === 'none') return [0, 0];
      const m = tf.match(/matrix\\(([^)]+)\\)/);
      if (!m) return [0, 0];
      const p = m[1].split(',').map(Number);
      return p.length >= 6 ? [p[4], p[5]] : [0, 0];
    };
    const titleEl = document.querySelector('.post-row-title, .post-title');
    const tn = titleEl ? getComputedStyle(titleEl).viewTransitionName : '';
    let snap = null;
    const t0 = performance.now();
    const el = document.querySelector(${JSON.stringify('__SEL__')}.replace('__SEL__', ${JSON.stringify(sel)}));
    if (!el) return { error: 'no element' };
    const before = { path: location.pathname, scroll: window.scrollY };
    // 位移不能在"第一帧"读：那一刻伪元素的动画尚未被应用，
    // computed transform 还是 none（恒为 0,0）。必须逐帧扫描，
    // 取达到过的**最大位移绝对值**作为方向证据（保留符号）。
    const peak = { old: [0, 0], new: [0, 0], titleOld: [0, 0], titleNew: [0, 0] };
    const keep = (slot, v) => {
      if (!v) return;
      if (Math.abs(v[0]) > Math.abs(peak[slot][0])) peak[slot][0] = v[0];
      if (Math.abs(v[1]) > Math.abs(peak[slot][1])) peak[slot][1] = v[1];
    };
    if (${JSON.stringify(nav)} === 'back') history.back(); else el.click();
    return await new Promise((resolve) => {
      function tick() {
        {
          keep('old', xy(getComputedStyle(document.documentElement, '::view-transition-old(root)').transform));
          keep('new', xy(getComputedStyle(document.documentElement, '::view-transition-new(root)').transform));
          if (tn) {
            keep('titleOld', xy(getComputedStyle(document.documentElement, '::view-transition-old(' + tn + ')').transform));
            keep('titleNew', xy(getComputedStyle(document.documentElement, '::view-transition-new(' + tn + ')').transform));
          }
        }
        if (document.documentElement.getAttribute('data-astro-transition') && !snap) {
          const read = (s) => { const cs = getComputedStyle(document.documentElement, s); return { name: cs.animationName, dur: cs.animationDuration }; };
          const ro = getComputedStyle(document.documentElement, '::view-transition-old(root)');
          const rn = getComputedStyle(document.documentElement, '::view-transition-new(root)');
          const to = tn ? getComputedStyle(document.documentElement, '::view-transition-old(' + tn + ')') : null;
          const tnew = tn ? getComputedStyle(document.documentElement, '::view-transition-new(' + tn + ')') : null;
          snap = {
            axis: document.documentElement.getAttribute('data-vt-axis'),
            backFlag: document.documentElement.hasAttribute('data-vt-back'),
            dir: document.documentElement.getAttribute('data-astro-transition'),
            rootOld: read('::view-transition-old(root)'),
            rootNew: read('::view-transition-new(root)'),
            titleName: tn,
            titleOldName: to ? to.animationName : null,
            titleNewName: tnew ? tnew.animationName : null,
          };
        }
        if (performance.now() - t0 > 1100) {
          snap = Object.assign(snap || {}, {
            oldStart: peak.old,
            newStart: peak.new,
            titleOldStart: peak.titleOld,
            titleNewStart: peak.titleNew,
          });
          resolve({ snap, before });
          return;
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  })()`;

      // A) 点「下一页 →」（右侧控件）→ 内容向左走，新页自右入
      const next = await evaluate(
        cdp,
        sampleAxis('[data-dir="next"]', 'click'),
      );
      const ns = next && next.snap;
      check(
        `${label}: 翻页走横向轴`,
        !!ns && ns.axis === 'x',
        ns ? `data-vt-axis=${ns.axis}` : '(null)',
      );
      check(
        `${label}: 点右侧控件 → 内容向左走（新页自右入）`,
        !!ns &&
          ns.oldStart[1] === 0 &&
          ns.newStart[0] > 0 &&
          ns.newStart[1] === 0,
        ns ? `oldStart=${ns.oldStart} newStart=${ns.newStart}` : '(null)',
      );

      await evaluate(cdp, `new Promise((r) => setTimeout(r, 900))`);
      // B) 点「← 上一页」（左侧控件）→ 必须与 A 精确镜像
      const prev = await evaluate(
        cdp,
        sampleAxis('[data-dir="prev"]', 'click'),
      );
      const ps = prev && prev.snap;
      check(
        `${label}: 上一页标记为后退语义`,
        !!ps && ps.backFlag === true,
        ps ? `data-vt-back=${ps.backFlag}` : '(null)',
      );
      check(
        `${label}: 上一页走 back 键帧`,
        !!ps &&
          ps.rootOld.name === 'vt-out-back' &&
          ps.rootNew.name === 'vt-in-back',
        ps ? `${ps.rootOld.name} / ${ps.rootNew.name}` : '(null)',
      );
      check(
        `${label}: 上一页是下一页的精确镜像（哪来哪去）`,
        !!ns &&
          !!ps &&
          ps.newStart[0] === -ns.newStart[0] &&
          ps.newStart[0] < 0,
        ns && ps
          ? `next newStart.x=${ns.newStart[0]} vs prev newStart.x=${ps.newStart[0]}`
          : '(null)',
      );

      // 翻页前后是**不同文章**，所以没有"共享元素飞行"；但旧文档的标题层
      // 仍会作为 old-only 图层退场 —— 它同样必须**跟着页面横向走**，
      // 不能自己纵向飘。这正是"字体移动方向与页面不一致"的横向版本。
      // （"共享元素同向同量"的断言放在「页面切换动画」块的 列表→文章 处，
      //   那里才有真正的同名元素对。）
      check(
        `${label}: 翻页时旧标题层也走横向（不纵向飘）`,
        !!ns &&
          !!ns.titleOldStart &&
          ns.titleOldStart[1] === 0 &&
          Math.abs(ns.titleOldStart[0]) > 0,
        ns
          ? `titleOld peak=${ns.titleOldStart}（root old peak=${ns.oldStart}）`
          : '(null)',
      );

      // D) 浏览器返回键（无被点击元素）也要保持横向
      await evaluate(cdp, `new Promise((r) => setTimeout(r, 900))`);
      const bback = await evaluate(
        cdp,
        sampleAxis('[data-dir="prev"]', 'back'),
      );
      const bs = bback && bback.snap;
      check(
        `${label}: 浏览器返回键仍保持横向`,
        !!bs && bs.axis === 'x' && bs.backFlag === true,
        bs ? `axis=${bs.axis} back=${bs.backFlag}` : '(null)',
      );
    },
    '左右翻阅动画',
  );

  // ---- 文章页底部：更新的文章（左）/ 更早的文章（右）----
  // 与翻页同理：它们是左右翻阅，必须互为镜像。
  await runPage(
    `${BASE}/posts/why-i-write/`,
    async (cdp, label) => {
      const sampleNav = (sel) => `(async () => {
    const xy = (tf) => {
      if (!tf || tf === 'none') return [0, 0];
      const m = tf.match(/matrix\\(([^)]+)\\)/);
      if (!m) return [0, 0];
      const p = m[1].split(',').map(Number);
      return p.length >= 6 ? [p[4], p[5]] : [0, 0];
    };
    const peak = { old: [0, 0], nu: [0, 0] };
    const keep = (s, v) => {
      if (Math.abs(v[0]) > Math.abs(peak[s][0])) peak[s][0] = v[0];
      if (Math.abs(v[1]) > Math.abs(peak[s][1])) peak[s][1] = v[1];
    };
    const t0 = performance.now();
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return { error: 'no el' };
    const dirAttr = el.getAttribute('data-vt-dir');
    el.click();
    return await new Promise((resolve) => {
      let snap = null;
      function tick() {
        keep('old', xy(getComputedStyle(document.documentElement, '::view-transition-old(root)').transform));
        keep('nu', xy(getComputedStyle(document.documentElement, '::view-transition-new(root)').transform));
        if (document.documentElement.hasAttribute('data-astro-transition') && !snap) {
          snap = {
            dirAttr,
            axis: document.documentElement.getAttribute('data-vt-axis'),
            back: document.documentElement.hasAttribute('data-vt-back'),
          };
        }
        if (performance.now() - t0 > 1100) { resolve({ snap, peak }); return; }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  })()`;

      const newer = await evaluate(cdp, sampleNav('.post-nav-link.newer'));
      await evaluate(cdp, `new Promise((r) => setTimeout(r, 900))`);
      const older = await evaluate(cdp, sampleNav('.post-nav-link.older'));

      check(
        `${label}: 更新的文章走横向后退`,
        !!(newer && newer.snap) &&
          newer.snap.axis === 'x' &&
          newer.snap.back === true,
        newer && newer.snap
          ? `axis=${newer.snap.axis} back=${newer.snap.back}`
          : '(null)',
      );
      check(
        `${label}: 更早的文章走横向前进`,
        !!(older && older.snap) &&
          older.snap.axis === 'x' &&
          older.snap.back === false,
        older && older.snap
          ? `axis=${older.snap.axis} back=${older.snap.back}`
          : '(null)',
      );
      check(
        `${label}: 更新的/更早的文章互为镜像（哪来哪去）`,
        !!(newer && newer.peak) &&
          !!(older && older.peak) &&
          newer.peak.nu[0] === -older.peak.nu[0] &&
          newer.peak.nu[0] < 0,
        newer && older
          ? `更新的 newPeak.x=${newer.peak.nu[0]} vs 更早的 newPeak.x=${older.peak.nu[0]}`
          : '(null)',
      );
    },
    '文章前后导航动画',
  );

  // ---- 页头不透明：搜索框不能被页面文字"盖住" ----
  // 起因：页头曾写成「92% 半透明 + backdrop-filter 毛玻璃」，但构建器按
  // 「同一属性的重复声明」只保留了后写的 -webkit-backdrop-filter，而 Chrome
  // 不认这个前缀别名（CSS.supports 为 false）—— 于是页头半透明且没有任何模糊。
  // 后果是滚动时正文直接透过页头，压在搜索框上，看起来像"搜索框颜色被盖住"。
  //
  // 这类缺陷**不会让任何功能失败**，只是看着脏，所以必须用断言钉住：
  // 页头底色必须完全不透明（alpha = 1 且不是 color(srgb …/ 0.92) 这种形式）。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const info = await evaluate(
        cdp,
        `(() => {
        const h = document.querySelector('.site-header');
        if (!h) return { error: 'no header' };
        const bg = getComputedStyle(h).backgroundColor;
        const bf = getComputedStyle(h).backdropFilter;
        // 把 rgb()/rgba()/color(srgb ...) 里的 alpha 抠出来
        let alpha = 1;
        const rgba = bg.match(/rgba?\\([^)]*?([\\d.]+)\\)\\s*$/);
        const slash = bg.match(/\\/\\s*([\\d.]+)\\s*\\)/);
        if (slash) alpha = parseFloat(slash[1]);
        else if (/^rgba/.test(bg) && rgba) alpha = parseFloat(rgba[1]);
        return { bg, alpha, bf };
      })()`,
      );
      check(
        `${label}: 页头底色不透明（搜索框不被正文透过）`,
        !!info &&
          !info.error &&
          typeof info.alpha === 'number' &&
          info.alpha >= 1,
        info && !info.error
          ? `background=${info.bg} alpha=${info.alpha}`
          : '(null)',
      );
      // 顺带钉住"不要依赖 backdrop-filter"：它在这个构建里拿不到标准属性
      check(
        `${label}: 页头不依赖 backdrop-filter 维持可读性`,
        !!info && !info.error && (info.bf === 'none' || info.alpha >= 1),
        info && !info.error
          ? `backdropFilter=${info.bf} alpha=${info.alpha}`
          : '(null)',
      );
    },
    '页头可读性',
  );

  // ---- 页头搜索框：保留打开动画，只把"未打开时的底色"钉住 ----
  // 起因：原本未打开时 background: transparent，聚焦才变成 --surface 纸面。
  // 用户反馈"打开前后颜色不一致"。实测两态：
  //   未打开  background: rgba(0, 0, 0, 0)     宽 180px，仅下边 1px --line
  //   聚焦    background: rgb(251, 248, 241)   宽 240px，四边 1px 朱砂 + 光晕
  // 唯一改动：未打开时也取 --surface —— 底色两态同值，开合不再跳色。
  //
  // **判据必须跟着改**：这里不能再断言"两态尺寸相同"。
  // 180 → 240px 的延展正是要保留的动画；曾经为了"不抽动"把它钉死，
  // 结果把打开时唯一的动感也抹掉了 —— 那是治错了病。
  // 真正该守的是「点开时页头**其余部分**不跟着动」，所以改为测量
  // 刊头 / 导航 / 主题按钮在开合两态的位置。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const readState = () => `(() => {
      const i = document.querySelector('.header-search-input');
      if (!i) return { error: 'no input' };
      const cs = getComputedStyle(i);
      const r = i.getBoundingClientRect();
      const probe = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { left: Math.round(b.left), right: Math.round(b.right) };
      };
      return {
        bg: cs.backgroundColor,
        topW: cs.borderTopWidth,
        botW: cs.borderBottomWidth,
        leftW: cs.borderLeftWidth,
        rightW: cs.borderRightWidth,
        topColor: cs.borderTopColor,
        botColor: cs.borderBottomColor,
        leftColor: cs.borderLeftColor,
        rightColor: cs.borderRightColor,
        width: Math.round(r.width),
        height: Math.round(r.height),
        left: Math.round(r.left),
        right: Math.round(r.right),
        wordmark: probe('.wordmark'),
        nav: probe('.site-nav'),
        toggle: probe('.theme-toggle'),
        popover: probe('.search-popover'),
      };
    })()`;
      const closed = await evaluate(cdp, readState());
      await evaluate(
        cdp,
        "document.querySelector('.header-search-input').focus(); true",
      );
      await sleep(500);
      const focused = await evaluate(cdp, readState());
      await evaluate(
        cdp,
        "document.querySelector('.header-search-input').blur(); true",
      );
      await sleep(400);

      const ok = closed && focused && !closed.error && !focused.error;
      const visible = (c) => {
        if (!c || typeof c !== 'string') return false;
        if (/^transparent$/.test(c)) return false;
        const slash = c.match(/\/\s*([\d.]+)\s*\)/);
        if (slash) return parseFloat(slash[1]) > 0;
        const rgba = c.match(/^rgba\([^)]*?,\s*([\d.]+)\)$/);
        if (rgba) return parseFloat(rgba[1]) > 0;
        return /^rgb\(/.test(c) || /^color\(/.test(c);
      };
      // "实色"直接用 visible 判定：它同时覆盖 rgb() 与 rgba()/color() 两种序列表述。
      // 不要另写一个只查斜杠 alpha 的正则 —— Chrome 对旧值报的是
      // rgba(0, 0, 0, 0)（逗号形式，没有斜杠），只查斜杠会把它误判成实色。
      const solid = visible;

      // ① 用户报的那个问题本身：底色开合两态必须同值，且未打开时已是实色。
      //    只查"两态相等"不够 —— 两态都是 transparent 也相等，所以再查实色。
      check(
        `${label}: 搜索框底色打开前后一致`,
        ok && closed.bg === focused.bg,
        ok ? `closed=${closed.bg} focused=${focused.bg}` : '(null)',
      );
      check(
        `${label}: 未打开时底色已是纸面（不是 transparent）`,
        ok && solid(closed.bg),
        ok ? `closed=${closed.bg}` : '(null)',
      );

      // ② 打开动画必须还在：宽度要真的延展，且高度不变。
      //    否则等于把动效删了 —— 而这正是本次要恢复的东西。
      check(
        `${label}: 打开时有宽度延展动画`,
        ok &&
          focused.width - closed.width >= 40 &&
          closed.height === focused.height,
        ok ? `closed=${closed.width}px focused=${focused.width}px` : '(null)',
      );

      // ②b 输入框与结果面板必须等宽、右缘同一条竖线。
      //     起因：输入框 240px 顶着 460px 面板，右缘对齐却向左突出 220px，
      //     读起来像"窄框顶上盖了块宽板"。宽度现由 --search-w 一处产出，
      //     这里守的是"一处产出"这个事实 —— 两边同时改大改小都仍然通过，
      //     只有两边写死成不同数字才会红。
      const popW = focused.popover
        ? focused.popover.right - focused.popover.left
        : null;
      check(
        `${label}: 结果面板与输入框等宽`,
        ok && popW !== null && popW === focused.width,
        ok ? `输入框=${focused.width}px 面板=${popW}px` : '(null)',
      );
      check(
        `${label}: 结果面板右缘与输入框对齐`,
        ok &&
          focused.popover !== null &&
          focused.popover.right === focused.right,
        ok
          ? `输入框右缘=${focused.right} 面板右缘=${focused.popover?.right}`
          : '(null)',
      );

      // ③ 真正的"不抽动"判据：页头其余部分在开合两态不得位移。
      //    搜索框右对齐、向**左**延展，所以左邻（导航）与右邻（主题按钮）
      //    都必须纹丝不动 —— 这才是"不抽动"该测的东西。
      const still =
        ok &&
        closed.wordmark &&
        focused.wordmark &&
        closed.nav &&
        focused.nav &&
        closed.toggle &&
        focused.toggle &&
        closed.wordmark.left === focused.wordmark.left &&
        closed.nav.left === focused.nav.left &&
        closed.nav.right === focused.nav.right &&
        closed.toggle.left === focused.toggle.left &&
        closed.toggle.right === focused.toggle.right;
      check(
        `${label}: 点开时页头其余部分不位移`,
        still,
        ok
          ? `nav ${closed.nav?.left}→${focused.nav?.left} · 主题 ${closed.toggle?.right}→${focused.toggle?.right} · 刊头 ${closed.wordmark?.left}→${focused.wordmark?.left}`
          : '(null)',
      );

      // ④ 未打开时仍有"存在感"：下边线可见。盒子感由下划线 + 纸面底共同给出。
      check(
        `${label}: 未打开时下边线可见`,
        ok && visible(closed.botColor) && parseFloat(closed.botW) > 0,
        ok ? `bottom=${closed.botColor} w=${closed.botW}` : '(null)',
      );

      // ⑤ 反向确认"聚焦确实有反馈"：不能奖励一个死掉的焦点态。
      //    要求四边同时点亮（未打开时只有下边有色）。
      check(
        `${label}: 聚焦点亮四边（线色变化）`,
        ok &&
          closed.topColor !== focused.topColor &&
          visible(focused.topColor) &&
          visible(focused.leftColor) &&
          visible(focused.rightColor),
        ok ? `top ${closed.topColor} → ${focused.topColor}` : '(null)',
      );
    },
    '搜索框开合一致',
  );

  // ---- 页头搜索宽度分档：窄视口不能把导航挤扁 ----
  // 起因：面板与输入框共用 --search-w（460px）。页头是 flex，输入框越宽，
  // 夹在刊头与动作区之间的 .site-nav 越窄 —— 700px 宽时只剩 154px 空隙。
  // 这里在四个宽度上量"导航右缘 → 动作区左缘"的空隙，要求始终 >= 90px
  // （导航文字本身 114px，空隙再小就贴上了），并顺带确认输入框仍是
  // "未聚焦一半、聚焦满宽"，即降档没有把延展动画抹掉。
  for (const w of [1024, 900, 820, 768, 700]) {
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        const read = () => `(() => {
        const q = (s) => document.querySelector(s);
        const inp = q('.header-search-input');
        if (!inp) return { error: 'no input' };
        const r = inp.getBoundingClientRect();
        const nav = q('.site-nav').getBoundingClientRect();
        const act = q('.header-actions').getBoundingClientRect();
        return {
          idleW: Math.round(r.width),
          gap: Math.round(act.left - nav.right),
          varW: parseInt(getComputedStyle(q('.header-search')).getPropertyValue('--search-w'), 10),
        };
      })()`;
        const idle = await evaluate(cdp, read());
        await evaluate(
          cdp,
          "document.querySelector('.header-search-input').focus(); true",
        );
        await sleep(500);
        const focused = await evaluate(cdp, read());
        await evaluate(
          cdp,
          "document.querySelector('.header-search-input').blur(); true",
        );
        await sleep(300);

        const ok = idle && focused && !idle.error && !focused.error;
        check(
          `${label}: 导航与搜索之间留出空隙`,
          ok && idle.gap >= 90,
          ok ? `空隙=${idle.gap}px（--search-w=${idle.varW}px）` : '(null)',
        );
        check(
          `${label}: 聚焦仍延展到 --search-w`,
          ok && focused.idleW === focused.varW && idle.idleW * 2 === idle.varW,
          ok
            ? `未聚焦=${idle.idleW}px 聚焦=${focused.idleW}px 满宽=${idle.varW}px`
            : '(null)',
        );
      },
      `${w}px 搜索档位`,
      { width: w, height: 900 },
    );
  }

  // ---- 关于页：题头与正文必须共用同一条左边缘 ----
  // 起因：about.astro 把两个**各自居中**的盒子上下叠放：
  //   .page-head  max-width: 58rem（--container-wide）
  //   .prose      max-width: 34rem（--measure）
  // 二者都 margin:0 auto，于是各自在视口里居中。实测 1440px 下
  // 标题左边缘 271px、正文左边缘 463px —— 错位 192px，看着像两段无关的内容。
  await runPage(
    `${BASE}/about/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
        const h = document.querySelector('.page-head h1');
        const p = document.querySelector('.prose > p');
        if (!h || !p) return { error: 'missing', hasH: !!h, hasP: !!p };
        const rh = h.getBoundingClientRect();
        const rp = p.getBoundingClientRect();
        return {
          delta: +(rp.left - rh.left).toFixed(1),
          hLeft: +rh.left.toFixed(1),
          pLeft: +rp.left.toFixed(1),
          hRight: +rh.right.toFixed(1),
          pRight: +rp.right.toFixed(1),
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      })()`,
      );
      check(
        `${label}: 标题与正文左边缘对齐`,
        !!r && !r.error && Math.abs(r.delta) <= 2,
        r && !r.error
          ? `h1.left=${r.hLeft} p.left=${r.pLeft} delta=${r.delta}`
          : JSON.stringify(r),
      );
      check(
        `${label}: 标题与正文右边缘对齐`,
        !!r && !r.error && Math.abs(r.hRight - r.pRight) <= 2,
        r && !r.error ? `h1.right=${r.hRight} p.right=${r.pRight}` : '(null)',
      );
      check(
        `${label}: 无横向溢出`,
        !!r && !r.error && !r.overflow,
        String(r && r.overflow),
      );
    },
    '关于页版式',
  );

  // ---- 首页收尾行：居中、上下留白一致 ----
  // 起因：colophon 原来是左对齐、上内边距 32px / 下 64px，整句贴在左边缘，
  // 上下也不对称，读起来像「没写完」。它是全页最后一句，居中有收束感。
  // 守两件事，不守像素值：文字行心 ≈ 容器行心（真居中）、上下内边距相等。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
        const p = document.querySelector('.colophon');
        if (!p) return { error: 'missing' };
        const cs = getComputedStyle(p);
        const rect = p.getBoundingClientRect();
        const rg = document.createRange();
        rg.selectNodeContents(p);
        const rects = [...rg.getClientRects()].filter((x) => x.width > 0);
        if (rects.length === 0) return { error: 'no-text' };
        const minL = Math.min(...rects.map((x) => x.left));
        const maxR = Math.max(...rects.map((x) => x.right));
        const textMid = (minL + maxR) / 2;
        const boxMid = rect.left + rect.width / 2;
        return {
          textAlign: cs.textAlign,
          midDelta: +(textMid - boxMid).toFixed(1),
          padTop: parseFloat(cs.paddingTop),
          padBottom: parseFloat(cs.paddingBottom),
          textLeft: +minL.toFixed(1),
          textRight: +maxR.toFixed(1),
          boxLeft: +rect.left.toFixed(1),
          boxRight: +rect.right.toFixed(1),
        };
      })()`,
      );
      check(
        `${label}: 收尾行居中`,
        !!r &&
          !r.error &&
          r.textAlign === 'center' &&
          Math.abs(r.midDelta) <= 2,
        r && !r.error
          ? `text-align=${r.textAlign} 行心偏差=${r.midDelta}px（文字 ${r.textLeft}~${r.textRight} / 容器 ${r.boxLeft}~${r.boxRight}）`
          : JSON.stringify(r),
      );
      check(
        `${label}: 收尾行上下留白一致`,
        !!r && !r.error && Math.abs(r.padTop - r.padBottom) <= 1,
        r && !r.error ? `上=${r.padTop}px 下=${r.padBottom}px` : '(null)',
      );
    },
    '首页收尾行',
  );

  // ---- 文章页收尾行：「← 返回首页」居中、上下留白相等 ----
  // 起因：这一行是全文最后一句，原本是整宽 block + 左对齐——墨迹贴死栏左缘
  // （右侧空出 477px），上方只隔 15px（紧贴修订行）、下方却是 67px，
  // 既没居中也不对称。它是文章的收束点，要和首页 colophon 用同一套语言。
  // 守三件事，不守像素：文字墨迹的中点 ≈ 版心中点、上下净空 ≈ 相等、
  // 窄屏不因居中而挤出横向滚动条。
  // 上下净空的基准取 --space-16（文章列的下内边距），不写死 64px：
  // 一旦 --space-16 改动，这条断言会跟着一起提醒。
  // 居中在四档宽度都要成立：窄屏版心被 --gutter 挤压，是这类"整宽 block
  // 改居中"最容易翻车的地方，所以逐档跑而不是只在 1440 上过一遍。
  for (const width of [390, 768, 1280, 1440])
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
        const f = document.querySelector('.post-footer');
        const back = f && f.querySelector('.back');
        if (!back) return { error: 'missing' };
        const rg = document.createRange();
        rg.selectNodeContents(back);
        const rects = [...rg.getClientRects()].filter((x) => x.width > 0);
        if (rects.length === 0) return { error: 'no-text' };
        const inkL = Math.min(...rects.map((x) => x.left));
        const inkR = Math.max(...rects.map((x) => x.right));
        const inkTop = Math.min(...rects.map((x) => x.top));
        const inkBottom = Math.max(...rects.map((x) => x.bottom));
        const box = f.getBoundingClientRect();
        // 上一个可见兄弟（修订行）的底边 = 上方净空的起点；
        // 文章列的下内边距底边 = 下方净空的终点。两边都以"墨迹"计，
        // 因为行盒的上下还留着半行 leading，用它算会凭空多出 2~3px。
        const sibs = [...f.children].filter((el) => getComputedStyle(el).display !== 'none');
        const prev = sibs[sibs.length - 2];
        const padBottom = parseFloat(getComputedStyle(document.querySelector('article')).paddingBottom);
        const inkMid = (inkL + inkR) / 2;
        const boxMid = box.left + box.width / 2;
        return {
          textAlign: getComputedStyle(back).textAlign,
          midDelta: +(inkMid - boxMid).toFixed(1),
          // 上：修订行底边 → 墨迹；下：墨迹 → (footer 底边 + 文章列下内边距)
          gapAbove: prev ? +(inkTop - prev.getBoundingClientRect().bottom).toFixed(1) : null,
          gapBelow: +(box.bottom + padBottom - inkBottom).toFixed(1),
          expected: padBottom,
          boxLeft: +box.left.toFixed(1),
          boxRight: +box.right.toFixed(1),
          inkLeft: +inkL.toFixed(1),
          inkRight: +inkR.toFixed(1),
          viewport: innerWidth,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })()`,
        );
        check(
          `${label}: 收尾行居中`,
          !!r &&
            !r.error &&
            r.textAlign === 'center' &&
            Math.abs(r.midDelta) <= 2,
          r && !r.error
            ? `text-align=${r.textAlign} 行心偏差=${r.midDelta}px（墨迹 ${r.inkLeft}~${r.inkRight} / 版心 ${r.boxLeft}~${r.boxRight}）`
            : JSON.stringify(r),
        );
        check(
          `${label}: 收尾行上下留白相等`,
          !!r &&
            !r.error &&
            r.gapAbove !== null &&
            Math.abs(r.gapAbove - r.gapBelow) <= 2,
          r && !r.error
            ? `上=${r.gapAbove}px 下=${r.gapBelow}px（下方基准 ${r.expected}px）`
            : '(null)',
        );
        check(
          `${label}: 收尾行居中不引入横向溢出`,
          !!r && !r.error && !r.overflow,
          r && !r.error
            ? `视口=${r.viewport} overflow=${r.overflow}`
            : '(null)',
        );
      },
      `文章页收尾行 @${width}`,
      { width, height: 900 },
    );

  // ---- 文章页宽屏三列：正文始终居中、目录进右栏、正文两侧留白对称 ----
  // 约定：宽屏加了旁注栏，也不能把正文整体推向左缘。三列结构是
  //   左留白（--toc-col） | 正文（--measure） | 目录（--toc-col）
  // 左右两条旁注列等宽，于是正文中线与视口中线重合，左右留白相等；
  // 目录紧贴正文右缘（列距 --space-12），而不是被推到页边。
  // 断言全部按**令牌解析值**比对，不写死 px —— 改 --measure / --toc-col /
  // --space-12 时断言自动跟随，不会变成一组骗人的魔法数字。
  // 内边距也从计算样式读取。
  const WIDE_POST = '/posts/docs-for-strangers/';
  const cssVarPx = (cdp, name) =>
    evaluate(
      cdp,
      `(() => {
      const p = document.createElement('i');
      p.style.cssText = 'position:absolute;left:-9999px;top:0;width:var(${name})';
      document.body.appendChild(p);
      const w = p.getBoundingClientRect().width;
      p.remove();
      return w;
    })()`,
    );

  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      const measurePx = await cssVarPx(cdp, '--measure');
      const tocColPx = await cssVarPx(cdp, '--toc-col');
      const gapPx = await cssVarPx(cdp, '--space-12');
      const gutterPx = await cssVarPx(cdp, '--gutter');
      const expectedPostW = measurePx + 2 * tocColPx + 2 * gapPx + 2 * gutterPx;
      const r = await evaluate(
        cdp,
        `(() => {
        const box = (el) => {
          const b = el.getBoundingClientRect();
          return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) };
        };
        const post = document.querySelector('.post');
        const prose = document.querySelector('.prose');
        const toc = document.querySelector('.toc-rail');
        const cs = getComputedStyle(post);
        return {
          post: box(post),
          prose: box(prose),
          toc: toc ? box(toc) : null,
          tocPosition: toc ? getComputedStyle(toc).position : 'none',
          display: cs.display,
          postPadLeft: Math.round(parseFloat(cs.paddingLeft)),
          postPadRight: Math.round(parseFloat(cs.paddingRight)),
          cols: cs.gridTemplateColumns.split(' ').map((v) => Math.round(parseFloat(v))),
          cw: document.documentElement.clientWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      })()`,
      );
      check(
        `${label}: 容器按三列 + 两侧内边距展开`,
        r.display === 'grid' && Math.abs(r.post.width - expectedPostW) <= 2,
        `display=${r.display} postW=${r.post.width} 期望 ${Math.round(expectedPostW)}`,
      );
      check(
        `${label}: 正文列仍钉在 --measure（30 字/行护栏）`,
        Math.abs(r.prose.width - measurePx) <= 2,
        `proseW=${r.prose.width} 期望 ${measurePx}`,
      );
      check(
        `${label}: 三列 = 留白 + 正文 + 页边栏`,
        r.cols.length === 3 &&
          Math.abs(r.cols[0] - tocColPx) <= 2 &&
          Math.abs(r.cols[1] - measurePx) <= 2 &&
          Math.abs(r.cols[2] - tocColPx) <= 2,
        `cols=${r.cols.join('px ')}px 期望 ${tocColPx}/${measurePx}/${tocColPx}`,
      );
      check(
        `${label}: 正文整体居中（中线 = 视口中线）`,
        Math.abs((r.prose.left + r.prose.right) / 2 - r.cw / 2) <= 2,
        `prose=${r.prose.left}-${r.prose.right} 中线=${(r.prose.left + r.prose.right) / 2} 视口中线=${r.cw / 2}`,
      );
      check(
        `${label}: 正文左右留白相等`,
        Math.abs(r.prose.left - (r.cw - r.prose.right)) <= 2,
        `左=${r.prose.left} 右=${r.cw - r.prose.right} 视口=${r.cw}`,
      );
      check(
        `${label}: 容器在视口中居中`,
        Math.abs(r.post.left - (r.cw - r.post.right)) <= 2,
        `post=${r.post.left}-${r.post.right} 视口=${r.cw}`,
      );
      check(
        `${label}: 目录进右栏、紧贴正文且不压正文`,
        !!r.toc &&
          r.tocPosition === 'sticky' &&
          Math.abs(r.toc.right - (r.post.right - r.postPadRight)) <= 2 &&
          Math.abs(r.toc.left - r.prose.right - gapPx) <= 2 &&
          Math.abs(r.toc.width - tocColPx) <= 2,
        r.toc
          ? `pos=${r.tocPosition} 间隙=${r.toc.left - r.prose.right} 期望=${gapPx} w=${r.toc.width} 右=${r.toc.right} 栏右=${r.post.right - r.postPadRight}`
          : 'missing',
      );
      check(`${label}: 无横向溢出`, !r.overflow, String(r.overflow));
    },
    '文章页宽屏三列',
  );

  // ---- 宽屏：.post 里所有子块都必须落在正文列 ----
  // 早先这里逐个列了 .post-header / .prose / .related / .post-footer 四块，
  // 白名单漏写一块，那块就静默落进第 1 列（左侧留白列）——浏览器不报错、
  // 不溢出，正文左边凭空多出一块内容。现在 CSS 改成 :not(.toc-rail) 兜底，
  // 本条用探针替身守住它：往 .post 末尾追加一块，它必须和 .prose 同列。
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `
        (() => {
          const post = document.querySelector('.post');
          const prose = document.querySelector('.prose');
          const box = (el) => {
            const b = el.getBoundingClientRect();
            return { left: Math.round(b.left), right: Math.round(b.right) };
          };
          const ghost = document.createElement('div');
          ghost.textContent = 'probe';
          post.appendChild(ghost);
          const inline = document.createElement('i');
          document.querySelector('.post-header').appendChild(inline);
          const out = {
            prose: box(prose),
            ghost: box(ghost),
            ghostCol: getComputedStyle(ghost).gridColumnStart,
            inlineCol: getComputedStyle(inline).gridColumnStart,
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
          ghost.remove();
          inline.remove();
          return out;
        })()
      `,
      );
      check(
        `${label}: 后加的子块落进正文列（不掉进左留白列）`,
        Math.abs(r.ghost.left - r.prose.left) <= 2 &&
          Math.abs(r.ghost.right - r.prose.right) <= 2,
        `probe=${r.ghost.left}-${r.ghost.right} prose=${r.prose.left}-${r.prose.right} grid-column=${r.ghostCol}`,
      );
      // 兜底规则只作用于直接子元素：题头里嵌套的元素不该被拖进第 2 列，
      // 否则将来有人在题头里放一个 flex/grid 排版就会莫名错位。
      check(
        `${label}: 嵌套元素不被直系规则波及`,
        r.inlineCol === 'auto',
        `grid-column=${r.inlineCol}`,
      );
      check(`${label}: 无横向溢出`, !r.overflow, String(r.overflow));
    },
    '文章页宽屏-子块落列',
  );

  // ---- 宽屏：正文列的下限必须是绝对像素，不能跟着字号一起放大 ----
  // 三列若全用 rem，用户把浏览器默认字号调大时三列总和会超出视口，
  // 而 minmax(0, …) 允许正文列被无限压缩：两侧 rem 列刚性、正文列让位，
  // 结果正文塌成一条竖线，既不报错也不溢出，只是静默变得不可读
  // （改版初期实测 1280 视口 / 40px 字号时正文宽 0）。
  // 这里锁两个无障碍里程碑：WCAG 200%（32px）与 300%（48px）。
  // 目录栏可以窄，但不能被挤没 —— 旁注窄了无所谓，正文塌了就不行。
  const MIN_PROSE_PX = 280;
  const MIN_TOC_PX = 100;
  // 只锁绝对下限还不够：正文列被两侧目录列挤扁时仍可能大于 280px。
  // 真正的判据是「让位顺序」—— 字号放大时该先牺牲旁注，正文必须始终明显更宽。
  // 实测 1280 视口：正文列有 px 下限时 fs=32 是 519/239、fs=48 是 474/194；
  // 若退回 minmax(0,…) 则变成 333/333 与 287/287（三列等分，正文塌成旁注宽）。
  const PROSE_TO_TOC_RATIO = 1.5;
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
        const root = document.documentElement;
        const post = document.querySelector('.post');
        const prose = document.querySelector('.prose');
        const toc = document.querySelector('.toc-rail');
        const rows = [];
        for (const fs of [16, 32, 48]) {
          root.style.fontSize = fs + 'px';
          void post.offsetWidth;
          rows.push({
            fs: fs,
            proseW: Math.round(prose.getBoundingClientRect().width),
            tocW: toc ? Math.round(toc.getBoundingClientRect().width) : 0,
            cols: getComputedStyle(post).gridTemplateColumns.split(' ').map(function (v) { return Math.round(parseFloat(v)); }),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          });
        }
        root.style.fontSize = '';
        void post.offsetWidth;
        return { rows: rows };
      })()`,
      );
      const desc = (row) =>
        `fs=${row.fs} 正文=${row.proseW} 目录=${row.tocW} 三列=${row.cols.join('/')}`;
      for (const row of r.rows.filter((x) => x.fs > 16)) {
        check(
          `${label}: ${row.fs}px 字号下正文不被压成竖线、目录不被挤没`,
          row.proseW >= MIN_PROSE_PX &&
            row.tocW >= MIN_TOC_PX &&
            row.proseW >= row.tocW * PROSE_TO_TOC_RATIO,
          `${desc(row)} 下限 正文 ${MIN_PROSE_PX} / 目录 ${MIN_TOC_PX} / 正文≥旁注×${PROSE_TO_TOC_RATIO}`,
        );
      }
      const overflowed = r.rows.filter((row) => row.overflow);
      check(
        `${label}: 放大到 300% 字号仍无横向溢出`,
        overflowed.length === 0,
        overflowed.length ? overflowed.map(desc).join(' | ') : 'ok',
      );
    },
    '文章页宽屏-大字号',
    { width: 1280 },
  );

  // 断点边界：1279px 附近不能出现「目录消失」的缝。
  // 中屏分支必须保持开区间 (min-width:1080px)。如果加 max-width:1279px，
  // DPR≠1 的小数视口（如 1279.5px）会两段都不命中：目录退回 display:none，
  // 而抽屉开关在 ≥1080px 又是隐藏的 —— 目录彻底消失且无法唤出。
  // 自动化边界：CDP 的 setDeviceMetricsOverride 只接受整数宽度，iframe 的
  // 媒体查询宽度也会被取整，1279.5 无法稳定复现；这里锁整数边界 + fixed，
  // 1279.5 / 1079.5 的小数行为由操作文档记录的真实 DPR 1.5 手工验证兜底。
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
        const toc = document.querySelector('.toc-rail');
        const cs = toc ? getComputedStyle(toc) : null;
        return {
          iw: window.innerWidth,
          tocDisplay: cs ? cs.display : 'none',
          tocPosition: cs ? cs.position : 'none',
          postWidth: Math.round(document.querySelector('.post').getBoundingClientRect().width),
        };
      })()`,
      );
      check(
        `${label}: 目录在断点边界不消失且仍是 fixed`,
        r.tocDisplay === 'block' && r.tocPosition === 'fixed',
        `iw=${r.iw} toc=${r.tocDisplay}/${r.tocPosition} postW=${r.postWidth}`,
      );
    },
    '文章页宽屏-断点边界',
    { width: 1279 },
  );

  // 中屏回退：1280px 以下必须回到收窄列 + 视口右侧浮层目录，否则宽屏的
  // 放宽会一路污染到平板。
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      const measurePx = await cssVarPx(cdp, '--measure');
      const r = await evaluate(
        cdp,
        `(() => {
        const post = document.querySelector('.post');
        const toc = document.querySelector('.toc-rail');
        const cs = toc ? getComputedStyle(toc) : null;
        return {
          display: getComputedStyle(post).display,
          postWidth: Math.round(post.getBoundingClientRect().width),
          padding: parseFloat(getComputedStyle(post).paddingLeft) + parseFloat(getComputedStyle(post).paddingRight),
          tocDisplay: cs ? cs.display : 'none',
          tocPosition: cs ? cs.position : 'none',
        };
      })()`,
      );
      check(
        `${label}: 回到收窄列`,
        r.display === 'block' &&
          Math.abs(r.postWidth - (measurePx + r.padding)) <= 2,
        `display=${r.display} postW=${r.postWidth} 期望 ${measurePx + r.padding}（正文 ${measurePx} + 内边距 ${r.padding}）`,
      );
      check(
        `${label}: 目录回到视口右侧浮层`,
        r.tocDisplay === 'block' && r.tocPosition === 'fixed',
        `${r.tocDisplay}/${r.tocPosition}`,
      );
    },
    '文章页宽屏回落-中屏',
    { width: 1200 },
  );

  // 窄屏：抽屉行为不能因为宽屏改版而回归
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
        const toc = document.querySelector('.toc-rail');
        const toggle = document.querySelector('.toc-toggle');
        const cs = toc ? getComputedStyle(toc) : null;
        return {
          toggleDisplay: toggle ? getComputedStyle(toggle).display : 'none',
          tocPosition: cs ? cs.position : 'none',
          collapsed: cs ? cs.visibility === 'hidden' && cs.transform !== 'none' : false,
        };
      })()`,
      );
      check(
        `${label}: 目录是抽屉且默认收起`,
        r.toggleDisplay !== 'none' && r.tocPosition === 'fixed' && r.collapsed,
        `toggle=${r.toggleDisplay} pos=${r.tocPosition} collapsed=${r.collapsed}`,
      );
    },
    '文章页宽屏回落-窄屏',
    { width: 390 },
  );

  // ---- 抽屉开着时把窗口拉宽：遮罩必须跟着消失 ----
  // 遮罩是给窄屏抽屉用的，却曾经是一条无媒体查询的 fixed + z-index:30 全屏层。
  // 窄屏开抽屉 → 拉宽到 ≥1080px 时 .toc-toggle 被 display:none 藏掉（关不掉），
  // 遮罩还在 → 整页变成点不动的灰屏，只能刷新。修法是给遮罩加
  // @media (min-width:1080px){ .toc-backdrop { display: none } }。
  // 本条走真实流程：900px 点开开关 → 拉宽到 1280px → 查遮罩、开关、命中元素。
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 900,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(300);
      const opened = await evaluate(
        cdp,
        `
        (() => {
          const toggle = document.querySelector('.toc-toggle');
          const rail = document.querySelector('.toc-rail');
          const backdrop = document.querySelector('.toc-backdrop');
          toggle.click();
          return {
            railOpen: rail.classList.contains('open'),
            backdropHidden: backdrop.hidden,
          };
        })()
      `,
      );
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(400);
      const after = await evaluate(
        cdp,
        `
        (() => {
          const backdrop = document.querySelector('.toc-backdrop');
          const toggle = document.querySelector('.toc-toggle');
          const rail = document.querySelector('.toc-rail');
          const hit = document.elementFromPoint(
            Math.round(window.innerWidth / 2),
            Math.round(window.innerHeight / 2),
          );
          return {
            backdropDisplay: getComputedStyle(backdrop).display,
            toggleDisplay: getComputedStyle(toggle).display,
            railPosition: getComputedStyle(rail).position,
            centerHit: hit ? hit.className || hit.tagName : 'null',
          };
        })()
      `,
      );
      check(
        `${label}: 抽屉开着时拉宽，遮罩不再盖住页面`,
        opened.railOpen &&
          !opened.backdropHidden &&
          after.backdropDisplay === 'none' &&
          after.toggleDisplay === 'none' &&
          after.centerHit !== 'toc-backdrop',
        `open=${opened.railOpen} 遮罩hidden=${opened.backdropHidden} → 遮罩=${after.backdropDisplay} 开关=${after.toggleDisplay} 中心=${after.centerHit}`,
      );
      check(
        `${label}: 拉宽后目录仍是常驻栏`,
        after.railPosition === 'sticky',
        `pos=${after.railPosition}`,
      );
    },
    '文章页抽屉-开时拉宽',
  );

  // ---- 抽屉打开时必须锁住背景滚动 ----
  // JS 一直会给 body 加 .toc-open，但它曾经没有任何样式：抽屉盖住正文，
  // 用户却还能把背后的页面滚走（实测 390 宽开抽屉后滚轮，y 0 → 500），
  // 关掉抽屉时人已经不在原处。修法是窄屏分支里 html:has(body.toc-open) 锁滚动，
  // 且只在窄屏生效 —— 宽屏没有抽屉，不能顺手把桌面滚动也锁了。
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      const opened = await evaluate(
        cdp,
        `(() => {
        const toggle = document.querySelector('.toc-toggle');
        const rail = document.querySelector('.toc-rail');
        toggle.click();
        return {
          open: rail.classList.contains('open'),
          bodyClass: document.body.classList.contains('toc-open'),
          htmlOverflow: getComputedStyle(document.documentElement).overflow,
          y: Math.round(scrollY),
        };
      })()`,
      );
      // 真实滚轮：CDP 的 mouseWheel 才走浏览器默认滚动逻辑，脚本 scrollTo 会绕过锁
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 40,
        y: 400,
        deltaX: 0,
        deltaY: 600,
      });
      await sleep(700);
      const whileOpen = await evaluate(cdp, `Math.round(scrollY)`);
      await evaluate(cdp, `document.querySelector('.toc-toggle').click()`);
      await sleep(400);
      const closed = await evaluate(
        cdp,
        `({
        open: document.querySelector('.toc-rail').classList.contains('open'),
        bodyClass: document.body.classList.contains('toc-open'),
        htmlOverflow: getComputedStyle(document.documentElement).overflow,
      })`,
      );
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: 200,
        y: 400,
        deltaX: 0,
        deltaY: 600,
      });
      await sleep(700);
      const afterClose = await evaluate(cdp, `Math.round(scrollY)`);
      check(
        `${label}: 抽屉打开时背景被锁住，关闭后恢复滚动`,
        opened.open &&
          opened.bodyClass &&
          opened.htmlOverflow === 'hidden' &&
          whileOpen === opened.y &&
          !closed.open &&
          !closed.bodyClass &&
          closed.htmlOverflow !== 'hidden' &&
          afterClose > whileOpen,
        `开=${opened.open} body=${opened.bodyClass} html=${opened.htmlOverflow} 开着滚 ${opened.y}→${whileOpen} 关后 ${closed.htmlOverflow} 滚到 ${afterClose}`,
      );
    },
    '文章页抽屉-锁定滚动',
    { width: 390 },
  );

  // ---- 抽屉里的目录不能压进度线 ----
  // 桌面版靠 .toc 的 padding-left:1rem 给 .toc-progress（绝对定位 left:0）让位。
  // 窄屏分支一度把这条内边距砍成 0，于是进度线（x=88.3）和首条目次的文字
  // （同为 x=88.3）重合，2px 的红线正好切在字上。这里量的是"文字墨迹左缘
  // 与线的右缘"的距离，不是元素盒距离 —— 链接是整宽块，盒左缘贴着线也照样
  // 可能是正常的（文字居中/内缩），只有墨迹才是用户看得见的那部分。
  await runPage(
    `${BASE}${WIDE_POST}`,
    async (cdp, label) => {
      await evaluate(cdp, `document.querySelector('.toc-toggle').click()`);
      await sleep(700);
      const r = await evaluate(
        cdp,
        `(() => {
        const rail = document.querySelector('.toc-rail');
        if (!rail.classList.contains('open')) return { open: false };
        const prog = document.querySelector('.toc-progress');
        const items = [...document.querySelectorAll('.toc-rail .toc-list a')];
        const progRect = prog.getBoundingClientRect();
        const ink = (el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = [...range.getClientRects()];
          return rects.length ? Math.min(...rects.map((x) => x.left)) : null;
        };
        const gaps = items
          .map((a) => {
            const l = ink(a);
            return l === null ? null : l - progRect.right;
          })
          .filter((v) => v !== null);
        const toc = document.querySelector('.toc-rail .toc');
        return {
          open: true,
          items: items.length,
          progLeft: progRect.left,
          progRight: progRect.right,
          tocPadLeft: parseFloat(getComputedStyle(toc).paddingLeft),
          minGap: gaps.length ? Math.min(...gaps) : null,
        };
      })()`,
      );
      check(
        `${label}: 目录文字不被进度线压住`,
        r.open && r.minGap !== null && r.minGap >= 6,
        r.open
          ? `${r.items} 条，最小净距 ${r.minGap === null ? 'n/a' : r.minGap.toFixed(1) + 'px'}（线右 ${r.progRight.toFixed(1)}，toc 左内边距 ${r.tocPadLeft}）`
          : '抽屉没打开',
      );
    },
    '文章页抽屉-目录不被压',
    { width: 390 },
  );

  // ---- 首页列表：标签在「上方文字」与「下方分割线」之间居中 ----
  // 起因：标签是 <a> 的兄弟节点，上间距 = <a> 的 24px 下内边距 + 标签 8px 外边距
  // = 32px；而下间距只由标签自己的 margin-bottom 决定，原为 0。
  // 实测标签底 535.4 与分割线 535.4 完全重合，视觉上"坠"在下边。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const rows = await evaluate(
        cdp,
        `(() => {
        const all = [...document.querySelectorAll('.post-row')];
        return all.map((row, i) => {
          const tl = row.querySelector('.tag-list');
          const p = row.querySelector('a p');
          if (!tl || !p) return null;
          const next = all[i + 1];
          const rt = tl.getBoundingClientRect();
          const rp = p.getBoundingClientRect();
          const divider = next ? next.getBoundingClientRect().top : row.getBoundingClientRect().bottom;
          return {
            above: +(rt.top - rp.bottom).toFixed(1),
            below: +(divider - rt.bottom).toFixed(1),
          };
        }).filter(Boolean);
      })()`,
      );
      // 只考察"同年份组内"的行：跨年份组时下方还有年份标题，间距天然更大
      const within = rows.filter((r) => Math.abs(r.below - r.above) <= 8);
      const off = rows.filter((r) => r.below < 8);
      check(
        `${label}: 首页标签在文字与分割线之间居中`,
        rows.length > 0 && off.length === 0,
        rows.length
          ? `${within.length}/${rows.length} 行上下对称（如 above=${rows[0].above} below=${rows[0].below}）；贴线行数=${off.length}`
          : '(no rows)',
      );
    },
    '首页列表间距',
  );

  // ---- 窄屏（375px）全站横向溢出 ----
  // 起因：文档「前端设计与技术架构分析」报的 375×812 横向溢出（实测 73px，
  // 首页 .pagination 缺 flex-wrap，内容 428 > 容器 335）。修完之后发现
  // 现有断言只跑 [390, 768, 1280, 1440] —— 375 从未被测过；而同一份 CSS 在
  // 390 下不溢出（宽 15px 刚好容下），所以这回归一旦回来，断言不会报警。
  // 这里补 375 的守卫：六个主页面各自的 scrollWidth 不得超过视口。
  // 375 是 iPhone SE / 12 mini 的 CSS 宽度，是中文博客最常见的真实窄屏。
  //
  // ⚠️ 必须自己设 mobile:false，不能用 runPage 的默认值：
  // runPage 在 width < 600 时设 mobile:true（移动端 emulation）。
  // 首页在这种模式下 Chrome 会把 layout viewport 放大（实测设 375 结果
  // innerWidth=401，溢出被掩盖：sw=401 看起来"无溢出"）—— 而正是这次要
  // 守的溢出，在 mobile:false 下才现形（375 → scrollWidth 396，溢 21px）。
  // 文章页不受影响（375 保持 375），所以现有 390 断言没暴露出这层。
  // 改成 manual metrics：显式 mobile:false，量到的才是真实的 CSS 像素。
  for (const { path, name } of [
    { path: '/', name: '首页' },
    { path: '/archive/', name: '归档页' },
    { path: '/tags/', name: '标签总览' },
    { path: '/series/', name: '系列总览' },
    { path: '/search/', name: '搜索页' },
    { path: '/posts/blog-build-notes/', name: '文章页' },
  ]) {
    await runPage(
      `${BASE}${path}`,
      async (cdp, label) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 375,
          height: 812,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await sleep(200);
        const r = await evaluate(
          cdp,
          `(() => ({
            vw: window.innerWidth,
            sw: document.documentElement.scrollWidth,
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          }))()`,
        );
        check(
          `${label}: 375px 无横向溢出`,
          !!r && !r.error && !r.overflow && r.vw === 375,
          r && !r.error ? `视口=${r.vw} scrollWidth=${r.sw}` : JSON.stringify(r),
        );
      },
      `窄屏溢出-${name}`,
      { width: 375, height: 812 },
    );
  }

  // ---- 页头滚动收起/放下（header-scroll.ts）----
  // 「向下滚收起、向上滚放下」是典型的「改了样式但看不出坏了」：
  // 类名加错/监听没绑/scrollY 阈值写反，页面照样能滚动，只是动效静默失效。
  // 它又依赖 header 的 transition:persist（DOM 跨页复用）+ 页头带
  // view-transition-name（独立成层），任何一处回归都可能让它不工作。
  // 实测序列：y=0 初始(visible) → 下滚(隐藏) → 上滚(恢复) → 回顶(可见)。
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const state = async () => {
        const r = await evaluate(
          cdp,
          `(() => {
            const h = document.querySelector('.site-header');
            if (!h) return { error: 'no-header' };
            const cs = getComputedStyle(h);
            return {
              hidden: h.classList.contains('header-hidden'),
              transform: cs.transform,
            };
          })()`,
        );
        return r;
      };

      // 初始：页头可见，没有 header-hidden
      const s0 = await state();
      check(
        `${label}: 页头初始可见（无 header-hidden）`,
        !!s0 && !s0.error && s0.hidden === false,
        s0 && !s0.error ? `hidden=${s0.hidden} t=${s0.transform}` : JSON.stringify(s0),
      );

      // 向下滚 → 收起
      await evaluate(cdp, 'window.scrollTo(0, 600)');
      await sleep(600);
      const s1 = await state();
      check(
        `${label}: 向下滚后页头收起`,
        !!s1 && !s1.error && s1.hidden === true,
        s1 && !s1.error ? `hidden=${s1.hidden} t=${s1.transform}` : JSON.stringify(s1),
      );

      // 向上滚 → 恢复
      // ⚠️ 前置：只有在「刚才确实收起了」时，'恢复' 才有意义 ——
      // 否则脚本失效时这一条会永远 PASS（页头本来就可见）。
      // 判据里带上 s1.hidden，让这条断言依赖上一步的真实状态。
      await evaluate(cdp, 'window.scrollTo(0, 300)');
      await sleep(600);
      const s2 = await state();
      check(
        `${label}: 向上滚后页头恢复`,
        !!s2 && !s2.error && !!s1 && !s1.error && s1.hidden === true && s2.hidden === false,
        s2 && !s2.error ? `hidden=${s2.hidden}（前置 s1.hidden=${s1 && s1.hidden}）` : JSON.stringify(s2),
      );

      // 回到顶部 → 必然可见（即使上次是「向下」的方向）
      await evaluate(cdp, 'window.scrollTo(0, 0)');
      await sleep(600);
      const s3 = await state();
      check(
        `${label}: 回到顶部页头可见`,
        !!s3 && !s3.error && s3.hidden === false,
        s3 && !s3.error ? `hidden=${s3.hidden} t=${s3.transform}` : JSON.stringify(s3),
      );

      // 清理：回到顶部，避免污染后续用例
      await evaluate(cdp, 'window.scrollTo(0, 0)');
      await sleep(300);
    },
    '页头滚动收起',
  );

  // ---- 正文图片加载淡入（.prose img 的 img-fade-in 关键帧）----
  // 图片是懒加载的，加载完直接出现显得突兀。这条断言只验证「动画已挂上」，
  // 不验证它是否真的在 load 时触发（后者依赖网络时序，不稳）。
  // 动画名写错或 animation 被别处覆盖 → 这一条会红。
  await runPage(
    `${BASE}/posts/backup-habit/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const img = document.querySelector('.prose img');
          if (!img) return { error: 'no-img' };
          const cs = getComputedStyle(img);
          return {
            anim: cs.animationName,
            dur: cs.animationDuration,
            opacity: cs.opacity,
          };
        })()`,
      );
      check(
        `${label}: 正文图片挂上淡入动画`,
        !!r && !r.error && r.anim === 'img-fade-in',
        r && !r.error ? `animation-name=${r.anim} dur=${r.dur}` : JSON.stringify(r),
      );
      check(
        `${label}: 图片淡入后不透明度为 1`,
        !!r && !r.error && r.opacity === '1',
        r && !r.error ? `opacity=${r.opacity}` : JSON.stringify(r),
      );
    },
    '图片淡入',
  );

  // ---- 移动端顶部阅读进度条（≤1079.98px）----
  // 桌面端的阅读进度是目录左侧的竖线；窄屏目录收进抽屉（visibility:hidden）
  // 之后完全没有进度指示 —— 这条横线补上它。验证三件事：
  //   1. 390 宽下 .scroll-progress 显示、高 2px
  //   2. 滚动后 scaleX 跟着变（不是静态的）
  //   3. 1440 宽下隐藏（桌面用桌面进度线，不重复）
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(400);
      await evaluate(cdp, 'window.scrollTo(0, 700)');
      await sleep(500);
      const r = await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.scroll-progress');
          const b = document.querySelector('.scroll-progress-bar');
          if (!p || !b) return { error: 'missing' };
          const cs = getComputedStyle(p);
          const bs = getComputedStyle(b);
          const rect = p.getBoundingClientRect();
          // scaleX 从 transform 矩阵里取（matrix(a,b,c,d,e,f) 的 a）
          const m = bs.transform.match(/matrix\\(([-\\d.]+)/);
          return {
            display: cs.display,
            height: Math.round(rect.height),
            top: Math.round(rect.top),
            scaleX: m ? parseFloat(m[1]) : null,
          };
        })()`,
      );
      check(
        `${label}: 390 宽显示移动端进度条`,
        !!r && !r.error && r.display !== 'none' && r.height === 2,
        r && !r.error ? `display=${r.display} height=${r.height}` : JSON.stringify(r),
      );
      check(
        `${label}: 滚动后进度条 scaleX 跟随`,
        !!r && !r.error && typeof r.scaleX === 'number' && r.scaleX > 0 && r.scaleX <= 1,
        r && !r.error ? `scaleX=${r.scaleX}` : JSON.stringify(r),
      );

      // 1440 宽下应隐藏
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(400);
      const r2 = await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.scroll-progress');
          return { display: p ? getComputedStyle(p).display : 'missing' };
        })()`,
      );
      check(
        `${label}: 1440 宽隐藏移动端进度条`,
        !!r2 && r2.display === 'none',
        JSON.stringify(r2),
      );
    },
    '移动进度条',
  );

  // ---- 交互动效回归（本次新增/优化的动画，防静默退化）----
  // 这些动效的表现特性（动画名、缓动、时长）不会让功能报错，但改错一条
  // 选择器或把 animation 写漏，界面就悄悄失去动效。全部用 computed style 钉住。

  // ① 主题切换图标入场动画：初始加载静止不播；点击切到深色挂 icon-in-dark 且结束后无角度跳变
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const initial = await evaluate(
        cdp,
        `(() => {
          const sun = document.querySelector('.theme-toggle .icon-sun');
          const moon = document.querySelector('.theme-toggle .icon-moon');
          const cs = sun ? getComputedStyle(sun) : null;
          const cm = moon ? getComputedStyle(moon) : null;
          return {
            theme: document.documentElement.dataset.theme,
            sunAnim: cs ? cs.animationName : null,
            moonAnim: cm ? cm.animationName : null,
          };
        })()`,
      );
      // 初始加载不该无故自转（旧版首屏就播 icon-in-light）
      check(
        `${label}: 初始加载时太阳图标静止（不播入场动画、月亮隐藏）`,
        !!initial && initial.sunAnim === 'none' && initial.moonAnim === 'none' && initial.theme === 'light',
        initial ? `sun=${initial.sunAnim} moon=${initial.moonAnim} theme=${initial.theme}` : JSON.stringify(initial),
      );

      // 在真实鼠标悬停态下点击切换主题（旧 bug：hover rotate(90deg) 在动画结束瞬间突跳）
      const box = await evaluate(cdp, `(() => { const r = document.getElementById('theme-toggle').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
      await sleep(350);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
      await sleep(60);
      const toggled = await evaluate(
        cdp,
        `(() => {
          const sun = document.querySelector('.theme-toggle .icon-sun');
          const moon = document.querySelector('.theme-toggle .icon-moon');
          const cs = sun ? getComputedStyle(sun) : null;
          const cm = moon ? getComputedStyle(moon) : null;
          return {
            theme: document.documentElement.dataset.theme,
            sunDisplay: cs ? cs.display : null,
            moonDisplay: cm ? cm.display : null,
            moonAnim: cm ? cm.animationName : null,
            moonDur: cm ? cm.animationDuration : null,
          };
        })()`,
      );
      check(
        `${label}: 切换到深色后月亮挂 icon-in-dark 入场动画`,
        !!toggled &&
          toggled.theme === 'dark' &&
          toggled.sunDisplay === 'none' &&
          toggled.moonDisplay !== 'none' &&
          toggled.moonAnim === 'icon-in-dark',
        toggled
          ? `theme=${toggled.theme} sun=${toggled.sunDisplay} moon=${toggled.moonDisplay} anim=${toggled.moonAnim} dur=${toggled.moonDur}`
          : JSON.stringify(toggled),
      );

      // 交互过渡已统一为 --ease-ui（cubic-bezier(0, 0, 0.3, 1)）且含 transform
      // 切换主题后 340ms 内根节点处于 .theme-switching（全局颜色过渡会临时
      // 覆盖各元素的 transition），要等它移除后才是按钮自己的过渡清单。
      await sleep(420);
      const trans = await evaluate(
        cdp,
        `(() => {
          const cs = getComputedStyle(document.getElementById('theme-toggle'));
          return { tf: cs.transitionTimingFunction, tp: cs.transitionProperty };
        })()`,
      );
      check(
        `${label}: 主题按钮过渡用交互缓动令牌并含 transform`,
        !!trans &&
          trans.tf.includes('cubic-bezier(0, 0, 0.3, 1)') &&
          trans.tp.includes('transform'),
        trans ? `tf=${trans.tf} tp=${trans.tp}` : JSON.stringify(trans),
      );

      // 切回浅色并全程逐帧采样角度：悬停状态下动画结束前后不得出现跳变
      const seq = await evaluate(
        cdp,
        `(async () => {
          const btn = document.getElementById('theme-toggle');
          btn.click();
          const out = [];
          for (let k = 0; k < 32; k++) {
            const sun = btn.querySelector('.icon-sun');
            const m = getComputedStyle(sun).transform.match(/matrix\\(([^)]+)\\)/);
            const deg = m ? Math.round(Math.atan2(Number(m[1].split(',')[1]), Number(m[1].split(',')[0])) * 180 / Math.PI) : 0;
            out.push(deg);
            await new Promise((r) => requestAnimationFrame(r));
          }
          return { angles: out, animAfter: btn.classList.contains('icon-animate'), finalTf: getComputedStyle(btn.querySelector('.icon-sun')).transform };
        })()`
      );
      const angs = seq && Array.isArray(seq.angles) ? seq.angles.map((a) => (a < 0 ? a + 360 : a)) : [];
      let maxJump = 0;
      for (let i = 1; i < angs.length; i++) {
        const d = Math.abs(angs[i] - angs[i - 1]);
        const wrapped = Math.min(d, 360 - d);
        if (wrapped > maxJump) maxJump = wrapped;
      }
      check(
        `${label}: 悬停点击切换主题时图标角度平滑收敛且无末尾跳变（最大帧间角差 < 25°，终态 transform=none）`,
        !!seq && maxJump < 25 && angs[angs.length - 1] % 360 === 0 && seq.finalTf === 'none',
        seq ? `maxJump=${Math.round(maxJump)} last=${angs[angs.length - 1]} finalTf=${seq.finalTf}` : JSON.stringify(seq),
      );
      await sleep(360);
      const cleaned = await evaluate(cdp, `!document.getElementById('theme-toggle').classList.contains('icon-animate')`);
      check(
        `${label}: 入场动画结束后 icon-animate 状态类已被清理`,
        cleaned === true,
        'icon-animate still present=' + String(!cleaned),
      );
    },
    '动效-主题图标',
  );

  // ② 目录激活项左侧朱砂细条（::before）展开动画
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      // IntersectionObserver 的观察区是视口 15%~30% 带（rootMargin -15%/-70%），
      // 把目标标题精确放到 20% 处才会被判为 intersecting 并激活对应目录项。
      await evaluate(
        cdp,
        `(() => {
          const el = document.getElementById('主题切换');
          if (!el) return;
          const y = window.scrollY + el.getBoundingClientRect().top - window.innerHeight * 0.2;
          window.scrollTo(0, y);
        })()`,
      );
      await sleep(900);
      const r = await evaluate(
        cdp,
        `(() => {
          const a = document.querySelector('.toc-list a.active');
          if (!a) return { active: false };
          const cs = getComputedStyle(a, '::before');
          return {
            active: true,
            width: cs.width,
            opacity: cs.opacity,
            transform: cs.transform,
            transition: cs.transition,
            padLeft: getComputedStyle(a).paddingLeft,
          };
        })()`,
      );
      // 激活项的 ::before 细条应当宽 2px、完全可见、scaleY 到 1
      check(
        `${label}: 目录激活项有左侧朱砂细条`,
        !!r &&
          r.active &&
          r.width === '2px' &&
          r.opacity === '1' &&
          typeof r.transform === 'string' &&
          !r.transform.includes('matrix(1, 0, 0, 0') &&
          r.transition.includes('0.22s'),
        r && r.active
          ? `width=${r.width} opacity=${r.opacity} transform=${r.transform} transition=${r.transition}`
          : JSON.stringify(r),
      );
    },
    '动效-目录激活细条',
  );

  // ③ 复制按钮反馈：代码块对勾弹出、文末复制链接图标弹出（stub clipboard）
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      // 用 initScript 之外的办法 stub：CDP 里直接覆盖 navigator.clipboard
      await evaluate(
        cdp,
        `(() => { try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true }); } catch (e) {} })()`,
      );
      await evaluate(cdp, `(() => { const b = document.querySelector('.code-copy'); if (b) b.click(); })()`);
      await sleep(90);
      const code = await evaluate(
        cdp,
        `(() => {
          const b = document.querySelector('.code-copy');
          if (!b) return null;
          const svg = b.querySelector('svg');
          const sc = svg ? getComputedStyle(svg) : null;
          const c = getComputedStyle(b);
          return {
            cls: b.className,
            svgAnim: sc ? sc.animationName : null,
            transform: c.transform,
            transition: c.transition,
          };
        })()`,
      );
      check(
        `${label}: 代码复制成功后图标弹一下且过渡含 transform`,
        !!code &&
          code.cls.includes('copied') &&
          code.svgAnim === 'copy-pop' &&
          code.transition.includes('transform'),
        code ? `cls=${code.cls} anim=${code.svgAnim} transition=${code.transition}` : JSON.stringify(code),
      );

      // 文末复制链接按钮：copy() 是 async（await navigator.clipboard.writeText），
      // 点击后必须等一拍（await sleep）再加 class —— 同步读会拿到点击前的旧状态。
      const clicked = await evaluate(
        cdp,
        `(() => { const b = document.querySelector('[data-copy-link]'); if (!b) return false; b.click(); return true; })()`,
      );
      await sleep(120);
      const post = await evaluate(
        cdp,
        `(() => {
          const b = document.querySelector('[data-copy-link]');
          if (!b) return null;
          const svg = b.querySelector('svg');
          const sc = svg ? getComputedStyle(svg) : null;
          return { cls: b.className, label: b.textContent.trim(), svgAnim: sc ? sc.animationName : null };
        })()`,
      );
      check(
        `${label}: 文末复制链接成功后图标弹一下`,
        !!clicked && !!post && post.cls.includes('copied') && post.svgAnim === 'copied-pop',
        post ? `cls=${post.cls} label=${post.label} anim=${post.svgAnim}` : JSON.stringify(post),
      );
    },
    '动效-复制按钮反馈',
  );

  // ④ 移动端目录遮罩淡入（与抽屉滑出同步，而非瞬间变暗）
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(400);
      const r = await evaluate(
        cdp,
        `(() => {
          const toggle = document.querySelector('.toc-toggle');
          const backdrop = document.querySelector('.toc-backdrop');
          if (!toggle || !backdrop) return { error: 'missing' };
          toggle.click();
          const cs = getComputedStyle(backdrop);
          return {
            backdropHidden: backdrop.hidden,
            anim: cs.animationName,
            dur: cs.animationDuration,
          };
        })()`,
      );
      check(
        `${label}: 打开移动端抽屉时遮罩有淡入动画`,
        !!r && !r.error && r.backdropHidden === false && r.anim === 'backdrop-in' && r.dur === '0.24s',
        r && !r.error ? `anim=${r.anim} dur=${r.dur} hidden=${r.backdropHidden}` : JSON.stringify(r),
      );
    },
    '动效-抽屉遮罩淡入',
  );

  // ⑤ 滚动入场 reveal：统一为新缓动（0.16, 0.84, 0.28, 1）与 0.5s
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          // 首屏元素会被 reveal.ts 加 is-instant（transition:none），要取
          // 滚动才进入视口的元素（无 is-instant）才能量到真实的入场过渡。
          const el = [...document.querySelectorAll('.reveal')].find((n) => !n.classList.contains('is-instant'));
          if (!el) return { error: 'missing-non-instant' };
          const cs = getComputedStyle(el);
          return { tf: cs.transitionTimingFunction, td: cs.transitionDuration };
        })()`,
      );
      check(
        `${label}: reveal 入场用新缓动且时长 0.5s`,
        !!r && !r.error && r.tf.includes('cubic-bezier(0.16, 0.84, 0.28, 1)') && r.td.includes('0.5s'),
        r && !r.error ? `tf=${r.tf} td=${r.td}` : JSON.stringify(r),
      );
    },
    '动效-reveal 入场',
  );

  // ⑥ 页头导航下划线：入场/离场非对称（hover 侧 ease-out 入场，默认侧 ease-in 收回）
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          // 当前页链接（aria-current=page）的 ::after 常驻 scaleX(1)，走的是入场侧
          // 曲线；要量离场（收回）方向，必须取非当前页的导航链接。
          const a = [...document.querySelectorAll('.site-nav a')].find(
            (n) => n.getAttribute('aria-current') !== 'page',
          );
          if (!a) return { error: 'missing-non-current' };
          const cs = getComputedStyle(a, '::after');
          return { tf: cs.transitionTimingFunction, td: cs.transitionDuration };
        })()`,
      );
      // 默认（未 hover）时是离场方向 cubic-bezier(0.4, 0, 1, 1) / 0.16s
      check(
        `${label}: 导航下划线离场用 ease-in 且短于入场`,
        !!r && !r.error && r.tf.includes('cubic-bezier(0.4, 0, 1, 1)') && r.td.includes('0.16s'),
        r && !r.error ? `tf=${r.tf} td=${r.td}` : JSON.stringify(r),
      );
    },
    '动效-导航下划线非对称',
  );

  // ⑦ YearChart 柱状图：逐根从底部长出（归档页）
  //    入场动画 year-bar-grow 0.7s，每根柱子靠 --i 错峰 30ms。
  //    断言动画名/时长/错峰延迟/变换原点 —— SVG 的 scaleY 必须以 fill-box 为箱、
  //    以 bottom 为原点，否则柱子会从画布顶掉下来或整体错位。
  await runPage(
    `${BASE}/archive/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const bars = [...document.querySelectorAll('.year-chart-bar')];
          if (!bars.length) return { error: 'no-bars' };
          const sample = bars.slice(0, 4).map((b) => {
            const cs = getComputedStyle(b);
            return {
              i: b.style.getPropertyValue('--i'),
              anim: cs.animationName,
              dur: cs.animationDuration,
              delay: cs.animationDelay,
              box: cs.transformBox,
              origin: cs.transformOrigin,
            };
          });
          return { count: bars.length, sample };
        })()`,
      );
      const s = r && !r.error ? r.sample : [];
      check(
        `${label}: 柱状图每根柱子挂入场动画`,
        !!r && !r.error && s.length > 0 && s.every((x) => x.anim === 'year-bar-grow' && x.dur === '0.7s'),
        s.length ? s.map((x) => `i=${x.i} ${x.anim} ${x.dur} delay=${x.delay}`).join(' | ') : JSON.stringify(r),
      );
      check(
        `${label}: 柱子以自身底部为原点缩放（fill-box/bottom）`,
        !!r && !r.error && s.length > 0 && s.every((x) => x.box === 'fill-box' && /^\d+(\.\d+)?px \d+(\.\d+)?px$/.test(x.origin)),
        s.length ? s.map((x) => `${x.box} ${x.origin}`).join(' | ') : JSON.stringify(r),
      );
      check(
        `${label}: 逐根错峰延迟随 --i 递增（0 / 30ms / 60ms / 90ms）`,
        !!r &&
          !r.error &&
          s.length >= 3 &&
          s[0].delay === '0s' &&
          s[1].delay === '0.03s' &&
          s[2].delay === '0.06s',
        s.length ? s.map((x) => `${x.i}->${x.delay}`).join(' | ') : JSON.stringify(r),
      );
    },
    '动效-柱状图生长',
  );

  // ⑧ 首页月相呼吸：.masthead-moon .moon-mark-sun 极慢缩放（4.5s infinite）
  //    并验证 prefers-reduced-motion 下彻底停下（animation: none）。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const el = document.querySelector('.masthead-moon .moon-mark-sun');
          if (!el) return { error: 'missing-moon' };
          const cs = getComputedStyle(el);
          return {
            anim: cs.animationName,
            dur: cs.animationDuration,
            iter: cs.animationIterationCount,
            box: cs.transformBox,
          };
        })()`,
      );
      check(
        `${label}: 月相挂 4.5s 无限呼吸动画`,
        !!r && !r.error && r.anim === 'moon-breathe' && r.dur === '4.5s' && r.iter === 'infinite',
        r && !r.error ? `anim=${r.anim} dur=${r.dur} iter=${r.iter} box=${r.box}` : JSON.stringify(r),
      );
      check(
        `${label}: 月相以 fill-box 为缩放箱`,
        !!r && !r.error && r.box === 'fill-box',
        r && !r.error ? `box=${r.box}` : JSON.stringify(r),
      );

      // 开启 prefers-reduced-motion：呼吸必须停下（animation-name 变 none）
      await cdp.send('Emulation.setEmulatedMedia', {
        media: 'screen',
        features: [
          { name: 'prefers-color-scheme', value: 'light' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      });
      await sleep(250);
      const reduced = await evaluate(
        cdp,
        `(() => {
          const el = document.querySelector('.masthead-moon .moon-mark-sun');
          const cs = getComputedStyle(el);
          return { anim: cs.animationName, dur: cs.animationDuration };
        })()`,
      );
      check(
        `${label}: reduced-motion 下呼吸动画停止`,
        !!reduced && reduced.anim === 'none',
        reduced ? `anim=${reduced.anim} dur=${reduced.dur}` : JSON.stringify(reduced),
      );
    },
    '动效-月相呼吸',
  );

  // ⑨ 首页阅读路线计数 .trail-count 的颜色过渡（hover 时跟标题一起变朱砂）
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const el = document.querySelector('.trail-count');
          if (!el) return { error: 'missing-trail-count' };
          const cs = getComputedStyle(el);
          return { tp: cs.transitionProperty, td: cs.transitionDuration };
        })()`,
      );
      check(
        `${label}: 阅读路线计数有颜色过渡`,
        !!r && !r.error && r.tp.includes('color') && r.td.includes('0.15s'),
        r && !r.error ? `tp=${r.tp} td=${r.td}` : JSON.stringify(r),
      );
    },
    '动效-路线计数过渡',
  );

  // ⑩ 归档页年份锚点：点击后 :target 命中，标题分隔线做一次朱砂脉冲
  //    断言 :target 规则确实挂了动画（target-line-pulse 0.65s），且最终回到普通分隔线。
  await runPage(
    `${BASE}/archive/`,
    async (cdp, label) => {
      // 模拟真实用户：点击年份锚点链接
      const clicked = await evaluate(
        cdp,
        `(() => { const a = document.querySelector('.archive-year-link'); if (!a) return false; a.click(); return true; })()`,
      );
      await sleep(80);
      const early = await evaluate(
        cdp,
        `(() => {
          const y = document.querySelector('.archive-year:target');
          if (!y) return { target: false };
          const el = y.querySelector('.year-label');
          const cs = el ? getComputedStyle(el, '::after') : null;
          return {
            target: true,
            id: y.id,
            anim: cs ? cs.animationName : null,
            dur: cs ? cs.animationDuration : null,
            hasAnimation: document.getAnimations
              ? document.getAnimations().some((a) => a.animationName === 'target-line-pulse')
              : null,
          };
        })()`,
      );
      check(
        `${label}: 点击年份锚点后 :target 命中并触发分隔线脉冲`,
        !!clicked &&
          !!early &&
          early.target === true &&
          early.anim === 'target-line-pulse' &&
          early.dur === '0.65s' &&
          early.hasAnimation === true,
        early ? `target=${early.target} id=${early.id} anim=${early.anim} dur=${early.dur} running=${early.hasAnimation}` : JSON.stringify(early),
      );
    },
    '动效-锚点落点脉冲',
  );

  // ⑪ 正文标题锚点高亮：点击目录链接后 h2/h3:target 触发 heading-hit
  //    0.9s 动画（accent-soft 底亮起再褪回），且负 margin 不得在 375px 造成溢出。
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const clicked = await evaluate(
        cdp,
        `(() => {
          const a = [...document.querySelectorAll('.toc-list a')].find((x) => x.textContent.trim() === '内容集合');
          if (!a) return false;
          a.click();
          return true;
        })()`,
      );
      await sleep(200);
      const r = await evaluate(
        cdp,
        `(() => {
          const h = document.querySelector('.prose h2:target, .prose h3:target');
          if (!h) return { target: false };
          const cs = getComputedStyle(h);
          const anims = document.getAnimations
            ? document.getAnimations().filter((a) => a.animationName === 'heading-hit').length
            : null;
          return {
            target: true,
            id: h.id,
            anim: cs.animationName,
            dur: cs.animationDuration,
            bgPeak: cs.backgroundColor,
            ml: cs.marginLeft,
            pl: cs.paddingLeft,
            anims,
          };
        })()`,
      );
      check(
        `${label}: 点击目录项后正文标题 :target 触发高亮动画`,
        !!clicked &&
          !!r &&
          r.target === true &&
          r.anim === 'heading-hit' &&
          r.dur === '0.9s' &&
          r.anims >= 1,
        r ? `target=${r.target} id=${r.id} anim=${r.anim} dur=${r.dur} bg=${r.bgPeak} running=${r.anims}` : JSON.stringify(r),
      );

      // 375px 窄屏：:target 的负 margin 不得造成横向溢出
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 375,
        height: 812,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(300);
      const narrow = await evaluate(
        cdp,
        `(() => ({
          vw: innerWidth,
          sw: document.documentElement.scrollWidth,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        }))()`,
      );
      check(
        `${label}: 标题高亮在 375px 不引入横向溢出`,
        !!narrow && narrow.overflow === false,
        narrow ? `视口=${narrow.vw} scrollWidth=${narrow.sw}` : JSON.stringify(narrow),
      );
    },
    '动效-正文标题锚点高亮',
  );

  // ⑫ 搜索结果逐行入场：每次输入刷新列表时，结果行按 --i 错峰淡入上浮
  //    （search-row-in 0.32s，延迟 min(--i,10) * 28ms）。
  await runPage(
    `${BASE}/search/`,
    async (cdp, label) => {
      await sleep(600);
      await evaluate(
        cdp,
        `(() => {
          const input = document.getElementById('search-input');
          input.value = '阅读';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await sleep(220);
      const r = await evaluate(
        cdp,
        `(() => {
          const rows = [...document.querySelectorAll('.search-result-row')];
          if (!rows.length) return { error: 'no-rows' };
          const sample = rows.slice(0, 4).map((row) => {
            const cs = getComputedStyle(row);
            return {
              i: row.style.getPropertyValue('--i'),
              anim: cs.animationName,
              dur: cs.animationDuration,
              delay: cs.animationDelay,
            };
          });
          return { count: rows.length, sample };
        })()`,
      );
      const s = r && !r.error ? r.sample : [];
      check(
        `${label}: 搜索结果行挂逐行入场动画`,
        !!r && !r.error && s.length >= 3 && s.every((x) => x.anim === 'search-row-in' && x.dur === '0.32s'),
        s.length ? s.map((x) => `i=${x.i} ${x.anim} ${x.dur}`).join(' | ') : JSON.stringify(r),
      );
      check(
        `${label}: 结果行延迟按 --i 错峰（0 / 0.028s / 0.056s）`,
        !!r && !r.error && s.length >= 3 && s[0].delay === '0s' && s[1].delay === '0.028s' && s[2].delay === '0.056s',
        s.length ? s.map((x) => `${x.i}->${x.delay}`).join(' | ') : JSON.stringify(r),
      );
    },
    '动效-搜索结果逐行入场',
  );

  // ⑬ 移动端目录抽屉：打开时目录条目逐条从右落位（toc-item-in 0.26s，
  //    延迟 60/90/120/150/180ms 递进）；关闭后动画随 .open 移除，不反向拖慢收回。
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(400);
      const opened = await evaluate(
        cdp,
        `(() => {
          const toggle = document.querySelector('.toc-toggle');
          if (!toggle) return { error: 'no-toggle' };
          toggle.click();
          const lis = [...document.querySelectorAll('.toc-rail.open .toc-list li')];
          if (!lis.length) return { error: 'no-items' };
          return {
            count: lis.length,
            sample: lis.slice(0, 4).map((li) => {
              const cs = getComputedStyle(li);
              return { anim: cs.animationName, dur: cs.animationDuration, delay: cs.animationDelay };
            }),
          };
        })()`,
      );
      const s = opened && !opened.error ? opened.sample : [];
      check(
        `${label}: 打开抽屉时目录条目挂逐条入场动画`,
        !!opened &&
          !opened.error &&
          s.length >= 3 &&
          s.every((x) => x.anim === 'toc-item-in' && x.dur === '0.26s'),
        s.length ? s.map((x) => `${x.anim} ${x.dur} delay=${x.delay}`).join(' | ') : JSON.stringify(opened),
      );
      check(
        `${label}: 条目延迟按序递进（0.06s / 0.09s / 0.12s / 0.15s）`,
        !!opened &&
          !opened.error &&
          s.length >= 4 &&
          s[0].delay === '0.06s' &&
          s[1].delay === '0.09s' &&
          s[2].delay === '0.12s' &&
          s[3].delay === '0.15s',
        s.length ? s.map((x) => x.delay).join(' / ') : JSON.stringify(opened),
      );

      // 关闭抽屉后动画停用，不拖慢收回
      await evaluate(cdp, `document.querySelector('.toc-toggle').click()`);
      await sleep(350);
      const closed = await evaluate(
        cdp,
        `(() => {
          const rail = document.querySelector('.toc-rail');
          const li = document.querySelector('.toc-list li');
          const cs = li ? getComputedStyle(li) : null;
          return { open: rail ? rail.classList.contains('open') : null, anim: cs ? cs.animationName : null };
        })()`,
      );
      check(
        `${label}: 关闭抽屉后条目动画停用`,
        !!closed && closed.open === false && closed.anim === 'none',
        closed ? `open=${closed.open} anim=${closed.anim}` : JSON.stringify(closed),
      );
    },
    '动效-抽屉条目逐条入场',
  );

  // ⑭ 主题切换全站颜色过渡：applyTheme 期间给 <html> 加 .theme-switching，
  //    让页头/卡片/代码块等一起平滑过渡（此前只有 body 渐变，其余瞬切），
  //    约 340ms 后自动移除，恢复各元素原来的 transition（如页头的 transform）。
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      // 初始为浅色（runPage 默认 prefers-color-scheme: light）
      const before = await evaluate(
        cdp,
        `(() => {
          const root = document.documentElement;
          const h = document.querySelector('.site-header');
          return {
            theme: root.dataset.theme,
            switching: root.classList.contains('theme-switching'),
            headerBg: h ? getComputedStyle(h).backgroundColor : null,
          };
        })()`,
      );
      check(
        `${label}: 初始浅色无过渡类`,
        !!before && before.theme === 'light' && before.switching === false,
        before ? `theme=${before.theme} switching=${before.switching} bg=${before.headerBg}` : JSON.stringify(before),
      );

      // 点击切换主题 → 立即进入 theme-switching，页头在颜色过渡中
      await evaluate(cdp, `document.getElementById('theme-toggle').click()`);
      await sleep(80);
      const mid = await evaluate(
        cdp,
        `(() => {
          const root = document.documentElement;
          const h = document.querySelector('.site-header');
          const cs = h ? getComputedStyle(h) : null;
          return {
            theme: root.dataset.theme,
            switching: root.classList.contains('theme-switching'),
            headerBg: cs ? cs.backgroundColor : null,
            headerTransition: cs ? cs.transition : null,
          };
        })()`,
      );
      check(
        `${label}: 切换主题期间挂上 theme-switching 并统一颜色过渡`,
        !!mid &&
          mid.theme === 'dark' &&
          mid.switching === true &&
          !!mid.headerTransition &&
          mid.headerTransition.includes('background-color 0.3s') &&
          mid.headerTransition.includes('cubic-bezier(0, 0, 0.3, 1)'),
        mid ? `switching=${mid.switching} trans=${String(mid.headerTransition).slice(0, 80)} bg=${mid.headerBg}` : JSON.stringify(mid),
      );
      check(
        `${label}: 页头背景色处于过渡中间态（非初态也非终态）`,
        !!mid && !!before && mid.headerBg !== before.headerBg && mid.headerBg !== 'rgb(26, 22, 17)',
        mid ? `bg=${mid.headerBg}（初 ${before && before.headerBg}）` : JSON.stringify(mid),
      );

      // 过渡结束后类被移除，页头恢复自己原本的 transition
      await sleep(450);
      const late = await evaluate(
        cdp,
        `(() => {
          const root = document.documentElement;
          const h = document.querySelector('.site-header');
          const cs = h ? getComputedStyle(h) : null;
          return {
            switching: root.classList.contains('theme-switching'),
            headerBg: cs ? cs.backgroundColor : null,
            headerTransition: cs ? cs.transition : null,
          };
        })()`,
      );
      check(
        `${label}: 过渡结束后移除类并恢复原过渡`,
        !!late &&
          late.switching === false &&
          late.headerBg === 'rgb(26, 22, 17)' &&
          !!late.headerTransition &&
          late.headerTransition.includes('transform 0.28s'),
        late ? `switching=${late.switching} bg=${late.headerBg} trans=${String(late.headerTransition).slice(0, 60)}` : JSON.stringify(late),
      );
    },
    '动效-主题切换全站过渡',
  );

  // ⑮ 搜索弹层退场：Esc 关闭时先播 pop-out（0.14s）再收回；
  //    ARIA 属性必须立即复位（不能等动画），动画结束后 .closing 自动摘除，
  //    且快速「关→开」能正确重新出现。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      await evaluate(
        cdp,
        `(() => {
          const input = document.querySelector('.header-search-input');
          input.focus();
          input.value = 'PowerShell';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await sleep(500);
      const opened = await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.search-popover');
          const cs = getComputedStyle(p);
          return { open: p.classList.contains('open'), display: cs.display, anim: cs.animationName };
        })()`,
      );
      check(
        `${label}: 输入后面板以 pop-in 打开`,
        !!opened && opened.open === true && opened.display === 'block' && opened.anim === 'pop-in',
        opened ? `open=${opened.open} display=${opened.display} anim=${opened.anim}` : JSON.stringify(opened),
      );

      // Esc 关闭：立即进入 closing 态，播 pop-out；ARIA 同步复位
      await evaluate(
        cdp,
        `document.querySelector('.header-search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
      );
      await sleep(40);
      const closing = await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.search-popover');
          const cs = getComputedStyle(p);
          const input = document.querySelector('.header-search-input');
          return {
            open: p.classList.contains('open'),
            closing: p.classList.contains('closing'),
            display: cs.display,
            anim: cs.animationName,
            opacity: parseFloat(cs.opacity),
            expanded: input.getAttribute('aria-expanded'),
            desc: input.getAttribute('aria-activedescendant'),
            inert: p.inert === true,
          };
        })()`,
      );
      check(
        `${label}: Esc 后进入 closing 态并播 pop-out（不瞬隐）`,
        !!closing &&
          closing.open === false &&
          closing.closing === true &&
          closing.display === 'block' &&
          closing.anim === 'pop-out' &&
          closing.opacity > 0 &&
          closing.opacity < 1,
        closing
          ? `open=${closing.open} closing=${closing.closing} display=${closing.display} anim=${closing.anim} opacity=${closing.opacity}`
          : JSON.stringify(closing),
      );
      check(
        `${label}: 退场途中 ARIA 已立即复位`,
        !!closing && closing.expanded === 'false' && closing.desc === null,
        closing ? `expanded=${closing.expanded} desc=${closing.desc}` : JSON.stringify(closing),
      );
      // 退场中面板仍是 display:block；必须 inert，否则 Tab 会落进正在消失的弹层，
      // 动画结束 display:none 后焦点掉回 BODY（本轮实测到的回归）。
      check(
        `${label}: 退场途中弹层 inert（不接收焦点）`,
        !!closing && closing.inert === true,
        closing ? `inert=${closing.inert}` : JSON.stringify(closing),
      );

      // 动画结束后自动收回：.closing 摘掉、display:none
      // 等待时间 > 动画 0.14s 与兜底 0.22s，两条收尾路径都能被覆盖。
      await sleep(360);
      const done = await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.search-popover');
          const cs = getComputedStyle(p);
          return { closing: p.classList.contains('closing'), display: cs.display };
        })()`,
      );
      check(
        `${label}: 退场动画结束后面板收回（closing 摘除、display none）`,
        !!done && done.closing === false && done.display === 'none',
        done ? `closing=${done.closing} display=${done.display}` : JSON.stringify(done),
      );

      // 快速重开：在退场途中重新输入，面板应立刻以 pop-in 重新出现
      await evaluate(
        cdp,
        `(() => {
          const input = document.querySelector('.header-search-input');
          input.value = 'PowerShell';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await sleep(400);
      const reopened = await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.search-popover');
          const cs = getComputedStyle(p);
          return { open: p.classList.contains('open'), closing: p.classList.contains('closing'), display: cs.display, anim: cs.animationName, inert: p.inert === true };
        })()`,
      );
      check(
        `${label}: 重开后面板正常显示且不带 closing`,
        !!reopened && reopened.open === true && reopened.closing === false && reopened.display === 'block' && reopened.anim === 'pop-in',
        reopened ? `open=${reopened.open} closing=${reopened.closing} display=${reopened.display} anim=${reopened.anim}` : JSON.stringify(reopened),
      );
      check(
        `${label}: 重开后弹层解除 inert`,
        !!reopened && reopened.inert === false,
        reopened ? `inert=${reopened.inert}` : JSON.stringify(reopened),
      );
    },
    '动效-搜索弹层退场',
  );

  // ⑯ 搜索状态区淡入：无结果/空状态/结果计数在 hidden → 显示时播 search-status-in 0.26s
  await runPage(
    `${BASE}/search/`,
    async (cdp, label) => {
      await sleep(500);
      // 输入不存在的词 → 无结果状态出现
      await evaluate(
        cdp,
        `(() => {
          const i = document.getElementById('search-input');
          i.value = 'zzzz-no-such-thing';
          i.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await sleep(240);
      const none = await evaluate(
        cdp,
        `(() => {
          const el = document.getElementById('search-none');
          const cs = getComputedStyle(el);
          return { hidden: el.hidden, anim: cs.animationName, dur: cs.animationDuration, opacity: parseFloat(cs.opacity) };
        })()`,
      );
      check(
        `${label}: 无结果状态以 search-status-in 淡入`,
        !!none && none.hidden === false && none.anim === 'search-status-in' && none.dur === '0.26s',
        none ? `hidden=${none.hidden} anim=${none.anim} dur=${none.dur} opacity=${none.opacity}` : JSON.stringify(none),
      );
      check(
        `${label}: 无结果状态处于淡入途中（opacity 0~1）`,
        !!none && none.opacity > 0 && none.opacity < 1,
        none ? `opacity=${none.opacity}` : JSON.stringify(none),
      );

      // 输入有效词 → 结果计数 search-meta 出现并淡入
      await evaluate(
        cdp,
        `(() => {
          const i = document.getElementById('search-input');
          i.value = '阅读';
          i.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await sleep(160);
      const meta = await evaluate(
        cdp,
        `(() => {
          const el = document.getElementById('search-meta');
          const cs = getComputedStyle(el);
          return { hidden: el.hidden, anim: cs.animationName, dur: cs.animationDuration, text: el.textContent };
        })()`,
      );
      check(
        `${label}: 结果计数出现并挂 search-status-in 动画`,
        !!meta && meta.hidden === false && meta.anim === 'search-status-in' && meta.dur === '0.26s',
        meta ? `hidden=${meta.hidden} anim=${meta.anim} dur=${meta.dur} text=${meta.text}` : JSON.stringify(meta),
      );
    },
    '动效-搜索状态区淡入',
  );

  // ⑰ 标签总览页索引行逐行错峰入场：tag-row-in 0.34s，延迟 --i * 28ms
  await runPage(
    `${BASE}/tags/`,
    async (cdp, label) => {
      await sleep(400);
      const r = await evaluate(
        cdp,
        `(() => {
          const lis = [...document.querySelectorAll('.tag-cloud li')];
          if (!lis.length) return { error: 'no-rows' };
          return {
            count: lis.length,
            sample: lis.slice(0, 4).map((li) => {
              const cs = getComputedStyle(li);
              return {
                i: li.style.getPropertyValue('--i'),
                anim: cs.animationName,
                dur: cs.animationDuration,
                delay: cs.animationDelay,
              };
            }),
          };
        })()`,
      );
      const s = r && !r.error ? r.sample : [];
      check(
        `${label}: 标签索引行挂逐行入场动画`,
        !!r && !r.error && r.count >= 8 && s.length >= 3 && s.every((x) => x.anim === 'tag-row-in' && x.dur === '0.34s'),
        s.length ? s.map((x) => `i=${x.i} ${x.anim} ${x.dur}`).join(' | ') : JSON.stringify(r),
      );
      check(
        `${label}: 标签行延迟按 --i 错峰（0 / 0.028s / 0.056s / 0.084s）`,
        !!r &&
          !r.error &&
          s.length >= 4 &&
          s[0].delay === '0s' &&
          s[1].delay === '0.028s' &&
          s[2].delay === '0.056s' &&
          s[3].delay === '0.084s',
        s.length ? s.map((x) => `${x.i}->${x.delay}`).join(' | ') : JSON.stringify(r),
      );
    },
    '动效-标签索引逐行入场',
  );

  // ⑱ 搜索页题头与全站页面一样带 reveal 类（此前唯独搜索页漏了）
  await runPage(
    `${BASE}/search/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const head = document.querySelector('.page-head');
          if (!head) return { error: 'missing-head' };
          return { hasReveal: head.classList.contains('reveal'), isVisible: head.classList.contains('is-visible') };
        })()`,
      );
      check(
        `${label}: 搜索页题头带 reveal 类`,
        !!r && !r.error && r.hasReveal === true,
        r && !r.error ? `reveal=${r.hasReveal} visible=${r.isVisible}` : JSON.stringify(r),
      );
    },
    '动效-搜索题头 reveal',
  );

  // ⑲ 404 页编排入场：标题、搜索、最近更新、标签、常用页按钮依次 nf-in
  //    每条靠 --i 错峰；全部落定后 opacity 必须为 1（不能因动画卡在透明）。
  await runPage(
    `${BASE}/no-such-page/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const pick = (sel) => [...document.querySelectorAll(sel)].slice(0, 4).map((el) => {
            const cs = getComputedStyle(el);
            return {
              anim: cs.animationName,
              dur: cs.animationDuration,
              delay: cs.animationDelay,
              opacity: +parseFloat(cs.opacity).toFixed(3),
            };
          });
          return {
            h1: pick('.not-found > h1'),
            search: pick('.not-found-search'),
            recent: pick('.not-found-list li'),
            tags: pick('.not-found-tags li'),
            pages: pick('.not-found-pages a'),
          };
        })()`,
      );
      const all = [...(r.h1 || []), ...(r.search || []), ...(r.recent || []), ...(r.tags || []), ...(r.pages || [])];
      check(
        `${label}: 404 页各区块挂 nf-in 入场动画`,
        all.length >= 10 && all.every((x) => x.anim === 'nf-in'),
        `${all.length} 个元素: ${[...new Set(all.map((x) => x.anim))].join(',')}`,
      );
      check(
        `${label}: 404 标题比最近更新先入场（延迟 0.07s < 0.3s）`,
        !!r.h1?.[0] && r.h1[0].delay === '0.07s' && r.recent?.[0]?.delay === '0.3s' && r.pages?.[0]?.delay === '0.47s',
        r.h1?.[0] ? `h1=${r.h1[0].delay} recent0=${r.recent[0].delay} page0=${r.pages[0].delay}` : JSON.stringify(r),
      );
      check(
        `${label}: 最近更新行按 --i 逐条错峰（0.3s / 0.34s / 0.38s）`,
        !!r.recent &&
          r.recent.length >= 3 &&
          r.recent[0].delay === '0.3s' &&
          r.recent[1].delay === '0.34s' &&
          r.recent[2].delay === '0.38s',
        (r.recent || []).map((x) => x.delay).join(' / '),
      );
      check(
        `${label}: 动画落定后所有区块 opacity 为 1`,
        all.length >= 10 && all.every((x) => x.opacity === 1),
        `minOpacity=${Math.min(...all.map((x) => x.opacity))}`,
      );
    },
    '动效-404 页编排入场',
  );

  // ⑳ prefers-reduced-motion：错峰动画的 animation-delay 必须归零，
  //    内容立即可见（不能因延迟期 opacity:0 而「晚半秒才出现」）。
  //    覆盖 404 页、标签总览页与归档页柱状图三处带 --i 延迟的动画。
  await runPage(
    `${BASE}/no-such-page/`,
    async (cdp, label) => {
      // 在 fn 内切换 emulated media 为 reduce 并重载页面
      await cdp.send('Emulation.setEmulatedMedia', {
        media: 'screen',
        features: [
          { name: 'prefers-color-scheme', value: 'light' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      });
      await cdp.send('Page.reload');
      await sleep(220);
      const r = await evaluate(
        cdp,
        `(() => {
          const pick = (sel) => [...document.querySelectorAll(sel)].slice(0, 3).map((el) => {
            const cs = getComputedStyle(el);
            return { delay: cs.animationDelay, dur: cs.animationDuration, opacity: parseFloat(cs.opacity) };
          });
          return { recent: pick('.not-found-list li'), pages: pick('.not-found-pages a[href]'), h1: pick('.not-found > h1') };
        })()`,
      );
      const all = [...(r.recent || []), ...(r.pages || []), ...(r.h1 || [])];
      check(
        `${label}: reduced-motion 下错峰延迟归零`,
        all.length >= 6 && all.every((x) => x.delay === '0s'),
        all.map((x) => x.delay).join(','),
      );
      check(
        `${label}: reduced-motion 下内容在 220ms 内已可见`,
        all.length >= 6 && all.every((x) => x.opacity === 1),
        `minOpacity=${Math.min(...all.map((x) => x.opacity))}`,
      );
    },
    '动效-reduced-motion 归零(404)',
  );

  // ㉑ 移动端顶部进度条随页头收起：必须用 transform 过渡（真动画），
  //    不是 transition: top —— 实测 Chrome 对 sticky 元素的 top 不做过渡，
  //    120ms 就直接跳到终态。这里验证计算 transition 是 transform、并且
  //    中途采样能拿到 0 与 -60 之间的中间值。
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(500);
      const trans = await evaluate(
        cdp,
        `(() => {
          const p = document.querySelector('.scroll-progress');
          if (!p) return { error: 'missing' };
          const cs = getComputedStyle(p);
          return { transition: cs.transition, top: cs.top };
        })()`,
      );
      check(
        `${label}: 进度条过渡属性是 transform 而非 top`,
        !!trans && !trans.error && trans.transition.includes('transform 0.28s') && !trans.transition.includes('top'),
        trans && !trans.error ? `transition=${trans.transition}` : JSON.stringify(trans),
      );

      // 逐帧采样：滚下去触发 header-hidden，观察 transform 经过中间值
      const frames = await evaluate(
        cdp,
        `(async () => {
          const p = document.querySelector('.scroll-progress');
          const out = [];
          const t0 = performance.now();
          window.scrollTo(0, 900);
          await new Promise((r) => requestAnimationFrame(r));
          for (let k = 0; k < 30; k += 1) {
            const cs = getComputedStyle(p);
            const m = cs.transform.match(/matrix\\(([^)]+)\\)/);
            out.push({ t: Math.round(performance.now() - t0), m: m ? m[1] : cs.transform });
            await new Promise((r) => requestAnimationFrame(r));
          }
          return out;
        })()`,
      );
      const nums = (frames || [])
        .map((f) => {
          const parts = String(f.m).split(',').map((s) => parseFloat(s));
          return parts.length >= 6 ? parts[5] : null;
        })
        .filter((v) => typeof v === 'number');
      const mid = nums.filter((v) => v < -1 && v > -59);
      check(
        `${label}: 进度条 transform 有真实渐进过程（采样到中间值）`,
        mid.length >= 2,
        `采样 ${nums.length} 帧，中间值 ${mid.map((v) => v.toFixed(1)).slice(0, 6).join(', ')}，末值 ${nums.length ? nums[nums.length - 1].toFixed(1) : 'n/a'}`,
      );
    },
    '动效-进度条随页头收起',
  );

  // ㉒ 归档页月份标题：挂 reveal 入场；滚动进入视口后
  //    .month-label.reveal.is-visible::after 的细线从 scaleX(0) 展开到 1
  //   （0.55s，延迟 0.12s）；首屏 is-instant 的直接是 1。
  await runPage(
    `${BASE}/archive/`,
    async (cdp, label) => {
      await sleep(600);
      const initial = await evaluate(
        cdp,
        `(() => {
          const ls = [...document.querySelectorAll('.month-label')];
          if (!ls.length) return { error: 'no-month-labels' };
          return {
            count: ls.length,
            withReveal: ls.filter((el) => el.classList.contains('reveal')).length,
            firstAfter: getComputedStyle(ls[0], '::after').transform,
          };
        })()`,
      );
      check(
        `${label}: 归档页月份标题全部挂 reveal`,
        !!initial && !initial.error && initial.count >= 4 && initial.withReveal === initial.count,
        initial ? `${initial.withReveal}/${initial.count} 带 reveal` : JSON.stringify(initial),
      );
      // 初始（未滚动）时，屏幕外的月份标题 ::after 是 scaleX(0)
      const offscreen = await evaluate(
        cdp,
        `(() => {
          const el = [...document.querySelectorAll('.month-label.reveal')].find((n) => !n.classList.contains('is-visible'));
          if (!el) return null;
          const cs = getComputedStyle(el, '::after');
          return { transform: cs.transform, transition: cs.transition };
        })()`,
      );
      check(
        `${label}: 未进入视口的月份细线保持 scaleX(0) 且带展开过渡`,
        !!offscreen &&
          typeof offscreen.transform === 'string' &&
          offscreen.transform.startsWith('matrix(0,') &&
          offscreen.transition.includes('transform 0.55s'),
        offscreen ? `tf=${offscreen.transform} tr=${offscreen.transition}` : '(no offscreen month label)',
      );

      // 滚到该月份标题附近 → is-visible → 过渡展开到 scaleX(1)
      // 先关平滑滚动：html 有 scroll-behavior: smooth，归档页越长，scrollIntoView
      // 飞得越久（实测 1584px 用了 400ms），reveal 要等元素进视口才触发，
      // 固定 900ms 的等待在长页面上会在过渡途中取样（实测卡在 0.98）。
      const target = await evaluate(
        cdp,
        `(() => {
          document.documentElement.style.scrollBehavior = 'auto';
          const el = [...document.querySelectorAll('.month-label.reveal')].find((n) => !n.classList.contains('is-visible'));
          if (!el) return null;
          el.scrollIntoView({ block: 'center' });
          return true;
        })()`,
      );
      await sleep(900);
      const after = await evaluate(
        cdp,
        `(() => {
          const el = [...document.querySelectorAll('.month-label.reveal.is-visible')].pop();
          if (!el) return null;
          const cs = getComputedStyle(el, '::after');
          return { tf: cs.transform, vis: el.classList.contains('is-visible') };
        })()`,
      );
      check(
        `${label}: 滚入视口后月份细线展开到 scaleX(1)`,
        !!target && !!after && after.vis === true && after.tf.startsWith('matrix(1,'),
        after ? `tf=${after.tf}` : JSON.stringify(after),
      );
    },
    '动效-归档月份标题入场',
  );

  // ㉓ 页脚「随便看看」：hover 时虚线下划线渐变成朱砂色（需有 text-decoration-color 过渡）。
  //    该过渡必须写在更具体的 .footer-links a 上（0,1,1 > 0,1,0），
  //    只写在 .footer-random 会被覆盖 —— 本断言用 computed transition 钉住。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const el = document.querySelector('.footer-random');
          if (!el) return { error: 'missing-footer-random' };
          const cs = getComputedStyle(el);
          return { tp: cs.transitionProperty, td: cs.transitionDuration };
        })()`,
      );
      check(
        `${label}: 页脚随机链接 hover 有下划线颜色过渡`,
        !!r && !r.error && r.tp.includes('text-decoration-color') && r.td.includes('0.15s'),
        r && !r.error ? `tp=${r.tp} td=${r.td}` : JSON.stringify(r),
      );
    },
    '动效-页脚随机链接过渡',
  );

  // ㉔ 页头字标 .wordmark hover：i 点上的「月亮」(.wordmark-i::after) 轻微放大
  //    并加深柔光（此前字标没有任何 hover 反馈）。用 CDP 真派发鼠标移动触发 :hover。
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const read = () =>
        evaluate(
          cdp,
          `(() => {
            const el = document.querySelector('.wordmark-i');
            if (!el) return { error: 'missing-wordmark' };
            const cs = getComputedStyle(el, '::after');
            return { transform: cs.transform, boxShadow: cs.boxShadow, transition: cs.transition };
          })()`,
        );
      const before = await read();
      check(
        `${label}: 月亮默认为 translateX(-50%) 且带 transform 过渡`,
        !!before &&
          !before.error &&
          before.transition.includes('transform 0.28s') &&
          before.transition.includes('box-shadow 0.28s'),
        before && !before.error ? `tf=${before.transform} tr=${before.transition}` : JSON.stringify(before),
      );

      const box = await evaluate(
        cdp,
        `(() => {
          const b = document.querySelector('.wordmark');
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`,
      );
      if (box) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
      }
      await sleep(450);
      const hovered = await read();
      check(
        `${label}: 悬停字标时月亮放大到 1.32 并加深柔光`,
        !!hovered &&
          !hovered.error &&
          hovered.transform.includes('1.32') &&
          // translateX(-50%) 必须仍在矩阵里（-2.2 左右），否则月亮会偏到 i 右侧
          /matrix\(1\.32, 0, 0, 1\.32, -[\d.]+, 0\)/.test(hovered.transform) &&
          hovered.boxShadow !== (before && before.boxShadow),
        hovered && !hovered.error ? `tf=${hovered.transform} sh=${hovered.boxShadow}` : JSON.stringify(hovered),
      );

      // 移开鼠标后恢复
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720, y: 600 });
      await sleep(450);
      const after = await read();
      check(
        `${label}: 移开鼠标后月亮恢复原大小`,
        !!after && !after.error && /matrix\(1, 0, 0, 1, -[\d.]+, 0\)/.test(after.transform),
        after && !after.error ? `tf=${after.transform}` : JSON.stringify(after),
      );
    },
    '动效-字标月亮悬停',
  );

  // ============================================================
  // 26-27 轮动效补全（2026-12-20）：刊物起笔线、抽屉对称退场、
  // 搜索空状态可点示例词、文章尾部方向反馈、柱状图数值同步淡入。
  // 任何新断言先注入故障确认会红，再恢复复跑。
  // ============================================================
  {
    // ㉕ 刊头起笔线：首页 .masthead-kicker::before 挂 rule-in（0.46s，延迟 60ms）
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const el = document.querySelector('.masthead-kicker');
            if (!el) return { error: 'missing-kicker' };
            const cs = getComputedStyle(el, '::before');
            const k = getComputedStyle(el);
            return { anim: cs.animationName, dur: cs.animationDuration, delay: cs.animationDelay, origin: cs.transformOrigin, bg: cs.backgroundColor, w: cs.width, h: cs.height, display: k.display, gap: k.columnGap };
          })()`,
        );
        check(
          `${label}: 刊头期号行前有朱砂起笔线并走 rule-in`,
          !!r && !r.error && r.anim === 'rule-in' && r.dur === '0.46s' && r.delay === '0.06s' && r.h === '2px' && r.bg === 'rgb(180, 68, 31)' && r.display === 'flex',
          r && !r.error ? `anim=${r.anim} dur=${r.dur} delay=${r.delay} ${r.w}x${r.h} bg=${r.bg} display=${r.display}` : JSON.stringify(r),
        );
      },
      '动效-刊头起笔线',
    );

    // ㉖ 栏目标签起笔线：归档页 .page-label::before 1px 朱砂短线，标题仍在页头内
    await runPage(
      `${BASE}/archive/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const el = document.querySelector('.page-label');
            if (!el) return { error: 'missing-label' };
            const cs = getComputedStyle(el, '::before');
            return { anim: cs.animationName, dur: cs.animationDuration, w: cs.width, h: cs.height, bg: cs.backgroundColor, label: el.textContent.trim() };
          })()`,
        );
        check(
          `${label}: 栏目标签起笔线（rule-in 0.42s、1px 朱砂、1.5rem 宽）`,
          !!r && !r.error && r.anim === 'rule-in' && r.dur === '0.42s' && r.h === '1px' && r.w === '24px' && r.bg === 'rgb(180, 68, 31)' && r.label === '归档',
          r && !r.error ? `anim=${r.anim} dur=${r.dur} ${r.w}x${r.h} bg=${r.bg}` : JSON.stringify(r),
        );
      },
      '动效-栏目标签起笔线',
    );

    // ㉗ 文章题头起笔线：.post-header::before rule-in 0.42s，与返回按钮不重叠
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const h = document.querySelector('.post-header');
            const b = document.querySelector('.post-back');
            if (!h || !b) return { error: 'missing' };
            const cs = getComputedStyle(h, '::before');
            const hr = h.getBoundingClientRect();
            const br = b.getBoundingClientRect();
            return { anim: cs.animationName, dur: cs.animationDuration, w: cs.width, h: cs.height, bg: cs.backgroundColor, overlap: br.top < hr.top };
          })()`,
        );
        check(
          `${label}: 文章题头有朱砂起笔线（2.25rem × 2px）且不压返回按钮`,
          !!r && !r.error && r.anim === 'rule-in' && r.dur === '0.42s' && r.w === '36px' && r.h === '2px' && r.bg === 'rgb(180, 68, 31)' && r.overlap === false,
          r && !r.error ? `anim=${r.anim} dur=${r.dur} ${r.w}x${r.h} overlap=${r.overlap}` : JSON.stringify(r),
        );
      },
      '动效-文章题头起笔线',
    );

    // ㉘ 阅读页（关于）题头短线也走 rule-in；reduced-motion 下归零
    await runPage(
      `${BASE}/about/`,
      async (cdp, label) => {
        const read = () =>
          evaluate(
            cdp,
            `(() => {
              const cs = getComputedStyle(document.querySelector('.reading .page-head'), '::before');
              return { anim: cs.animationName, dur: cs.animationDuration, delay: cs.animationDelay, transform: cs.transform };
            })()`,
          );
        const full = await read();
        check(
          `${label}: 阅读页题头短线挂 rule-in 0.42s`,
          !!full && full.anim === 'rule-in' && full.dur === '0.42s',
          full ? `anim=${full.anim} dur=${full.dur}` : JSON.stringify(full),
        );
        await cdp.send('Emulation.setEmulatedMedia', {
          media: 'screen',
          features: [
            { name: 'prefers-color-scheme', value: 'light' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
          ],
        });
        await sleep(220);
        const reduced = await read();
        check(
          `${label}: reduced-motion 下起笔线瞬间到位（时长 ≤ 0.01s、终态 scaleX(1)）`,
          // Chrome 把 0.01ms 序列化为 "1e-05s"，所以按秒解析上限而不是比字符串
          !!reduced && parseFloat(reduced.dur) * (reduced.dur.endsWith('ms') ? 0.001 : 1) <= 0.01 && reduced.transform === 'matrix(1, 0, 0, 1, 0, 0)',
          reduced ? `dur=${reduced.dur} tf=${reduced.transform}` : JSON.stringify(reduced),
        );
      },
      '动效-阅读题头短线',
    );

    // ㉙ 柱状图数值随柱子生长淡入（year-value-in 0.36s，延迟 --i*30ms+180ms）
    await runPage(
      `${BASE}/archive/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const vals = [...document.querySelectorAll('.year-chart-value')];
            if (vals.length < 3) return { error: 'few-values', count: vals.length };
            return vals.slice(0, 3).map((v) => {
              const cs = getComputedStyle(v);
              return { anim: cs.animationName, dur: cs.animationDuration, delay: cs.animationDelay, i: v.style.getPropertyValue('--i') };
            });
          })()`,
        );
        check(
          `${label}: 柱顶数值挂 year-value-in 0.36s 且按 --i 错峰（0.36s/0.39s/0.42s）`,
          Array.isArray(r) && r.length >= 3 && r.every((x) => x.anim === 'year-value-in' && x.dur === '0.36s') && r[0].delay === '0.36s' && r[1].delay === '0.39s' && r[2].delay === '0.42s',
          Array.isArray(r) ? r.map((x) => `i=${x.i} delay=${x.delay}`).join(' | ') : JSON.stringify(r),
        );
      },
      '动效-柱状图数值同步淡入',
    );

    // ㉚ 移动端抽屉退场：关闭时遮罩淡出（backdrop-out 0.18s）而不是瞬隐；结束后 hidden
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
        await sleep(400);
        const r = await evaluate(
          cdp,
          `(async () => {
            const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
            const toggle = document.querySelector('.toc-toggle');
            const backdrop = document.querySelector('.toc-backdrop');
            if (!toggle || !backdrop) return { error: 'missing' };
            toggle.click();
            await sleep(300);
            const opened = { hidden: backdrop.hidden };
            toggle.click();
            await sleep(70);
            const cs = getComputedStyle(backdrop);
            const mid = {
              hidden: backdrop.hidden,
              closing: backdrop.classList.contains('closing'),
              anim: cs.animationName,
              dur: cs.animationDuration,
              opacity: parseFloat(cs.opacity),
            };
            await sleep(350);
            const end = { hidden: backdrop.hidden, closing: backdrop.classList.contains('closing') };
            return { opened, mid, end };
          })()`,
        );
        check(
          `${label}: 关闭抽屉时遮罩先播 backdrop-out 淡出（不瞬隐）`,
          !!r && !r.error && r.opened.hidden === false && r.mid.hidden === false && r.mid.closing === true && r.mid.anim === 'backdrop-out' && r.mid.dur === '0.18s' && r.mid.opacity > 0 && r.mid.opacity < 1,
          r && !r.error ? `mid hidden=${r.mid.hidden} closing=${r.mid.closing} anim=${r.mid.anim} dur=${r.mid.dur} opacity=${r.mid.opacity}` : JSON.stringify(r),
        );
        check(
          `${label}: 退场结束后遮罩重新 hidden`,
          !!r && !r.error && r.end.hidden === true && r.end.closing === false,
          r && !r.error ? `hidden=${r.end.hidden} closing=${r.end.closing}` : JSON.stringify(r),
        );
      },
      '动效-抽屉对称退场',
    );

    // ㉛ 抽屉快速关→开：旧收尾不能把已重开的遮罩藏掉
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
        await sleep(400);
        const r = await evaluate(
          cdp,
          `(async () => {
            const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
            const toggle = document.querySelector('.toc-toggle');
            const backdrop = document.querySelector('.toc-backdrop');
            const rail = document.querySelector('.toc-rail');
            toggle.click();
            await sleep(260);
            toggle.click();
            await sleep(40);
            toggle.click();
            await sleep(320);
            return { open: rail.classList.contains('open'), hidden: backdrop.hidden, closing: backdrop.classList.contains('closing'), opacity: parseFloat(getComputedStyle(backdrop).opacity) };
          })()`,
        );
        check(
          `${label}: 关→立即重开后，过期定时器不再藏掉遮罩`,
          !!r && r.open === true && r.hidden === false && r.closing === false && r.opacity === 1,
          r ? `open=${r.open} hidden=${r.hidden} closing=${r.closing} opacity=${r.opacity}` : JSON.stringify(r),
        );
      },
      '动效-抽屉快速重开',
    );

    // ㉜ 搜索空状态的示例词：五个按钮，点击后填入输入框、触发搜索并保持焦点
    await runPage(
      `${BASE}/search/`,
      async (cdp, label) => {
        await sleep(700);
        const before = await evaluate(
          cdp,
          `(() => ({ hidden: document.getElementById('search-empty').hidden, words: [...document.querySelectorAll('.search-suggest-word')].map((b) => b.textContent.trim()) }))()`,
        );
        check(
          `${label}: 搜索空状态有 5 个可点示例词`,
          !!before && before.hidden === false && before.words.length === 5 && before.words[0] === 'PowerShell',
          before ? `words=${before.words.join(',')}` : JSON.stringify(before),
        );
        await evaluate(cdp, `document.querySelector('.search-suggest-word').click()`);
        await sleep(450);
        const after = await evaluate(
          cdp,
          `(() => ({ value: document.getElementById('search-input').value, rows: document.querySelectorAll('#search-results .post-row').length, meta: document.getElementById('search-meta').textContent, emptyHidden: document.getElementById('search-empty').hidden, focused: document.activeElement === document.getElementById('search-input'), query: location.search }))()`,
        );
        check(
          `${label}: 点击示例词后立即检索并回填输入框`,
          !!after && after.value === 'PowerShell' && after.rows >= 1 && after.meta.includes('找到') && after.emptyHidden === true && after.focused === true && after.query.includes('PowerShell'),
          after ? `value=${after.value} rows=${after.rows} emptyHidden=${after.emptyHidden} focused=${after.focused}` : JSON.stringify(after),
        );
      },
      '动效/交互-搜索示例词',
    );

    // ㉝ 相关文章行首细条：默认为 scaleY(0)，悬停展开到 1（真派发鼠标事件）
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        await evaluate(cdp, `document.documentElement.style.scrollBehavior='auto'; window.scrollTo(0, document.documentElement.scrollHeight);`);
        await sleep(500);
        const base = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.related-list a'); if (!a) return null; const cs = getComputedStyle(a, '::before'); const r = a.getBoundingClientRect(); return { tf: cs.transform, w: cs.width, bg: cs.backgroundColor, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
        );
        check(
          `${label}: 相关文章行首细条默认收起（scaleY(0)，2px 朱砂）`,
          // scaleY(0) 的矩阵是 matrix(1, 0, 0, 0, 0, 0)：看纵向缩放分量 d 是否归零
          !!base && /^matrix\(1, 0, 0, 0,/.test(base.tf) && base.w === '2px' && base.bg === 'rgb(180, 68, 31)',
          base ? `tf=${base.tf} w=${base.w} bg=${base.bg}` : JSON.stringify(base),
        );
        if (base) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: base.x, y: base.y });
        }
        await sleep(380);
        const hovered = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.related-list a'); if (!a) return null; const cs = getComputedStyle(a, '::before'); return { tf: cs.transform, opacity: cs.opacity }; })()`,
        );
        check(
          `${label}: 悬停相关文章时行首细条展开到 scaleY(1)`,
          !!hovered && hovered.tf.startsWith('matrix(1,') && hovered.opacity === '1',
          hovered ? `tf=${hovered.tf}` : JSON.stringify(hovered),
        );
      },
      '动效-相关文章行首细条',
    );

    // ㉞ 上下篇方向反馈：newer 向左微移并露 ←；older 向右微移并露 →
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        await evaluate(cdp, `document.documentElement.style.scrollBehavior='auto'; window.scrollTo(0, document.documentElement.scrollHeight);`);
        await sleep(500);
        const hover = async (sel) => {
          const box = await evaluate(
            cdp,
            `(() => { const a = document.querySelector(${JSON.stringify(sel)}); if (!a) return null; const r = a.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
          );
          if (!box) return null;
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
          await sleep(380);
          return evaluate(
            cdp,
            `(() => { const a = document.querySelector(${JSON.stringify(sel)}); if (!a) return null; const cs = getComputedStyle(a); const dir = getComputedStyle(a.querySelector('.post-nav-dir'), '::before'); return { tf: cs.transform, color: cs.color, dirContent: dir.content, dirOpacity: dir.opacity, dirPos: dir.position }; })()`,
          );
        };
        const newer = await hover('.post-nav-link.newer');
        check(
          `${label}: 悬停「更新的文章」：卡片向左微移（-2,-1）并露出向左箭头`,
          !!newer && newer.tf === 'matrix(1, 0, 0, 1, -2, -1)' && newer.dirOpacity === '1' && newer.dirContent.includes('←') && newer.dirPos === 'absolute',
          newer ? `tf=${newer.tf} arrow=${newer.dirContent} opacity=${newer.dirOpacity}` : JSON.stringify(newer),
        );
        const older = await hover('.post-nav-link.older');
        check(
          `${label}: 悬停「更早的文章」：卡片向右微移（2,-1）并露出向右箭头`,
          !!older && older.tf === 'matrix(1, 0, 0, 1, 2, -1)' && older.dirOpacity === '1' && older.dirContent.includes('→') && older.dirPos === 'absolute',
          older ? `tf=${older.tf} arrow=${older.dirContent} opacity=${older.dirOpacity}` : JSON.stringify(older),
        );
      },
      '动效-上下篇方向反馈',
    );

    // ㉟ 页脚随机阅读：悬停上提 1px 且 transform 有 0.15s 过渡
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        await evaluate(cdp, `document.documentElement.style.scrollBehavior='auto'; window.scrollTo(0, document.documentElement.scrollHeight);`);
        await sleep(500);
        const box = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.footer-random'); if (!a) return null; const r = a.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
        );
        if (box) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await sleep(380);
        const r = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.footer-random'); if (!a) return null; const cs = getComputedStyle(a); return { tf: cs.transform, tp: cs.transitionProperty, td: cs.transitionDuration }; })()`,
        );
        check(
          `${label}: 悬停「随便看看」时上提 1px 且过渡含 transform 0.15s`,
          !!r && r.tf === 'matrix(1, 0, 0, 1, 0, -1)' && r.tp.includes('transform') && r.td.includes('0.15s'),
          r ? `tf=${r.tf} tp=${r.tp}` : JSON.stringify(r),
        );
      },
      '动效-页脚随机阅读悬停',
    );

    // ㊱ 代码复制失败：图标按钮抖动（copy-fail-shake 0.34s），失败态 class 仍正确标注
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        await evaluate(
          cdp,
          `(() => { try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied'); } }, configurable: true }); } catch (e) {} })()`,
        );
        await evaluate(cdp, `(() => { const b = document.querySelector('.code-copy'); if (b) b.click(); })()`);
        await sleep(90);
        const r = await evaluate(
          cdp,
          `(() => { const b = document.querySelector('.code-copy'); if (!b) return null; const cs = getComputedStyle(b); return { cls: b.className, anim: cs.animationName, dur: cs.animationDuration }; })()`,
        );
        check(
          `${label}: 代码复制失败时按钮挂 copy-fail-shake 0.34s`,
          !!r && r.cls.includes('copy-failed') && r.anim === 'copy-fail-shake' && r.dur === '0.34s',
          r ? `cls=${r.cls} anim=${r.anim} dur=${r.dur}` : JSON.stringify(r),
        );
      },
      '动效-复制失败抖动',
    );
  }

  // ============================================================
  // 第二轮动效补全（2026-12-20）：山月徽记一笔画入场、搜索弹层键盘
  // 激活态、目录悬停/激活底、修订行分隔；同样逐条先心里有故障注入目标。
  // ============================================================
  {
    // ㊲ 首页山月徽记：山脊 / 轨道分别挂 moon-draw（0.92s，轨道延迟 0.14s），
    //    基线淡入 0.42s 延迟 0.5s。pathLength=1 归一后 dashoffset 1→0。
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const pick = (sel) => {
              const el = document.querySelector(sel);
              if (!el) return null;
              const cs = getComputedStyle(el);
              return { anim: cs.animationName, dur: cs.animationDuration, delay: cs.animationDelay, dasharray: cs.strokeDasharray, dashoffset: cs.strokeDashoffset };
            };
            return { ridge: pick('.masthead-moon .moon-mark-ridge'), orbit: pick('.masthead-moon .moon-mark-orbit'), base: pick('.masthead-moon .moon-mark-base') };
          })()`,
        );
        check(
          `${label}: 山脊与轨道挂 moon-draw 0.92s，轨道晚 0.14s 起笔`,
          !!r && !!r.ridge && !!r.orbit && r.ridge.anim === 'moon-draw' && r.ridge.dur === '0.92s' && r.ridge.delay === '0s' && r.orbit.anim === 'moon-draw' && r.orbit.delay === '0.14s' && r.ridge.dasharray === '1px',
          r && r.ridge && r.orbit ? `ridge ${r.ridge.anim} ${r.ridge.dur}/${r.ridge.delay} | orbit ${r.orbit.anim}/${r.orbit.delay}` : JSON.stringify(r),
        );
        check(
          `${label}: 基线挂 moon-base-in 0.42s 延迟 0.5s，动画结束后完整可见`,
          // dashoffset 在动画收尾一帧里可能是 1.23e-05px 这类浮点尾数，按数值容差判到位
          !!r && !!r.base && r.base.anim === 'moon-base-in' && r.base.dur === '0.42s' && r.base.delay === '0.5s' && r.ridge && r.orbit && Math.abs(parseFloat(r.ridge.dashoffset)) <= 0.01 && Math.abs(parseFloat(r.orbit.dashoffset)) <= 0.01 && Math.abs(parseFloat(r.ridge.dasharray)) <= 1.01,
          r ? `base ${r.base && r.base.anim} ${r.base && r.base.dur} delay=${r.base && r.base.delay} dashoffset=${r.ridge && r.ridge.dashoffset}/${r.orbit && r.orbit.dashoffset}` : JSON.stringify(r),
        );
      },
      '动效-山月徽记一笔画入场',
    );

    // ㊳ 徽记描线只作用于首页刊头：文章页小印记保持静止（无 moon-draw）
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const el = document.querySelector('.post-imprint-mark .moon-mark-ridge');
            if (!el) return { error: 'missing-imprint' };
            const cs = getComputedStyle(el);
            return { anim: cs.animationName, dasharray: cs.strokeDasharray };
          })()`,
        );
        check(
          `${label}: 文章页小印记不参与描线入场`,
          !!r && !r.error && r.anim === 'none' && r.dasharray === 'none',
          r && !r.error ? `anim=${r.anim} dasharray=${r.dasharray}` : JSON.stringify(r),
        );
      },
      '动效-小印记保持静止',
    );

    // ㊴ 徽记入场在 reduced-motion 下彻底停用（animation:none），但图形完整（dashoffset 0 / opacity 1）
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        await cdp.send('Emulation.setEmulatedMedia', {
          media: 'screen',
          features: [
            { name: 'prefers-color-scheme', value: 'light' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
          ],
        });
        await cdp.send('Page.reload');
        await sleep(260);
        const r = await evaluate(
          cdp,
          `(() => {
            const pick = (sel) => {
              const el = document.querySelector(sel);
              if (!el) return null;
              const cs = getComputedStyle(el);
              return { anim: cs.animationName, dashoffset: cs.strokeDashoffset, opacity: cs.opacity };
            };
            return { ridge: pick('.masthead-moon .moon-mark-ridge'), orbit: pick('.masthead-moon .moon-mark-orbit'), base: pick('.masthead-moon .moon-mark-base') };
          })()`,
        );
        check(
          `${label}: reduced-motion 下描线动画停用且图形完整`,
          !!r && !!r.ridge && !!r.orbit && r.ridge.anim === 'none' && r.orbit.anim === 'none' && r.base.anim === 'none' && r.ridge.dashoffset === '0px' && r.orbit.dashoffset === '0px' && r.base.opacity === '1',
          r ? `ridge ${r.ridge.anim}/${r.ridge.dashoffset} orbit ${r.orbit.anim}/${r.orbit.dashoffset} base ${r.base.anim}/${r.base.opacity}` : JSON.stringify(r),
        );
      },
      '动效-徽记 reduced-motion 停用',
    );

    // ㊵ 搜索弹层键盘激活项：ArrowDown 后 .active 左侧长出 2px 朱砂条，标题变朱砂
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        await evaluate(
          cdp,
          `(() => { const i = document.querySelector('.header-search-input'); i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        await sleep(650);
        await evaluate(
          cdp,
          `(() => { const i = document.querySelector('.header-search-input'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); })()`,
        );
        await sleep(300);
        const r = await evaluate(
          cdp,
          `(() => {
            const a = document.querySelector('.search-popover-item.active');
            if (!a) return { error: 'no-active' };
            const b = getComputedStyle(a, '::before');
            const t = getComputedStyle(a.querySelector('.search-popover-title'));
            const first = a.parentElement && a.parentElement.parentElement ? a.parentElement.parentElement.querySelector('.search-popover-item:not(.active)') : null;
            const fb = first ? getComputedStyle(first, '::before') : null;
            return { beforeTf: b.transform, beforeBg: b.backgroundColor, beforeW: b.width, titleColor: t.color, inactiveTf: fb ? fb.transform : null };
          })()`,
        );
        check(
          `${label}: 键盘激活的搜索项有朱砂细条与朱砂标题，未激活项没有`,
          !!r && !r.error && /^matrix\(1, 0, 0, 1,/.test(r.beforeTf) && r.beforeBg === 'rgb(180, 68, 31)' && r.beforeW === '2px' && r.titleColor === 'rgb(180, 68, 31)' && r.inactiveTf && /^matrix\(1, 0, 0, 0,/.test(r.inactiveTf),
          r && !r.error ? `active=${r.beforeTf} ${r.beforeBg} title=${r.titleColor} inactive=${r.inactiveTf}` : JSON.stringify(r),
        );
      },
      '动效-搜索弹层键盘激活条',
    );

    // ㊶ 目录激活与悬停底：激活项朱砂字 + 70% 暖底，悬停未激活项有 55% 暖底
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        await evaluate(
          cdp,
          `(() => { const el = document.getElementById('主题切换'); if (el) { const y = window.scrollY + el.getBoundingClientRect().top - window.innerHeight * 0.2; window.scrollTo(0, y); } })()`,
        );
        await sleep(800);
        const active = await evaluate(
          cdp,
          `(() => {
            const a = document.querySelector('.toc-list a.active');
            if (!a) return { error: 'no-active' };
            const cs = getComputedStyle(a);
            return { color: cs.color, bg: cs.backgroundColor, radius: cs.borderRadius };
          })()`,
        );
        check(
          `${label}: 目录激活项带圆角暖底且文字为朱砂`,
          !!active && !active.error && active.color === 'rgb(180, 68, 31)' && active.bg.includes('0.7') && active.radius === '6px',
          active && !active.error ? `color=${active.color} bg=${active.bg} radius=${active.radius}` : JSON.stringify(active),
        );
        const box = await evaluate(
          cdp,
          `(() => { const a = [...document.querySelectorAll('.toc-list a')].find((x) => !x.classList.contains('active')); if (!a) return null; const r = a.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
        );
        if (box) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await sleep(320);
        const hovered = await evaluate(
          cdp,
          `(() => { const a = [...document.querySelectorAll('.toc-list a')].find((x) => x.matches(':hover')); if (!a) return null; const cs = getComputedStyle(a); return { color: cs.color, bg: cs.backgroundColor }; })()`,
        );
        check(
          `${label}: 悬停未激活目录项时文字转墨色并浮出浅暖底`,
          !!hovered && hovered.color === 'rgb(36, 31, 24)' && hovered.bg.includes('0.55'),
          hovered ? `color=${hovered.color} bg=${hovered.bg}` : JSON.stringify(hovered),
        );
      },
      '动效-目录激活与悬停底',
    );

    // ㊷ 文章底部修订记录：虚线分隔出「首次发布」元信息区
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const el = document.querySelector('.post-revision');
            if (!el) return null;
            const cs = getComputedStyle(el);
            const b = getComputedStyle(el, '::before');
            return { position: cs.position, style: b.borderTopStyle, width: b.borderTopWidth, top: b.top, elTop: b.position === 'absolute' ? 'abs' : b.position };
          })()`,
        );
        check(
          `${label}: 修订记录上方有绝对定位的 1px 虚线分隔（不占流、不改盒高）`,
          !!r && r.position === 'relative' && r.style === 'dashed' && r.width === '1px' && r.top === '-7px',
          r ? `${r.width} ${r.style} top=${r.top}` : JSON.stringify(r),
        );
      },
      'UI-文章修订记录分隔',
    );
  }

  // ============================================================
  // 第三轮（2026-12-20）：首页收尾入口的可点线索、系列内导航方向反馈。
  // ============================================================
  {
    // ㊸ 首页「全部主题」收尾链接：默认可点（下划线 + ink-2），悬停转朱砂
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.documentElement.scrollHeight);`);
        await sleep(400);
        const base = await evaluate(
          cdp,
          `(() => {
            const a = document.querySelector('.topic-all a');
            if (!a) return null;
            const cs = getComputedStyle(a);
            return { color: cs.color, line: cs.textDecorationLine, style: cs.textDecorationStyle, thickness: cs.textDecorationThickness, offset: cs.textUnderlineOffset, before: getComputedStyle(a, '::after').content };
          })()`,
        );
        check(
          `${label}: 「全部主题」入口默认可辨（下划线 + ink-2），不挂伪元素尾巴`,
          !!base && base.color === 'rgb(87, 79, 68)' && base.line === 'underline' && base.before === 'none',
          base ? `color=${base.color} line=${base.line} ::after=${base.before}` : JSON.stringify(base),
        );
        const box = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.topic-all a'); if (!a) return null; const r = a.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
        );
        if (box) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await sleep(320);
        const hover = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.topic-all a'); if (!a) return null; const cs = getComputedStyle(a); return { color: cs.color, decoColor: cs.textDecorationColor }; })()`,
        );
        check(
          `${label}: 悬停「全部主题」时文字与下划线一起转朱砂`,
          !!hover && hover.color === 'rgb(180, 68, 31)' && hover.decoColor === 'rgb(180, 68, 31)',
          hover ? `color=${hover.color} deco=${hover.decoColor}` : JSON.stringify(hover),
        );
      },
      'UI-首页全部主题入口',
    );

    // ㊹ 首页「全部专题 · 全部系列」：两个链接均具可点样式；分隔点两侧文本空白正常（不受伪元素/弹性盒影响）
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const p = document.querySelector('.trails-all');
            if (!p) return null;
            const links = [...p.querySelectorAll('a')];
            const span = p.querySelector('span');
            return {
              texts: links.map((a) => a.textContent.trim()),
              lines: links.map((a) => getComputedStyle(a).textDecorationLine),
              afterContent: links.map((a) => getComputedStyle(a, '::after').content),
              display: links.map((a) => getComputedStyle(a).display),
              spanWidth: span ? +span.getBoundingClientRect().width.toFixed(1) : null,
              // 两个链接之间的总空白：span 「 · 」含它两侧的空格，自己的盒子
              // 就横跨整段留白，所以量 a2.left - a1.right，不能量 span.right → a2.left。
              gapBetweenLinks: links[1] ? +(links[1].getBoundingClientRect().left - links[0].getBoundingClientRect().right).toFixed(1) : null,
              spanInsideGap: span && links[1] ? span.getBoundingClientRect().left >= links[0].getBoundingClientRect().right - 0.5 && span.getBoundingClientRect().right <= links[1].getBoundingClientRect().left + 0.5 : null,
            };
          })()`,
        );
        check(
          `${label}: 全部专题/全部系列两链接都有下划线，不插伪元素箭头`,
          !!r && r.texts.join('|') === '全部专题|全部系列' && r.lines.every((x) => x === 'underline') && r.afterContent.every((x) => x === 'none'),
          r ? `texts=${r.texts.join('|')} lines=${r.lines.join(',')} after=${r.afterContent.join(',')}` : JSON.stringify(r),
        );
        check(
          `${label}: 「 · 」分隔点在两链接之间且两侧留白未被折叠`,
          !!r && r.gapBetweenLinks !== null && r.gapBetweenLinks > 2 && r.spanInsideGap === true && r.display.every((x) => x === 'inline'),
          r ? `gap=${r.gapBetweenLinks}px spanW=${r.spanWidth} inside=${r.spanInsideGap} display=${r.display.join(',')}` : JSON.stringify(r),
        );
      },
      'UI-首页全部专题入口',
    );

    // ㊺ 文章底部系列内「系列上一篇/下一篇」：悬停变色并沿方向轻移，补全此前零反馈的导航
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.documentElement.scrollHeight);`);
        await sleep(500);
        const read = async (sel) => {
          const box = await evaluate(
            cdp,
            `(() => { const a = document.querySelector(${JSON.stringify(sel)}); if (!a) return null; const r = a.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
          );
          if (!box) return { missing: true };
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
          await sleep(360);
          return evaluate(
            cdp,
            `(() => { const a = document.querySelector(${JSON.stringify(sel)}); if (!a) return null; const cs = getComputedStyle(a); const d = getComputedStyle(a.querySelector('.post-series-step-dir')); return { color: cs.color, tf: cs.transform, dirColor: d.color }; })()`,
          );
        };
        const prev = await read('.post-series-step.prev');
        check(
          `${label}: 悬停「系列上一篇」变朱砂并向左微移 2px`,
          !!prev && !prev.missing && prev.color === 'rgb(180, 68, 31)' && prev.dirColor === 'rgb(180, 68, 31)' && prev.tf === 'matrix(1, 0, 0, 1, -2, 0)',
          JSON.stringify(prev),
        );
      },
      '动效-系列内导航反馈',
    );
  }

  // ============================================================
  // 第四轮（2026-12-20）：移动端目录抽屉焦点管理与 Tab 循环、返回按钮箭头方向反馈。
  // ============================================================
  {
    // ㊻ 打开抽屉：焦点自动进入第一项；Tab 在面板内循环；Esc 关闭后焦点回到触发按钮；
    //    焦点移动不把背景滚偏（preventScroll）。
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
        await sleep(350);
        await evaluate(cdp, `window.scrollTo(0, 500)`);
        await sleep(200);
        const active = () => evaluate(
          cdp,
          `(() => { const a = document.activeElement; return { tag: a && a.tagName, id: a && a.id, inPanel: !!(a && a.closest && a.closest('#toc-panel')), text: (a && a.textContent || '').trim().slice(0, 24), expanded: document.getElementById('toc-toggle').getAttribute('aria-expanded'), scrollY: Math.round(window.scrollY) }; })()`,
        );
        await evaluate(cdp, `document.getElementById('toc-toggle').click()`);
        await sleep(360);
        const opened = await active();
        check(
          `${label}: 打开目录抽屉后焦点进入第一项且背景不滚动`,
          !!opened && opened.inPanel === true && opened.text === '为什么是 Astro' && opened.expanded === 'true' && opened.scrollY === 500,
          JSON.stringify(opened),
        );
        // 锁滚动时 html overflow 变 hidden：若无 stable gutter，滚动条消失会让内容区
        // 变宽、正文重排，滚动锚定把 scrollY 往回拉（CI Linux Chrome 实测 500→383）。
        // 这里直接量：抽屉打开/关闭时内容宽度（clientWidth 内部宽）不应变化。
        const gutterOpen = await evaluate(
          cdp,
          `(() => { const de = document.documentElement; const cs = getComputedStyle(de); return { bodyW: Math.round(document.body.getBoundingClientRect().width), gutter: cs.scrollbarGutter, sh: de.scrollHeight }; })()`,
        );
        await sleep(300);
        const gutterStill = await evaluate(
          cdp,
          `(() => { const de = document.documentElement; return { y: Math.round(window.scrollY), bodyW: Math.round(document.body.getBoundingClientRect().width) }; })()`,
        );
        check(
          `${label}: 抽屉锁滚动时保留滚动条槽位，背景内容宽度与滚动位置不因锁滚动而变`,
          !!gutterOpen && gutterOpen.gutter === 'stable' && gutterOpen.bodyW === (gutterStill && gutterStill.bodyW) && gutterStill.y === 500,
          gutterOpen ? `gutter=${gutterOpen.gutter} bodyW=${gutterOpen.bodyW} y=${gutterStill && gutterStill.y}` : JSON.stringify(gutterOpen),
        );
        // 末项 Tab 回卷到首项
        await evaluate(cdp, `(() => { const a = [...document.querySelectorAll('#toc-panel a')]; a[a.length - 1].focus({ preventScroll: true }); })()`);
        await sleep(80);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
        await sleep(140);
        const wrapped = await active();
        check(
          `${label}: 抽屉末项按 Tab 回到首项（焦点不逃到被遮罩的背景）`,
          !!wrapped && wrapped.inPanel === true && wrapped.text === '为什么是 Astro',
          JSON.stringify(wrapped),
        );
        // 首项 Shift+Tab 绕回末项
        await evaluate(cdp, `document.querySelector('#toc-panel a').focus({ preventScroll: true })`);
        await sleep(80);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
        await sleep(140);
        const wrappedBack = await active();
        check(
          `${label}: 抽屉首项按 Shift+Tab 绕回末项`,
          !!wrappedBack && wrappedBack.inPanel === true && wrappedBack.tag === 'A' && wrappedBack.text === '一些心得',
          JSON.stringify(wrappedBack),
        );
        // Esc 关闭并把焦点还给触发按钮
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await sleep(320);
        const closed = await active();
        check(
          `${label}: Esc 关闭抽屉后焦点回到「目录」按钮`,
          !!closed && closed.id === 'toc-toggle' && closed.expanded === 'false' && closed.scrollY === 500,
          JSON.stringify(closed),
        );
      },
      '交互-目录抽屉焦点管理',
    );

    // ㊻b 关闭抽屉归还焦点时，即使触发按钮此刻在视口上方，也不能被 scrollGuard 滚回视口
    //（CI Linux Chrome 实测 scrollY 500→383 的根因；Windows 用 y=620 可稳定复现）。
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
        await sleep(350);
        await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, 620);`);
        await sleep(220);
        const before = await evaluate(cdp, `(() => { const r = document.getElementById('toc-toggle').getBoundingClientRect(); return { y: Math.round(window.scrollY), bottom: Math.round(r.bottom) }; })()`);
        await evaluate(cdp, `document.getElementById('toc-toggle').click()`);
        await sleep(340);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await sleep(340);
        const after = await evaluate(cdp, `(() => ({ y: Math.round(window.scrollY), active: document.activeElement && document.activeElement.id }))()`);
        check(
          `${label}: 触发按钮在视口上方时，Esc 关闭抽屉还焦点仍保持原滚动位置`,
          !!before && before.bottom < 0 && !!after && after.active === 'toc-toggle' && after.y === 620,
          `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
        );
      },
      '交互-关闭抽屉不因归还焦点滚动页面',
    );

    // ㊼ 返回按钮：悬停时左侧箭头向左微移 2px，颜色转朱砂（真实鼠标命中，与字标月亮断言同法）
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        const base = await evaluate(
          cdp,
          `(() => { const b = document.querySelector('.post-back'); if (!b) return null; const s = b.querySelector('svg'); return { tf: getComputedStyle(s).transform, color: getComputedStyle(b).color, transition: getComputedStyle(s).transition }; })()`,
        );
        check(
          `${label}: 返回按钮箭头默认为原位置且带 0.15s 位移过渡`,
          !!base && base.tf === 'none' && base.color === 'rgb(87, 79, 68)' && base.transition.includes('transform 0.15s'),
          base ? `tf=${base.tf} color=${base.color} tr=${base.transition}` : JSON.stringify(base),
        );
        const box = await evaluate(
          cdp,
          `(() => { const b = document.querySelector('.post-back'); const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
        );
        if (box) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await sleep(380);
        const hovered = await evaluate(
          cdp,
          `(() => { const b = document.querySelector('.post-back'); const s = b.querySelector('svg'); return { tf: getComputedStyle(s).transform, color: getComputedStyle(b).color, bg: getComputedStyle(b).backgroundColor }; })()`,
        );
        check(
          `${label}: 悬停返回按钮时箭头向左微移 2px 且文字转朱砂`,
          !!hovered && /matrix\(1, 0, 0, 1, -2, 0\)/.test(hovered.tf) && hovered.color === 'rgb(180, 68, 31)' && hovered.bg === 'rgb(239, 231, 213)',
          hovered ? `tf=${hovered.tf} color=${hovered.color} bg=${hovered.bg}` : JSON.stringify(hovered),
        );
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 500 });
        await sleep(380);
        const after = await evaluate(cdp, `(() => { const b = document.querySelector('.post-back'); return { tf: getComputedStyle(b.querySelector('svg')).transform, color: getComputedStyle(b).color }; })()`);
        check(
          `${label}: 移开鼠标后箭头与颜色复位`,
          !!after && after.tf === 'none' && after.color === 'rgb(87, 79, 68)',
          after ? `tf=${after.tf} color=${after.color}` : JSON.stringify(after),
        );
      },
      '动效-返回按钮箭头反馈',
    );
  }

  // ============================================================
  // 第五轮（2026-12-20）：回到顶部浮动按钮——首屏隐藏、滚动出现且可聚焦、
  // 悬停转朱砂并上提箭头、点击平滑回顶并还焦点给正文、reduced-motion 瞬跳、打印隐藏。
  // ============================================================
  {
    // ㊽ 默认（文章顶部）：按钮不可见、不可 Tab；滚过阈值后可见且可聚焦
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        const read = () =>
          evaluate(
            cdp,
            `(() => {
              const b = document.getElementById('back-to-top');
              if (!b) return { error: 'missing' };
              const cs = getComputedStyle(b);
              const svg = b.querySelector('svg');
              return { cls: b.className, vis: cs.visibility, opacity: parseFloat(cs.opacity), tabIndex: b.tabIndex, aria: b.getAttribute('aria-label'), svgTf: svg ? getComputedStyle(svg).transform : null, w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) };
            })()`,
          );
        const top = await read();
        check(
          `${label}: 回到顶部按钮初始隐藏、不占 Tab 顺序且为 44×44`,
          !!top && !top.error && top.cls === 'back-to-top' && top.vis === 'hidden' && top.opacity === 0 && top.tabIndex === -1 && top.aria === '回到顶部' && top.w === 44 && top.h === 44,
          JSON.stringify(top),
        );
        await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, 800);`);
        await sleep(420);
        const shown = await read();
        check(
          `${label}: 向下滚过 640px 后按钮可见且进入 Tab 顺序`,
          !!shown && shown.cls.includes('visible') && shown.vis === 'visible' && shown.opacity === 1 && shown.tabIndex === 0,
          JSON.stringify(shown),
        );
        // 悬停：文字转朱砂、箭头整体上移 2px（基础已是正上方 ↑，不能倒转成 →）
        const box = await evaluate(
          cdp,
          `(() => { const r = document.getElementById('back-to-top').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
        );
        if (box) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await sleep(400);
        const hover = await read();
        check(
          `${label}: 悬停回到顶部时变朱砂且箭头向上轻提（保持正上方朝向）`,
          !!hover && hover.svgTf === 'matrix(0, 1, -1, 0, 0, -2)',
          hover ? `svgTf=${hover.svgTf}` : JSON.stringify(hover),
        );
        // 点击：平滑回顶、按钮隐藏、焦点落到主内容
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600, y: 500 });
        await evaluate(cdp, `document.getElementById('back-to-top').click()`);
        await sleep(1500);
        const end = await read();
        const pos = await evaluate(cdp, `({ y: Math.round(window.scrollY), active: document.activeElement && (document.activeElement.id || document.activeElement.tagName) })`);
        check(
          `${label}: 点击后回到页面顶部，按钮隐藏，焦点回到正文 main`,
          !!end && end.vis === 'hidden' && end.tabIndex === -1 && pos.y === 0 && pos.active === 'main',
          `${JSON.stringify(end)} pos=${JSON.stringify(pos)}`,
        );
      },
      '交互-回到顶部按钮',
    );

    // ㊾ 关闭/极短页不出现；reduced-motion 点击瞬时到顶；打印时隐藏
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        await cdp.send('Emulation.setEmulatedMedia', {
          media: 'screen',
          features: [
            { name: 'prefers-color-scheme', value: 'light' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
          ],
        });
        await cdp.send('Page.reload');
        await sleep(700);
        await evaluate(cdp, `window.scrollTo(0, 900)`);
        await sleep(350);
        await evaluate(cdp, `document.getElementById('back-to-top').click()`);
        await sleep(120);
        const y = await evaluate(cdp, `Math.round(window.scrollY)`);
        check(
          `${label}: reduced-motion 下点击立即回到顶部（120ms 内 y=0）`,
          y === 0,
          `y=${y}`,
        );
        await cdp.send('Emulation.setEmulatedMedia', {
          media: 'print',
          features: [{ name: 'prefers-color-scheme', value: 'dark' }],
        });
        await sleep(220);
        const display = await evaluate(cdp, `getComputedStyle(document.getElementById('back-to-top')).display`);
        check(
          `${label}: 打印时隐藏回到顶部按钮`,
          display === 'none',
          `display=${display}`,
        );
      },
      '交互-回到顶部减少动效与打印',
    );
  }

  // ============================================================
  // 第六轮（2026-12-20）：相关文章行滚动错峰入场、文章底部中文标签字体修正。
  // ============================================================
  {
    // ㊿ 相关文章区块进入视口时，各条相关文章从下方 8px 逐条错峰落位；
    //    动画结束全部 opacity 1、transform none。
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        const before = await evaluate(
          cdp,
          `(() => { const rel = document.querySelector('.related'); const lis = [...document.querySelectorAll('.related-list li')]; if (!rel || !lis.length) return null; return { relCls: rel.className, items: lis.map((li) => { const cs = getComputedStyle(li); return { opacity: cs.opacity, tf: cs.transform }; }) }; })()`,
        );
        check(
          `${label}: 未进入视口时相关文章条目保持隐藏并下移 8px`,
          !!before && before.relCls.includes('reveal') && !before.relCls.includes('is-visible') && before.items.length >= 3 && before.items.every((x) => x.opacity === '0' && x.tf === 'matrix(1, 0, 0, 1, 0, 8)'),
          before ? `rel=${before.relCls} items=${before.items.map((x) => x.opacity + '/' + x.tf).join(' | ')}` : JSON.stringify(before),
        );
        await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.documentElement.scrollHeight - 1000);`);
        await sleep(260);
        const mid = await evaluate(
          cdp,
          `(() => { const rel = document.querySelector('.related'); const lis = [...document.querySelectorAll('.related-list li')]; return { relCls: rel.className, items: lis.slice(0, 3).map((li) => { const cs = getComputedStyle(li); return { anim: cs.animationName, dur: cs.animationDuration, delay: cs.animationDelay, opacity: parseFloat(cs.opacity) }; }) }; })()`,
        );
        check(
          `${label}: 滚入视口后相关文章行挂 related-row-in 0.38s 并按 0/70/140ms 错峰`,
          !!mid && mid.relCls.includes('is-visible') && mid.items.length >= 3 && mid.items.every((x) => x.anim === 'related-row-in' && x.dur === '0.38s') && mid.items[0].delay === '0s' && mid.items[1].delay === '0.07s' && mid.items[2].delay === '0.14s',
          mid ? mid.items.map((x) => `${x.anim} ${x.dur} delay=${x.delay} opacity=${x.opacity.toFixed(2)}`).join(' | ') : JSON.stringify(mid),
        );
        await sleep(900);
        const settled = await evaluate(
          cdp,
          `[...document.querySelectorAll('.related-list li')].map((li) => { const cs = getComputedStyle(li); return { opacity: cs.opacity, tf: cs.transform }; })`,
        );
        check(
          `${label}: 错峰动画结束后相关文章全部完全可见（无残留位移或透明）`,
          // animation-fill-mode both 的终态 transform:none 计算值是单位矩阵，不是字符串 none
          Array.isArray(settled) && settled.length >= 3 && settled.every((x) => x.opacity === '1' && (x.tf === 'none' || x.tf === 'matrix(1, 0, 0, 1, 0, 0)')),
          JSON.stringify(settled),
        );
      },
      '动效-相关文章错峰入场',
    );

    // 51 中文标签不再误用纯西文等宽栈：系列标题/方向标签用界面无衬线，数字计数保留等宽
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => {
            const first = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '') : null; };
            return { seriesTitle: first('.post-series-nav-title'), count: first('.post-series-nav-count'), dir: first('.post-series-step-dir'), navDir: first('.post-nav-dir') };
          })()`,
        );
        check(
          `${label}: 系列标题/方向小标用 Geist 界面字体，计数用等宽字体`,
          !!r && r.seriesTitle === 'Geist Variable' && r.dir === 'Geist Variable' && r.navDir === 'Geist Variable' && r.count === 'ui-monospace',
          JSON.stringify(r),
        );
      },
      'UI-文章导航中文字体修正',
    );
  }

  // ============================================================
  // 第七轮（2026-12-20）：中文混排字体收口——含中文的元信息/标签用界面无衬线，
  // 纯英文/数字的标记继续等宽，避免「等宽里混回退字」。
  // ============================================================
  {
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        const fonts = await evaluate(
          cdp,
          `(() => {
            const first = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '') : null; };
            const before = document.querySelector('.post-meta') ? getComputedStyle(document.querySelector('.post-meta'), '::before').fontFamily.split(',')[0].replace(/["']/g, '') : null;
            return { meta: first('.post-meta'), metaBefore: before, seriesTitle: first('.post-series-nav-title'), stepDir: first('.post-series-step-dir'), navDir: first('.post-nav-dir'), tocTitle: first('.toc-title') };
          })()`,
        );
        check(
          `${label}: 含中文的题头元信息与系列/上下篇/目录标签用界面无衬线，FIELD NOTE 前缀保留等宽`,
          !!fonts && fonts.meta === 'Geist Variable' && fonts.metaBefore === 'ui-monospace' && fonts.seriesTitle === 'Geist Variable' && fonts.stepDir === 'Geist Variable' && fonts.navDir === 'Geist Variable' && fonts.tocTitle === 'Geist Variable',
          JSON.stringify(fonts),
        );
      },
      'UI-正文元信息中文字体',
    );

    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.documentElement.scrollHeight);`);
        await sleep(450);
        const fonts = await evaluate(
          cdp,
          `(() => {
            const first = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '') : null; };
            return { trailCount: first('.trail-count'), trailIndex: document.querySelector('.trail-list a') ? getComputedStyle(document.querySelector('.trail-list a'), '::before').fontFamily.split(',')[0].replace(/["']/g, '') : null, mastheadKicker: first('.masthead-kicker'), yearLabel: first('.year-label') };
          })()`,
        );
        check(
          `${label}: 首页「N 篇」计数改用界面字体，纯数字序号与英文期号仍用等宽`,
          !!fonts && fonts.trailCount === 'Geist Variable' && fonts.trailIndex === 'ui-monospace' && fonts.mastheadKicker === 'ui-monospace',
          JSON.stringify(fonts),
        );
        // 搜索弹层：输入以打开面板，检查元信息与分组名
        await evaluate(cdp, `(() => { const i = document.querySelector('.header-search-input'); i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await sleep(500);
        const pop = await evaluate(
          cdp,
          `(() => {
            const first = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '') : null; };
            return { group: first('.search-popover-group-label') };
          })()`,
        );
        check(
          `${label}: 搜索弹层分组名「页面/标签/…」用界面无衬线（不再回退系统字体）`,
          !!pop && pop.group === 'Geist Variable',
          JSON.stringify(pop),
        );
      },
      'UI-首页与搜索弹层中文字体',
    );

    await runPage(
      `${BASE}/no-such-page/`,
      async (cdp, label) => {
        const r = await evaluate(
          cdp,
          `(() => { const time = document.querySelector('.not-found-list time'); const code = document.querySelector('.not-found code'); const first = (el) => el ? getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '') : null; return { time: first(time), code: first(code) }; })()`,
        );
        check(
          `${label}: 404 页日期「年月日」用界面字体，404 NOT_FOUND 英文码保持等宽`,
          !!r && r.time === 'Geist Variable' && r.code === 'ui-monospace',
          JSON.stringify(r),
        );
      },
      'UI-404 页中文字体',
    );
  }

  // ============================================================
  // 第八轮（2026-12-20）：主题切换补全下划线/焦点描边过渡；页头导航键盘聚焦划出下划线。
  // ============================================================
  {
    // 52 主题切换期间，全站颜色过渡属性清单包含 text-decoration-color 与 outline-color
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        const before = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.colophon a'); return a ? { tp: getComputedStyle(a).transitionProperty } : null; })()`,
        );
        await evaluate(cdp, `document.getElementById('theme-toggle').click()`);
        await sleep(90);
        const mid = await evaluate(
          cdp,
          `(() => { const a = document.querySelector('.colophon a'); const root = document.documentElement; return { sw: root.classList.contains('theme-switching'), tp: getComputedStyle(a).transitionProperty, td: getComputedStyle(a).transitionDuration }; })()`,
        );
        check(
          `${label}: 主题切换期间全站过渡含 text-decoration-color 与 outline-color（0.3s）`,
          !!mid && mid.sw === true && mid.tp.includes('text-decoration-color') && mid.tp.includes('outline-color') && mid.td.includes('0.3s') && mid.tp.includes('background-color'),
          mid ? `tp=${mid.tp} td=${mid.td}` : JSON.stringify(mid),
        );
      },
      '动效-主题切换补全颜色过渡',
    );

    // 53 页头导航：非当前页链接在真实 Tab 聚焦时 ::after 下划线展开到 scaleX(1)（与 hover 同反馈）
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        for (let k = 0; k < 3; k += 1) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
          await sleep(300);
        }
        const r = await evaluate(
          cdp,
          `(() => { const a = document.activeElement; if (!a || !a.closest('.site-nav')) return { error: 'not-nav', tag: a && a.tagName }; const af = getComputedStyle(a, '::after'); return { text: a.textContent.trim(), fv: a.matches(':focus-visible'), tf: af.transform, tr: af.transition }; })()`,
        );
        check(
          `${label}: 键盘 Tab 到页头导航项时下划线展开（scaleX 1，0.22s）`,
          !!r && !r.error && r.fv === true && r.tf.startsWith('matrix(1,') && r.tr.includes('transform 0.22s'),
          r ? `${r.text} fv=${r.fv} tf=${r.tf} tr=${r.tr}` : JSON.stringify(r),
        );
      },
      '动效-导航键盘聚焦下划线',
    );
  }

  // ============================================================
  // 第九轮（2026-12-20）：正文二级标题 § 滚动驱动入场（带回退与减少动效停用）、
  // 系列上/下一篇按压反馈。
  // ============================================================
  {
    // 54 § 标记：支持 scroll-driven animation 时，视口外章节的 § 处于进度起点（opacity .25、左移 6px）；
    //    滚动进入后回到完整呈现；prefers-reduced-motion 下不启用动画、直接完整可见。
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        const supports = await evaluate(cdp, `CSS.supports('animation-timeline', 'view()')`);
        const start = await evaluate(
          cdp,
          `(() => {
            const h2 = [...document.querySelectorAll('.prose h2')].find((h) => h.getBoundingClientRect().top > window.innerHeight);
            if (!h2) return null;
            const cs = getComputedStyle(h2, '::before');
            return { anim: cs.animationName, timeline: cs.animationTimeline, opacity: parseFloat(cs.opacity), tf: cs.transform, display: cs.display };
          })()`,
        );
        check(
          `${label}: 视口外的二级标题 § 挂 section-mark-in / view() 时间线并处于起点（.25、左移 6px）`,
          supports === true && !!start && start.anim === 'section-mark-in' && start.timeline === 'view()' && start.opacity === 0.25 && start.tf === 'matrix(1, 0, 0, 1, -6, 0)' && start.display === 'inline-block',
          start ? `anim=${start.anim} timeline=${start.timeline} opacity=${start.opacity} tf=${start.tf} display=${start.display}` : JSON.stringify(start),
        );
        await evaluate(cdp, `document.documentElement.style.scrollBehavior = 'auto'; const h2 = [...document.querySelectorAll('.prose h2')][1]; h2.scrollIntoView({ block: 'center' });`);
        await sleep(450);
        const scrolled = await evaluate(
          cdp,
          `(() => { const h2 = [...document.querySelectorAll('.prose h2')][1]; const cs = getComputedStyle(h2, '::before'); return { anim: cs.animationName, timeline: cs.animationTimeline, opacity: parseFloat(cs.opacity), tf: cs.transform }; })()`,
        );
        check(
          `${label}: 滚入视口中央的二级标题 § 完整呈现（opacity 1、无残留位移）`,
          !!scrolled && scrolled.anim === 'section-mark-in' && scrolled.opacity === 1 && scrolled.tf === 'matrix(1, 0, 0, 1, 0, 0)',
          scrolled ? `opacity=${scrolled.opacity} tf=${scrolled.tf}` : JSON.stringify(scrolled),
        );
        // reduced-motion：回到真实用户偏好，刷新后 § 应直接完整可见且无动画
        await cdp.send('Emulation.setEmulatedMedia', {
          media: 'screen',
          features: [
            { name: 'prefers-color-scheme', value: 'light' },
            { name: 'prefers-reduced-motion', value: 'reduce' },
          ],
        });
        await cdp.send('Page.reload');
        await sleep(400);
        const reduced = await evaluate(
          cdp,
          `(() => { const h2 = [...document.querySelectorAll('.prose h2')].find((h) => h.getBoundingClientRect().top > window.innerHeight); if (!h2) return { error: 'no-offscreen' }; const cs = getComputedStyle(h2, '::before'); return { anim: cs.animationName, timeline: cs.animationTimeline, opacity: cs.opacity, tf: cs.transform }; })()`,
        );
        check(
          `${label}: reduced-motion 下 § 滚动驱动动画停用（animation none、原位置、完整不透明）`,
          !!reduced && !reduced.error && reduced.anim === 'none' && reduced.timeline === 'auto' && reduced.opacity === '1' && reduced.tf === 'none',
          JSON.stringify(reduced),
        );
      },
      '动效-章节§滚动进场',
    );
  }

  // ============================================================
  // 搜索跳转抽搐修复（2026-12-21）：点击搜索结果跳转时，搜索弹层必须在旧页快照前
  // 立即收起（不再带到新页上播 0.14s pop-out），输入框立刻收回半宽且不播 width 过渡。
  // ============================================================
  {
    await runPage(
      `${BASE}/`,
      async (cdp, label) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
        await sleep(250);
        // 真实鼠标点击输入框 → 输入 Astro → 等下拉出现
        await evaluate(cdp, `(() => { const el = document.querySelector('.header-search-input'); el.focus(); el.value = 'Astro'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await sleep(650);
        const opened = await evaluate(
          cdp,
          `(() => { const p = document.querySelector('.search-popover'); const i = document.querySelector('.header-search-input'); return { open: p.classList.contains('open'), items: document.querySelectorAll('.search-popover-item').length, inputW: Math.round(i.getBoundingClientRect().width), focused: document.activeElement === i }; })()`,
        );
        check(
          `${label}: 跳转前搜索弹层打开、输入框聚焦展开到 460px`,
          opened.open === true && opened.items >= 1 && opened.inputW === 460 && opened.focused === true,
          JSON.stringify(opened),
        );
        // 监听 before-preparation（在页头初始化之后注册，因此排在其处理器后面），
        // 记录导航刚开始那一刻弹层与输入框的状态；并用 rAF 采样直到页面稳定，
        // 捕捉任何“新页已出现但弹层仍 display:block/opacity>0”的帧。
        await evaluate(
          cdp,
          `(() => {
            window.__searchNav = { atPrep: null, badFrames: 0, frames: 0 };
            document.addEventListener('astro:before-preparation', () => {
              const p = document.querySelector('.search-popover');
              const i = document.querySelector('.header-search-input');
              const cs = i ? getComputedStyle(i) : null;
              window.__searchNav.atPrep = {
                popCls: p ? p.className : 'missing',
                popDisplay: p ? getComputedStyle(p).display : 'missing',
                inputW: i ? Math.round(i.getBoundingClientRect().width) : 0,
                inputTransition: cs ? cs.transitionDuration : '',
                focused: document.activeElement === i,
                wrappingNav: !!document.getElementById('header-search')?.classList.contains('is-navigating'),
              };
              const sample = () => {
                const pp = document.querySelector('.search-popover');
                window.__searchNav.frames += 1;
                if (location.pathname !== '/' && pp && getComputedStyle(pp).display !== 'none') window.__searchNav.badFrames += 1;
                if (window.__searchNav.frames < 90) requestAnimationFrame(sample);
              };
              requestAnimationFrame(sample);
            });
          })()`,
        );
        await evaluate(cdp, `document.querySelector('.search-popover-item').click()`);
        await sleep(1600);
        const result = await evaluate(
          cdp,
          `(() => {
            const p = document.querySelector('.search-popover');
            const i = document.querySelector('.header-search-input');
            const container = document.getElementById('header-search');
            return { path: location.pathname, atPrep: window.__searchNav.atPrep, badFrames: window.__searchNav.badFrames, frames: window.__searchNav.frames, popCls: p.className, popDisplay: getComputedStyle(p).display, expanded: i.getAttribute('aria-expanded'), activeDesc: i.getAttribute('aria-activedescendant'), inputW: Math.round(i.getBoundingClientRect().width), isNavigating: container.classList.contains('is-navigating'), inputTransition: getComputedStyle(i).transitionDuration };
          })()`,
        );
        const prep = result.atPrep;
        check(
          `${label}: before-preparation 时弹层已立即关闭（无 closing 退场）且输入框已失焦并瞬收为 230px`,
          !!prep && prep.popCls === 'search-popover' && prep.popDisplay === 'none' && prep.focused === false && prep.inputW === 230 && prep.wrappingNav === true && prep.inputTransition.startsWith('0s'),
          JSON.stringify(prep),
        );
        check(
          `${label}: 跳转过程中新页 never 出现残留弹层（0 个坏帧）`,
          result.path !== '/' && result.badFrames === 0 && result.frames > 10,
          `path=${result.path} badFrames=${result.badFrames}/${result.frames}`,
        );
        check(
          `${label}: 跳转落定后搜索框回到收起态（230px、aria-expanded=false、无 activedescendant、不残留 closing）`,
          result.popCls === 'search-popover' && result.popDisplay === 'none' && result.expanded === 'false' && result.activeDesc === null && result.inputW === 230 && result.isNavigating === false && result.inputTransition.includes('0.2s'),
          `popCls=${result.popCls} expanded=${result.expanded} inputW=${result.inputW} navigating=${result.isNavigating} tr=${result.inputTransition}`,
        );
      },
      '动效-搜索跳转不抽搐',
    );
  }

  // ============================================================
  // 上下篇箭头摆放 + 复制链接按钮定宽（2026-12-21）
  // ============================================================
  {
    // 方向箭头必须完整落在卡片内部、与卡片边框/文字都有间隙：
    // 修前 newer 箭头左缘 444 ≥ 卡片左边框 443 → 贴边；old 同理。
    await runPage(
      `${BASE}/posts/cli-find-with-rg-fzf/`,
      async (cdp, label) => {
        const measure = () =>
          evaluate(
            cdp,
            `(() => {
              const out = {};
              for (const c of ['newer', 'older']) {
                const a = document.querySelector('.post-nav-link.' + c);
                if (!a) { out[c] = null; continue; }
                const card = a.getBoundingClientRect();
                const dir = a.querySelector('.post-nav-dir').getBoundingClientRect();
                const p = getComputedStyle(a.querySelector('.post-nav-dir'), '::before');
                const arrowW = parseFloat(p.width);
                const arrowH = parseFloat(p.height);
                const isNewer = c === 'newer';
                const arrowLeft = isNewer ? dir.left - (parseFloat(p.marginRight) || 0) - arrowW : dir.right + (parseFloat(p.marginLeft) || 0);
                const arrowRight = isNewer ? dir.left - (parseFloat(p.marginRight) || 0) : dir.right + (parseFloat(p.marginLeft) || 0) + arrowW;
                const arrowTop = dir.top + (dir.bottom - dir.top - arrowH) / 2;
                out[c] = { cardL: card.left, cardR: card.right, dirL: dir.left, dirR: dir.right, arrowL: arrowLeft, arrowR: arrowRight, arrowTop, arrowBottom: arrowTop + arrowH, dirTop: dir.top, dirBottom: dir.bottom };
              }
              return out;
            })()`,
          );
        await evaluate(cdp, `document.documentElement.style.scrollBehavior='auto'; window.scrollTo(0, document.documentElement.scrollHeight);`);
        await sleep(500);
        const idle = await measure();
        const hover = async (sel) => {
          const box = await evaluate(cdp, `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
          await sleep(420);
          return evaluate(cdp, `(() => { const cs = getComputedStyle(document.querySelector('${sel}').querySelector('.post-nav-dir'), '::before'); return { opacity: cs.opacity, content: cs.content }; })()`);
        };
        // 默认不占位但位置也应在卡片内部（悬停时只是滑入 + 显形）
        for (const c of ['newer', 'older']) {
          const v = idle[c];
          check(
            `${label}: ${c === 'newer' ? '更新' : '更早'}的文章箭头默认就位于卡片内部留白带（不贴边不越界）`,
            !!v && v.arrowL >= v.cardL + 12 && v.arrowR <= v.cardR - 12,
            v ? `card=${v.cardL.toFixed(1)}..${v.cardR.toFixed(1)} arrow=${v.arrowL.toFixed(1)}..${v.arrowR.toFixed(1)}` : 'null',
          );
        }
        const hn = await hover('.post-nav-link.newer');
        const mNew = await measure();
        const n = mNew.newer;
        check(
          `${label}: 悬停「更新的文章」：← 在卡片内部、位于标签左侧且不碰文字/边框`,
          !!n && hn.opacity === '1' && hn.content.includes('←') && n.arrowL >= n.cardL + 12 && n.arrowR <= n.dirL - 3 && n.arrowL < n.arrowR && n.arrowR <= n.dirL - 3,

          `card=${n.cardL.toFixed(1)}..${n.cardR.toFixed(1)} arrow=${n.arrowL.toFixed(1)}..${n.arrowR.toFixed(1)} labelLeft=${n.dirL.toFixed(1)}`,
        );
        const ho = await hover('.post-nav-link.older');
        const mOld = await measure();
        const o = mOld.older;
        check(
          `${label}: 悬停「更早的文章」：→ 在卡片内部、位于标签右侧且不碰文字/边框`,
          !!o && ho.opacity === '1' && ho.content.includes('→') && o.arrowR <= o.cardR - 12 && o.arrowL >= o.dirR + 3 && o.arrowL < o.arrowR,
          `card=${o.cardL.toFixed(1)}..${o.cardR.toFixed(1)} arrow=${o.arrowL.toFixed(1)}..${o.arrowR.toFixed(1)} labelRight=${o.dirR.toFixed(1)}`,
        );
        // 镜像：左右卡箭头到各自外侧边框的留白一致（±1px），上下与标签中线对齐
        const insideNew = n.arrowL - n.cardL;
        const insideOld = o.cardR - o.arrowR;
        check(
          `${label}: 两侧箭头到卡片外缘的留白对称且与标签垂直居中`,
          Math.abs(insideNew - insideOld) <= 1 && Math.abs((n.arrowTop + n.arrowBottom) / 2 - (n.dirTop + n.dirBottom) / 2) <= 1 && Math.abs((o.arrowTop + o.arrowBottom) / 2 - (o.dirTop + o.dirBottom) / 2) <= 1,
          `insetNew=${insideNew.toFixed(1)} insetOld=${insideOld.toFixed(1)}`,
        );
      },
      'UI-上下篇方向箭头摆放',
    );

    // 复制链接：点击前/已复制/恢复后 按钮外框宽高不变，右侧「分享」按钮 x 不位移；
    // 文案槽固定 4em，3 字「已复制」不导致按钮缩窄。
    await runPage(
      `${BASE}/posts/blog-build-notes/`,
      async (cdp, label) => {
        await evaluate(
          cdp,
          `(() => { try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true }); } catch (e) {} })()`,
        );
        const measure = () =>
          evaluate(
            cdp,
            `(() => {
              const c = document.querySelector('[data-copy-link]');
              const s = document.querySelector('[data-share]');
              const l = c.querySelector('[data-copy-label]');
              const cr = c.getBoundingClientRect();
              const sr = s ? s.getBoundingClientRect() : null;
              const lr = l.getBoundingClientRect();
              return { cls: c.className, text: l.textContent.trim(), w: Math.round(cr.width * 100) / 100, h: Math.round(cr.height * 100) / 100, x: Math.round(cr.left * 100) / 100, labelW: Math.round(lr.width * 100) / 100, shareX: sr ? Math.round(sr.left * 100) / 100 : null };
            })()`,
          );
        const before = await measure();
        await evaluate(cdp, `document.querySelector('[data-copy-link]').click()`);
        await sleep(160);
        const copied = await measure();
        await sleep(1700);
        const restored = await measure();
        check(
          `${label}: 点击复制前后按钮外框宽高与位置完全不变（复制链接→已复制）`,
          before.text === '复制链接' && copied.text === '已复制' && copied.cls.includes('copied') && copied.w === before.w && copied.h === before.h && copied.x === before.x && copied.labelW === before.labelW,
          `before=${before.w}×${before.h} copied=${copied.w}×${copied.h} label ${before.labelW}→${copied.labelW}`,
        );
        check(
          `${label}: 相邻「分享」按钮不被挤动（x 坐标不变）`,
          before.shareX !== null && copied.shareX === before.shareX,
          `share x ${before.shareX}→${copied.shareX}`,
        );
        check(
          `${label}: 1.6s 后恢复「复制链接」按钮尺寸仍不变`,
          restored.text === '复制链接' && !restored.cls.includes('copied') && restored.w === before.w && restored.h === before.h && restored.x === before.x && restored.shareX === before.shareX,
          `restored=${restored.w}×${restored.h} text=${restored.text}`,
        );
      },
      'UI-复制链接按钮不改变大小',
    );
  }


  // ---- 2026-12-24 UI 与阅读体验优化批次 ----
  // ① 目录高亮跟随当前阅读节（长小节内不断线）+ 切换激活项不拽动正文滚动位置
  await runPage(
    `${BASE}/posts/waiting-is-work/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(async () => {
          const links = [...document.querySelectorAll('.toc-list a')];
          const sections = links.map((a) => {
            const el = document.getElementById(a.dataset.tocLink);
            return { id: a.dataset.tocLink, top: el.getBoundingClientRect().top + window.scrollY };
          });
          // 停在第一节与第二节中间的段落位置（此时按旧 15%-30% 窄带规则 active 为 null）
          const firstTop = sections[0].top;
          const secondTop = sections[1] ? sections[1].top : document.documentElement.scrollHeight;
          const midY = Math.round((firstTop + secondTop) / 2 - window.innerHeight * 0.4);
          window.scrollTo({ top: Math.max(0, midY), behavior: 'instant' });
          await new Promise((res) => setTimeout(res, 350));
          const activeAtMid = document.querySelector('.toc-list a.active')?.dataset.tocLink || null;
          // 继续往下滚到最后一节后面的正文尾部（离开所有标题之后）
          window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
          await new Promise((res) => setTimeout(res, 350));
          const activeAtEnd = document.querySelector('.toc-list a.active')?.dataset.tocLink || null;
          const lastId = sections[sections.length - 1]?.id || null;
          const totalActive = document.querySelectorAll('.toc-list a.active').length;
          return { activeAtMid, firstId: sections[0]?.id, activeAtEnd, lastId, totalActive, yEnd: window.scrollY };
        })()`,
      );
      check(
        `${label}: 停在第一节与第二节之间的正文中段时目录仍有激活项`,
        !!r && !!r.firstId && r.activeAtMid === r.firstId,
        JSON.stringify(r),
      );
      check(
        `${label}: 滚到全文末尾（标题早已滚出视口）时目录停在最后一节且唯一激活`,
        !!r && r.activeAtEnd === r.lastId && r.totalActive === 1,
        JSON.stringify(r),
      );
    },
    '交互-目录正文中段高亮不断线',
  );

  // ② 页头向下滚收起后：Tab 焦点进入页头立即放下；鼠标触到屏幕顶缘（header-peek）露出，移走收回
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await evaluate(cdp, `window.scrollTo({ top: 800, behavior: 'instant' })`);
      await sleep(500);
      const hiddenBefore = await evaluate(cdp, `(() => {
        const h = document.querySelector('.site-header');
        return { cls: h.classList.contains('header-hidden'), top: Math.round(h.getBoundingClientRect().top) };
      })()`);
      await evaluate(cdp, `document.querySelector('.site-nav a').focus({ preventScroll: true })`);
      await sleep(420);
      const afterFocus = await evaluate(cdp, `(() => {
        const h = document.querySelector('.site-header');
        return { cls: h.classList.contains('header-hidden'), top: Math.round(h.getBoundingClientRect().top), focusedInHeader: h.contains(document.activeElement) };
      })()`);
      // 移开焦点、回到收起态后测鼠标触顶缘
      await evaluate(cdp, `document.activeElement.blur(); window.scrollBy(0, 120)`);
      await sleep(450);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 2 });
      await sleep(380);
      const peeking = await evaluate(cdp, `(() => {
        const h = document.querySelector('.site-header');
        return { peek: h.classList.contains('header-peek'), top: Math.round(h.getBoundingClientRect().top) };
      })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 300 });
      await sleep(380);
      const afterLeave = await evaluate(cdp, `(() => {
        const h = document.querySelector('.site-header');
        return { peek: h.classList.contains('header-peek'), top: Math.round(h.getBoundingClientRect().top) };
      })()`);
      check(
        `${label}: 前置条件：向下滚动后页头确实收起（top < 0）`,
        !!hiddenBefore && hiddenBefore.cls === true && hiddenBefore.top < 0,
        JSON.stringify(hiddenBefore),
      );
      check(
        `${label}: 键盘焦点进入收起页头后页头立即放下可见（top=0 且无 header-hidden）`,
        !!afterFocus && afterFocus.focusedInHeader && !afterFocus.cls && afterFocus.top === 0,
        JSON.stringify(afterFocus),
      );
      check(
        `${label}: 收起页头后鼠标触到屏幕顶缘 2px 处临时露出（header-peek 生效）`,
        !!peeking && peeking.peek && peeking.top === 0,
        JSON.stringify(peeking),
      );
      check(
        `${label}: 鼠标离开顶缘区域后页头重新收回`,
        !!afterLeave && !afterLeave.peek && afterLeave.top < 0,
        JSON.stringify(afterLeave),
      );
    },
    '交互-收起页头焦点与触顶唤出',
  );

  // ③ 题头系列条中文字体用界面无衬线（不用无中文字形的 --font-mono）
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const s = document.querySelector('.post-series');
          if (!s) return null;
          const cs = getComputedStyle(s);
          return { family: cs.fontFamily.split(',')[0].replace(/["']/g, ''), variant: cs.fontVariantNumeric, text: s.textContent.trim() };
        })()`,
      );
      check(
        `${label}: 系列条「本系列共 N 篇」容器字体为 Geist Variable 且数字 tabular-nums`,
        !!r && r.family === 'Geist Variable' && r.variant.includes('tabular-nums') && r.text.includes('本系列共'),
        JSON.stringify(r),
      );
    },
    'UI-系列条中文字体收口',
  );

  // ④ 首页文章列表行键盘聚焦（:focus-visible）共享悬停反馈：暖底、朱砂标题与 ↗ 提示
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      const r = await evaluate(
        cdp,
        `(async () => {
          const a = document.querySelector('.post-row > a');
          a.focus({ preventScroll: true });
          await new Promise((res) => setTimeout(res, 280));
          const cs = getComputedStyle(a);
          const title = getComputedStyle(a.querySelector('.post-row-title'));
          const after = getComputedStyle(a, '::after');
          return {
            matches: a.matches(':focus-visible'),
            bg: cs.backgroundColor,
            titleColor: title.color,
            arrowOpacity: after.opacity,
          };
        })()`,
      );
      check(
        `${label}: 键盘聚焦列表行链接时出现暖底、朱砂标题与 ↗ 进入提示`,
        !!r && r.matches && r.bg === 'rgb(239, 231, 213)' && r.titleColor === 'rgb(180, 68, 31)' && r.arrowOpacity === '1',
        JSON.stringify(r),
      );
    },
    '交互-文章列表行键盘焦点反馈',
  );

  // ---- 2026-12-24 第二轮 UI 与订阅/专题/抽屉体验批次 ----
  // ① 桌面目录进度线从条目列表区开始，不穿进「目录」标题左侧
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const list = document.querySelector('.toc-list').getBoundingClientRect();
          const title = document.querySelector('.toc-title').getBoundingClientRect();
          const bar = document.querySelector('.toc-progress').getBoundingClientRect();
          return { listTop: Math.round(list.top), titleBottom: Math.round(title.bottom), barTop: Math.round(bar.top), barBottom: Math.round(bar.bottom) };
        })()`,
      );
      check(
        `${label}: 桌面目录进度线起点对齐条目列表区（不早于标题底部、与列表顶偏差 ≤ 4px）`,
        !!r && r.barTop >= r.titleBottom && Math.abs(r.barTop - r.listTop) <= 4,
        JSON.stringify(r),
      );
    },
    'UI-目录进度线不压标题',
  );

  // ② 移动端目录抽屉：自适应高度不拖空白到底部、有显式关闭按钮且点击后收起并归还焦点
  await runPage(
    `${BASE}/posts/blog-build-notes/`,
    async (cdp, label) => {
      await evaluate(cdp, `document.getElementById('toc-toggle').click()`);
      await sleep(500);
      const opened = await evaluate(
        cdp,
        `(() => {
          const rail = document.getElementById('toc-panel');
          const closeBtn = document.getElementById('toc-close');
          const rr = rail.getBoundingClientRect();
          const cr = closeBtn.getBoundingClientRect();
          return {
            open: rail.classList.contains('open'),
            railBottom: Math.round(rr.bottom),
            vh: window.innerHeight,
            closeVisible: getComputedStyle(closeBtn).display !== 'none' && cr.width > 0,
            closeW: Math.round(cr.width),
            duplicateTitleHidden: getComputedStyle(rail.querySelector('.toc-title')).display === 'none',
            minTextGapOk: (() => {
              const prog = document.querySelector('.toc-progress').getBoundingClientRect();
              const firstA = rail.querySelector('.toc-list a').getBoundingClientRect();
              return firstA.left >= prog.right + 6;
            })(),
          };
        })()`,
      );
      check(
        `${label}: 抽屉底部随内容收口（不到视口底）且进度线不压首项文字`,
        !!opened && opened.open && opened.railBottom < opened.vh - 24 && opened.minTextGapOk,
        JSON.stringify(opened),
      );
      check(
        `${label}: 抽屉内有可见的关闭按钮且隐藏了重复的「目录」小标题`,
        !!opened && opened.closeVisible && opened.closeW >= 32 && opened.duplicateTitleHidden,
        JSON.stringify(opened),
      );
      await evaluate(cdp, `document.getElementById('toc-close').click()`);
      await sleep(450);
      const closed = await evaluate(
        cdp,
        `(() => ({
          open: document.getElementById('toc-panel').classList.contains('open'),
          expanded: document.getElementById('toc-toggle').getAttribute('aria-expanded'),
          focused: document.activeElement?.id,
          bodyClass: document.body.classList.contains('toc-open'),
        }))()`,
      );
      check(
        `${label}: 点击抽屉关闭按钮后抽屉收起、解锁背景并把焦点还给「目录」按钮`,
        !!closed && !closed.open && closed.expanded === 'false' && closed.focused === 'toc-toggle' && !closed.bodyClass,
        JSON.stringify(closed),
      );
    },
    '交互-移动端抽屉自适应与关闭按钮',
    { width: 390, height: 844 },
  );

  // ③ 专题详情页导语干净无「。·」叠用，统计行独立可读
  await runPage(
    `${BASE}/topics/tool-craft/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const desc = document.querySelector('.page-head > p:not(.page-label):not(.page-stats)');
          const stats = document.querySelector('.page-head .page-stats');
          return {
            descText: desc ? desc.textContent.trim() : '',
            hasStats: !!stats,
            statsText: stats ? stats.textContent.replace(/\\s+/g, ' ').trim() : '',
            statsFont: stats ? getComputedStyle(stats).fontFamily.split(',')[0].replace(/["']/g, '') : null,
          };
        })()`,
      );
      check(
        `${label}: 专题详情导语不含「。·」拼接，统计信息独立成 sans 小字行`,
        !!r && !r.descText.includes('· 共') && !r.descText.endsWith('·') && r.hasStats && r.statsText.includes('共') && r.statsText.includes('篇') && r.statsFont === 'Geist Variable',
        JSON.stringify(r),
      );
    },
    'UI-专题详情导语与统计分层',
  );

  // ④ 订阅页标签 feed 双列紧凑网格（无横向溢出、含中文用 sans 字体、错峰入场动画挂上）
  await runPage(
    `${BASE}/subscribe/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const grid = document.querySelector('.feed-list-tags');
          if (!grid) return null;
          const lis = [...grid.querySelectorAll('li')];
          const firstRect = lis[0].getBoundingClientRect();
          const secondRect = lis[1].getBoundingClientRect();
          const cs = getComputedStyle(lis[0]);
          const linkCs = getComputedStyle(lis[0].querySelector('a'));
          return {
            cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
            secondInSameRow: Math.abs(secondRect.top - firstRect.top) < 4,
            anim: cs.animationName,
            linkFont: linkCs.fontFamily.split(',')[0].replace(/["']/g, ''),
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
          };
        })()`,
      );
      check(
        `${label}: 订阅页标签源排成两列网格、挂上错峰入场动画且链接用无衬线字体`,
        !!r && r.cols === 2 && r.secondInSameRow && r.anim === 'feed-tag-in' && r.linkFont === 'Geist Variable' && !r.overflowX,
        JSON.stringify(r),
      );
    },
    'UI-订阅页标签双列网格',
  );

  // ⑤ 专题与系列总览左列为序号 01 且标题旁有篇数轻标
  await runPage(
    `${BASE}/topics/`,
    async (cdp, label) => {
      const r = await evaluate(
        cdp,
        `(() => {
          const first = document.querySelector('.post-row');
          return {
            indexText: first?.querySelector('.post-index')?.textContent.trim(),
            badgeText: first?.querySelector('.row-badge')?.textContent.trim(),
          };
        })()`,
      );
      check(
        `${label}: 专题总览左列显示序号 01，篇数以 row-badge 轻标呈现`,
        !!r && r.indexText === '01' && /^[0-9]+ 篇$/.test(r.badgeText || ''),
        JSON.stringify(r),
      );
    },
    'UI-专题系列总览序号轻标',
  );
  // ---- 窄屏页头搜索按钮与主题切换按钮视觉尺寸一致 ----
  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      const r = await evaluate(cdp, `(() => {
        const s = document.querySelector('.header-search-link');
        const t = document.getElementById('theme-toggle');
        const sr = s.getBoundingClientRect(), tr = t.getBoundingClientRect();
        return {
          sw: Math.round(sr.width * 100) / 100, sh: Math.round(sr.height * 100) / 100,
          tw: Math.round(tr.width * 100) / 100, th: Math.round(tr.height * 100) / 100,
          sameY: Math.abs(sr.top - tr.top) < 1,
          sColor: getComputedStyle(s).color, tColor: getComputedStyle(t).color,
          hitInsetS: getComputedStyle(s, '::after').inset, hitInsetT: getComputedStyle(t, '::after').inset,
        };
      })()`);
      check(
        `${label}: 390px 下搜索按钮与主题按钮外框同为 32×32、同顶线、同文字色`,
        !!r && r.sw === 32 && r.sh === 32 && r.sw === r.tw && r.sh === r.th && r.sameY && r.sColor === r.tColor,
        JSON.stringify(r),
      );
      check(
        `${label}: 两个按钮可点击命中区都扩展为 44×44（伪元素 inset -0.375rem）`,
        !!r && r.hitInsetS === '-6px' && r.hitInsetT === '-6px',
        JSON.stringify(r),
      );
    },
    'UI-窄屏页头搜索与主题按钮等大',
    { width: 390, height: 844 },
  );
}
