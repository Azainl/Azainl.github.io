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
}

