// 临时验证脚本：在真实浏览器环境里对页面做布局与功能断言。
// 用法：先在另一个终端跑 `npm run dev`（或 `npm run preview`），再执行 `npm run check`
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

// 注意：不要写成 dirname(fileURLToPath(new URL('..', import.meta.url)))——
// fileURLToPath 会保留结尾的反斜杠（"…\blog\"），dirname 再吃掉一层就变成
// 上一级目录，导致 .chrome-tmp* / .shots 落到项目外面。
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// 可用 CHROME_BIN 环境变量覆写 Chrome 路径，否则用默认安装位置
const CHROME =
  process.env.CHROME_BIN ||
  'C:/Program Files/Google/Chrome/Application/chrome.exe';
// preview 默认绑定 IPv6 localhost，浏览器/Node fetch 经 Local host 才能访问到
const BASE = process.env.BASE_URL || 'http://localhost:4321';
const PORT = 9223;

const chromeArgs = [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${ROOT}/.chrome-tmp2`,
  'about:blank',
];
// GitHub Actions 的容器里 Chrome 常因内核沙箱与 /dev/shm 限制起不来；
// 只在 CI 上关掉，本地保持沙箱开启，不无谓降低强度。
if (process.env.CI)
  chromeArgs.unshift('--no-sandbox', '--disable-dev-shm-usage');

// Chrome 被强杀后会在 profile 目录里留下 SingletonLock 等文件。下一个实例看到锁，
// 会认为已有实例在运行，于是把请求「移交」过去并**自己立刻 exit 0** ——
// 表现为「启动后立即退出」，且不打印任何输出，极难排查（本项目实际踩到过）。
// 每次运行前把 profile 目录清掉，从根上避免。
const PROFILE_DIR = `${ROOT}/.chrome-tmp2`;
// 上一个实例可能还占着目录，删不掉也不算致命（Chrome 自己会处理）
try {
  rmSync(PROFILE_DIR, { recursive: true, force: true });
} catch {
  /* 忽略 */
}

const chrome = spawn(CHROME, chromeArgs);

/**
 * 结束 Chrome 及其**整棵进程树**。
 *
 * Windows 上 `chrome.kill()` 只终止主进程，渲染进程会残留并继续占着
 * `--user-data-dir` 与 `--remote-debugging-port`；下一次运行就会卡在
 * 「Chrome DevTools 端口未就绪」（实测残留过 8 个进程）。用 taskkill /T 连子树一起结束。
 */
const PROFILE_TAG = PROFILE_DIR.slice(PROFILE_DIR.lastIndexOf('/') + 1); // .chrome-tmp2

function killChromeTree() {
  try {
    if (process.platform === 'win32') {
      // 不能按 spawn 返回的 pid 杀：Windows 上 chrome.exe 会「自重启」——
      // 初次进程立刻 exit 0，真正的浏览器在另外的进程里继续跑。
      // 按 profile 目录名反查进程，才杀得干净。
      spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${PROFILE_TAG}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        ],
        { stdio: 'ignore' },
      );
    } else {
      chrome.kill('SIGKILL');
    }
  } catch {
    // 收尾失败不该影响断言结果
  }
}

// 提前抛错（例如端口等待超时）时同样要收尾，否则会攒下游离进程
process.on('exit', killChromeTree);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    killChromeTree();
    process.exit(1);
  });
}

// 收集 Chrome 的输出：端口起不来时把它一并报出来，否则只看到一句
// 「端口未就绪」，根本不知道是路径错、沙箱拦了还是单纯启动慢。
let chromeLog = '';
chrome.stderr?.on('data', (d) => {
  chromeLog += d.toString();
});
chrome.stdout?.on('data', (d) => {
  chromeLog += d.toString();
});
let chromeExit = null;
chrome.on('exit', (code) => {
  chromeExit = code;
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 30 秒超时（原为 10 秒）。CI runner 上 Chrome 冷启动明显更慢，
// 曾因此在 GitHub Actions 上间歇性失败，而本地与上一次 CI 都是通过的。
async function waitForDebugger() {
  for (let i = 0; i < 120; i++) {
    // 注意：**不能**因为 chrome.on('exit') 触发就判定失败 —— Windows 上
    // chrome.exe 会自重启，初次进程立刻 exit 0 而浏览器照常运行。
    // 只把退出码作为超时时的诊断信息。
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error(
    `Chrome DevTools 端口 ${PORT} 在 30 秒内未就绪。\n命令: ${CHROME} ${chromeArgs.join(' ')}\n` +
      `进程退出码: ${chromeExit ?? '(仍在运行)'}\n输出:\n${chromeLog.slice(-1500)}`,
  );
}

function connect(wsUrl, onEvent) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (onEvent && msg.method) {
      onEvent(msg);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const msgId = ++id;
      pending.set(msgId, { resolve, reject });
      ws.send(JSON.stringify({ id: msgId, method, params }));
    });
  const ready = new Promise((resolve) => (ws.onopen = resolve));
  return { ws, send, ready };
}

async function evaluate(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new Error(JSON.stringify(res.exceptionDetails));
  }
  return res.result.value;
}

// 结果收集与汇总在 checks/report.mjs —— 它只有状态和两个函数，
// 没有任何浏览器依赖，单独放一处比埋在这 5000 行里好找。
// 失败计数在那边用对象持有（export let 是只读绑定，外部无法自增）。
import { check, summarize } from './checks/report.mjs';
import { runAccessibilityChecks } from './checks/a11y.mjs';
import { runNavigationChecks } from './checks/navigation.mjs';
import { runLinkChecks } from './checks/links.mjs';
import { runFeedChecks } from './checks/feeds.mjs';
import { runContentChecks } from './checks/content.mjs';
import { runLayoutChecks } from './checks/layout.mjs';
import { runInteractionChecks } from './checks/interactions.mjs';
import { runPrintChecks } from './checks/print.mjs';
import { runBookmarkChecks } from './checks/bookmarks.mjs';
import { runReadingExtrasChecks } from './checks/reading-extras.mjs';

await waitForDebugger();

async function runPage(
  url,
  fn,
  label,
  { dark = false, width = 1440, height = 1000, initScript = '' } = {},
) {
  const tabRes = await fetch(
    `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`,
    { method: 'PUT' },
  );
  const tab = await tabRes.json();
  const errors = [];
  const cdp = connect(tab.webSocketDebuggerUrl, (msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.text || 'exception');
    }
    if (
      msg.method === 'Runtime.consoleAPICalled' &&
      msg.params.type === 'error'
    ) {
      errors.push(
        (msg.params.args || [])
          .map((a) => a.value ?? a.description ?? '')
          .join(' '),
      );
    }
  });
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600,
  });
  await cdp.send('Emulation.setEmulatedMedia', {
    media: 'screen',
    features: [
      { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' },
    ],
  });
  // 先清掉上个用例残留的主题偏好，再首次导航。
  //
  // 旧写法是「导航 → 等 1.2s → localStorage.clear() + reload → 再等 1.2s」，
  // 每次 runPage 多付一次完整页面加载（62 次 ≈ 75s）。但 reload 的唯一目的是
  // 让「显式主题偏好」不残留 —— 而 runPage 每次都新开标签页，只要在**首次导航前**
  // 注入一段 clear 脚本，页面一开始就是干净的，reload 就多余了。
  //
  // 用 addScriptToEvaluateOnNewDocument 而不是直接 evaluate：新标签页是
  // about:blank，没有目标 origin 的 localStorage 可清，必须等导航后执行。
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'try { localStorage.clear() } catch {}',
  });
  // 用例自己的打桩**必须排在 clear 之后**注册：addScriptToEvaluateOnNewDocument
  // 按注册顺序执行，反过来的话 clear 会把用例预置的 localStorage 一并抹掉。
  // 实测踩过：先注册 setItem('theme','dark')、再注册 clear，页面加载后
  // stored=null、theme=light —— 用例想测的「已有显式偏好」根本没建立起来。
  if (initScript) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: initScript,
    });
  }
  await cdp.send('Page.navigate', { url });
  await sleep(1200);
  try {
    await fn(cdp, label);
  } catch (e) {
    check(`${label}: 脚本异常`, false, e.message);
  }
  check(`${label}: 无控制台错误`, errors.length === 0, errors.join(' | '));
  cdp.ws.close();
  await fetch(`http://127.0.0.1:${PORT}/json/close/${tab.id}`);
}

