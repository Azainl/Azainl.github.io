/**
 * 主题偏好的唯一判断口径。
 *
 * 同一套逻辑原本写在两个地方：
 *   1. BaseLayout.astro 的 is:inline 脚本（首屏同步执行，防 FOUC）
 *   2. Header.astro 的 systemPref() / currentPref()（按钮交互）
 * 靠一行注释「这段必须与 Header.astro 保持一致」维持 —— 改一处忘另一处
 * 就会变成「首屏闪一下、按钮说反了」，而且只在特定 localStorage 状态下复现。
 *
 * 现在两边都从这里取。注意 BaseLayout 那段**必须同步执行**，不能直接
 * import 本模块（ES 模块是异步的），所以它把本函数的源码内联进 <script>：
 * 见 BaseLayout 里 describePref() 的用法。改这个函数时，那段内联脚本
 * 也会跟着变 —— 这正是把两份合成一份的意义。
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
