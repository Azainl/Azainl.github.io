/**
 * 断言收集器：所有 check() 调用的结果汇总到这里。
 *
 * 从 check.mjs 抽出。它只有状态与两个函数，没有任何浏览器依赖，
 * 抽出的目的是让「断言结果怎么统计」与「断言具体断言什么」分开 ——
 * 前者稳定，后者所在的文件已经近 5000 行。
 */

export const results = [];

// 用对象持有计数而不是 let + 导出：ES 模块的 export let 是只读绑定，
// 外部无法自增，会静默失效。
const state = { failed: 0 };

/** 记一条断言。ok 为假时计入失败数，结尾据此换算退出码 */
export function check(name, ok, detail = '') {
  if (!ok) state.failed += 1;
  results.push(
    `${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`,
  );
}

/** 已失败条数（汇总与调试用） */
export function failedCount() {
  return state.failed;
}

/** 结尾汇总：打印全部结果与总数，返回该用的退出码 */
export function summarize() {
  console.log(results.join('\n'));
  const passed = results.length - state.failed;
  console.log(
    `\n${state.failed === 0 ? 'PASS' : 'FAIL'}  ${passed} passed, ${state.failed} failed, ${results.length} total`,
  );
  return state.failed === 0 ? 0 : 1;
}
