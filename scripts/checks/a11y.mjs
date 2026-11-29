const CONTRAST_PAGE = '/search/?q=阅读';
const IMAGE_PAGE = '/posts/backup-habit/';

async function readHighlightContrast(cdp) {
  return cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const mark = document.querySelector('#search-results mark') || document.querySelector('mark');
      if (!mark) return { missing: true };

      const parse = (value) => {
        const nums = value.match(/[\\d.]+/g)?.map(Number) ?? [];
        return { r: nums[0] ?? 0, g: nums[1] ?? 0, b: nums[2] ?? 0, a: nums[3] ?? 1 };
      };
      const blend = (top, bottom) => ({
        r: top.r * top.a + bottom.r * (1 - top.a),
        g: top.g * top.a + bottom.g * (1 - top.a),
        b: top.b * top.a + bottom.b * (1 - top.a),
        a: 1,
      });
      const lum = ({ r, g, b }) => {
        const channel = (v) => {
          v /= 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const style = getComputedStyle(mark);
      const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
      const bg = blend(parse(style.backgroundColor), bodyBg);
      const fg = parse(style.color);
      const values = [lum(fg), lum(bg)].sort((a, b) => b - a);

      return {
        ratio: (values[0] + 0.05) / (values[1] + 0.05),
        color: style.color,
        background: style.backgroundColor,
      };
    })()`,
    returnByValue: true,
  });
}

export async function runAccessibilityChecks({
  BASE,
  check,
  runPage,
  evaluate,
}) {
  for (const dark of [false, true]) {
    await runPage(
      `${BASE}${CONTRAST_PAGE}`,
      async (cdp, label) => {
        await evaluate(cdp, 'new Promise((r) => setTimeout(r, 900))');
        const response = await readHighlightContrast(cdp);
        const result = response.result?.value ?? {};
        const ratio = Number(result.ratio ?? 0);
        check(
          `${label}: 搜索高亮对比度 ≥ 4.5`,
          !result.missing && ratio >= 4.5,
          result.missing
            ? '未找到 mark'
            : `${ratio.toFixed(2)}:1 fg=${result.color} bg=${result.background}`,
        );
      },
      dark ? '无障碍-高亮深色' : '无障碍-高亮浅色',
      { dark },
    );
  }

  await runPage(
    `${BASE}${IMAGE_PAGE}`,
    async (cdp, label) => {
      const result = await evaluate(
        cdp,
        `(() => {
          const images = [...document.querySelectorAll('.prose img')];
          return images.map((img) => ({
            alt: img.getAttribute('alt')?.trim() ?? '',
            width: Number(img.getAttribute('width')),
            height: Number(img.getAttribute('height')),
            src: img.getAttribute('src') ?? '',
          }));
        })()`,
      );
      const badAlt = result.filter(
        (image) =>
          !image.alt ||
          /\.(?:avif|gif|jpe?g|png|webp)(?:$|[?#])/i.test(image.alt),
      );
      const badSize = result.filter(
        (image) =>
          !Number.isFinite(image.width) ||
          image.width <= 0 ||
          !Number.isFinite(image.height) ||
          image.height <= 0,
      );

      check(
        `${label}: 正文图片 alt 有效`,
        result.length > 0 && badAlt.length === 0,
        badAlt.map((image) => image.src).join(' | ') || `${result.length} 张`,
      );
      check(
        `${label}: 正文图片声明宽高`,
        result.length > 0 && badSize.length === 0,
        badSize.map((image) => image.src).join(' | ') || `${result.length} 张`,
      );
    },
    '无障碍-正文图片',
  );

  await runPage(
    `${BASE}/`,
    async (cdp, label) => {
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Tab',
        code: 'Tab',
        windowsVirtualKeyCode: 9,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Tab',
        code: 'Tab',
        windowsVirtualKeyCode: 9,
      });
      const focus = await evaluate(
        cdp,
        `(() => {
          const el = document.activeElement;
          if (!(el instanceof HTMLElement)) return { missing: true };
          const style = getComputedStyle(el);
          return {
            tag: el.tagName,
            className: el.className,
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
          };
        })()`,
      );
      check(
        `${label}: 键盘焦点可见`,
        !focus.missing &&
          focus.outlineStyle !== 'none' &&
          Number.parseFloat(focus.outlineWidth) > 0,
        `${focus.tag ?? 'none'} ${focus.className ?? ''} outline=${focus.outlineStyle ?? 'none'} ${focus.outlineWidth ?? '0px'}`,
      );

      await evaluate(
        cdp,
        `document.querySelector('.header-search-input')?.focus()`,
      );
      const live = await evaluate(
        cdp,
        `(() => {
          const el = document.getElementById('search-announce');
          return {
            exists: !!el,
            live: el?.getAttribute('aria-live') ?? '',
            atomic: el?.getAttribute('aria-atomic') ?? '',
          };
        })()`,
      );
      check(
        `${label}: 搜索具有 aria-live 播报区`,
        live.exists && live.live === 'polite' && live.atomic === 'true',
        JSON.stringify(live),
      );
    },
    '无障碍-焦点与播报',
    { width: 1280, height: 900 },
  );
}