const suiteContext = {
  BASE,
  PORT,
  ROOT,
  check,
  runPage,
  evaluate,
  connect,
  sleep,
};

// 顺序与拆分前保持一致，主题/搜索的状态型用例先跑，纯产物检查随后，
// 再进入响应式布局与交互，最后收尾打印和无障碍。
const suites = [
  ['navigation', () => runNavigationChecks(suiteContext)],
  ['links', () => runLinkChecks(suiteContext)],
  ['feeds', () => runFeedChecks(suiteContext)],
  ['content', () => runContentChecks(suiteContext)],
  ['layout', () => runLayoutChecks(suiteContext)],
  ['interactions', () => runInteractionChecks(suiteContext)],
  ['bookmarks', () => runBookmarkChecks(suiteContext)],
  ['reading-extras', () => runReadingExtrasChecks(suiteContext)],
  ['print', () => runPrintChecks(suiteContext)],
  [
    'a11y',
    () => runAccessibilityChecks({ BASE, check, runPage, evaluate }),
  ],
];
const selected = new Set(
  (process.env.CHECK_SUITE ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean),
);

for (const [name, run] of suites) {
  if (selected.size === 0 || selected.has(name)) await run();
}

killChromeTree();
// 用 exitCode 而非 process.exit()：管道下 Node 的 stdout 是异步的，
// process.exit() 可能在 flush 前截断输出、把断言结果整段吞掉。
// exitCode 让进程自然退出，同时给出正确的返回值。
process.exitCode = summarize();
