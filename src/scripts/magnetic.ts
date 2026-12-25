/**
 * 标签胶囊磁吸微交互：鼠标在胶囊上移动时，胶囊朝指针方向轻移（最多 2px），
 * 离开后由 CSS transition 阻尼回位。通过 document 级事件委托实现，只需绑定一次，
 * 自动覆盖 View Transitions 换页后新出现的标签。触屏与 reduced-motion 下不启用。
 */
const MAX_SHIFT = 2;

export function initMagneticTags(): void {
  const enabled = () =>
    window.matchMedia('(pointer: fine)').matches &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let active: HTMLElement | null = null;
  let raf = 0;

  const reset = (el: HTMLElement | null) => {
    if (el) el.style.translate = '';
  };

  document.addEventListener('pointerover', (e) => {
    if (!enabled()) return;
    const tag = e.target instanceof Element ? e.target.closest<HTMLElement>('.tag') : null;
    if (tag === active) return;
    reset(active);
    active = tag;
    if (active) active.classList.add('tag-magnet');
  });

  document.addEventListener('pointermove', (e) => {
    if (!active || !enabled()) return;
    if (raf) return;
    const el = active;
    const clientX = e.clientX;
    const clientY = e.clientY;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (el !== active) return;
      const r = el.getBoundingClientRect();
      const dx = ((clientX - (r.left + r.width / 2)) / (r.width / 2)) * MAX_SHIFT;
      const dy = ((clientY - (r.top + r.height / 2)) / (r.height / 2)) * MAX_SHIFT;
      el.style.translate = `${dx.toFixed(2)}px ${dy.toFixed(2)}px`;
    });
  }, { passive: true });

  document.addEventListener('pointerout', (e) => {
    if (!active) return;
    const related = e.relatedTarget as Node | null;
    if (related && active.contains(related)) return;
    reset(active);
    active.classList.remove('tag-magnet');
    active = null;
  });

  // 换页时清理可能残留的位移（View Transitions 中旧标签会被移除）
  document.addEventListener('astro:before-preparation', () => {
    reset(active);
    active = null;
  });
}

initMagneticTags();
