/**
 * 主题偏好的纯判断规则。
 *
 * BaseLayout 的首屏脚本必须同步执行，不能 import ES 模块，因此保留了
 * 一份极小的内联实现；页头交互则直接调用这里的函数。两边的规则必须一致，
 * 修改 resolvePref() 时同步修改 BaseLayout，并运行主题单元测试与浏览器回归。
 */
export type ThemePref = 'light' | 'dark';

/** 存过的显式偏好是否合法。非法值（旧版本写的、手动改的）一律忽略 */
export function isThemePref(value: string | null): value is ThemePref {
  return value === 'light' || value === 'dark';
}

/**
 * 当前生效的主题：有合法显式偏好就用它，否则跟随系统。
 * 纯函数，不读全局 —— 两个输入都由调用方给，便于测试与内联。
 */
export function resolvePref(
  saved: string | null,
  prefersDark: boolean,
): ThemePref {
  if (isThemePref(saved)) return saved;
  return prefersDark ? 'dark' : 'light';
}
