---
title: "PowerShell 里的中文乱码与失效别名：两个实测出来的坑"
description: "Set-Alias 给带空格的命令起别名一运行就报错；Python 输出中文乱码则卡在编码分工上。两组实验把边界测清楚了。"
date: 2026-12-25
updated: 2026-12-25
tags: ["终端", "工具", "效率"]
draft: false
---

结论：在 PowerShell 里配命令行效率和排查中文乱码时，有两个流传很广的说法是靠不住的。第一，`Set-Alias gs git status` 不仅在定义时就报错，把值加上引号写成 `Set-Alias gs "git status"` 也会在真正执行 `gs` 时报错；第二，`[Console]::OutputEncoding` 和 `$OutputEncoding` 不是管同一件事的——前者管“PowerShell 怎么读外部程序的输出”，后者管“PowerShell 往外部程序的标准输入写什么编码”。在中文 Windows（代码页 936）上把这两个搞混，就会遇到一会儿乱码、一会儿冒 BOM 的情况。

![俯视角度拍摄的显示器、键盘与工作台物品](../../assets/images/desk-topdown-60.jpg)

*题图来自 Unsplash，摄影 Vadim Sherbakov*

以下所有实验都在本机 PowerShell 7.7.1 上实际运行，没有凭记忆转述。

## 一、坑 1：Set-Alias 接不住“带空格的命令”

我之前整理的一篇旧文章《终端里的效率，从少量别名和函数开始》里写过这样两行示例（该文已于 2026-12-25 修正为 `function` 写法并加上 `updated` 标记，下块是修正前的原文）：

```powershell
Set-Alias gs  git status
Set-Alias gc  git commit
```

这次我把它们原样敲进 PowerShell 7.7.1 跑了一遍，结果两行都在 `Set-Alias` 这一行就直接报错：

```text
Set-Alias: 找不到接受自变量 "status" 的位置参数。
Set-Alias: 找不到接受自变量 "commit" 的位置参数。
```

原因很直接：`Set-Alias` 只接收一个 `-Name` 和一个 `-Value` 位置参数，`Set-Alias gs git status` 传了三个位置参数，命令根本没执行成功。

那加上引号呢？把命令整体包成字符串 `Set-Alias gs2 "git status"`，定义阶段不会报错，`Get-Alias gs2` 里也能看到 `Definition` 是 `git status`。但只要真正调用一次 `gs2`，就会抛出另一个错：

```text
术语 "git status" 不会被识别为 cmdlet、函数、脚本文件或可执行程序的名称。
```

这是因为 PowerShell 的别名（Alias）在设计上是**命令名的映射表**，值里必须是一个单独的命令或函数名，不能带参数，也不能是一整段带空格的命令行；PowerShell 不会去把 `"git status"` 拆开当可执行文件跑。

正确的替代方案是写函数，顺带用 `@args` 把后面的参数原样转发过去。我实测了下面这个写法：

```powershell
function gs { git status @args }
gs --short --branch
```

它在仓库目录里正常执行了 `git status --short --branch`，输出了当前分支和 clean 状态。而且函数写在 `$PROFILE` 里比字符串别名好维护得多，想加参数过滤或默认值也只是改一行函数体。

另外补一个事实核对：本站旧文《命令行里找东西：ripgrep 与 fzf 的日常》里介绍的 `rg`（ripgrep）和 `fzf`，在本机用 `Get-Command rg`、`Get-Command fzf` 实测都未安装，不在 PATH 里。那篇文章写的用法本身适用于装了这两个工具的机器，但在没装的机器上照抄会找不到命令，读旧文时需要注意环境前提。

## 二、坑 2：中文乱码先分清“谁在读字节”

先看一组最直观的实验。我用 Python 往标准输出分别写“中文测试”这四个字的 UTF-8 字节和 GBK 字节，再用 PowerShell 按两种编码去读：

| 实际字节编码 | PowerShell 读取时用的编码 | 屏幕上看到的字符串 |
| --- | --- | --- |
| UTF-8（`e4 b8 ad e6 96 87 ...`） | UTF-8 | 中文测试 |
| UTF-8 | GBK（代码页 936） | 涓枃娴嬭瘯 |
| GBK（`d6 d0 ce c4 b2 e2 ca d4`） | UTF-8 | ���Ĳ��� |
| GBK | GBK | 中文测试 |

“涓枃”和“���Ĳ���”两种乱码的样子不一样，原因就在于 UTF-8 下一个汉字占 3 个字节，被按双字节的 GBK 去两两配对，会拆出看似正常的生僻汉字；而 GBK 下 `b2 e2` 这类字节在 UTF-8 里不是合法起始序列，解码器直接替换成 `U+FFFD`（显示为方块或问号）。看到乱码长什么样，其实能反推出字节本来是什么编码。

在 PowerShell 里，决定“把外部程序 stdout 的字节按什么编码读成字符串”的是 `[Console]::OutputEncoding`。我实测让 Python 子进程直接往 stdout 写固定的 UTF-8 字节 `b"\xe4\xb8\xad\xe6\x96\x87"`：

- 默认 `[Console]::OutputEncoding.CodePage` 为 `65001`（UTF-8）时，PowerShell 收到字符串 `中文`；
- 把它改成 `GetEncoding(936)` 后，同一段字节读回来变成了 `涓枃`。

### Python 在 Windows 上的默认值还会反着来

更拧巴的地方在于：PowerShell 7 默认按 UTF-8 收外部输出，但中文 Windows 上的 Python 默认按 GBK 往外吐字符。

实测本机 `python -c` 里：

- `sys.stdout.encoding` 是 `'gbk'`，`locale.getpreferredencoding(False)` 是 `'cp936'`；
- 用 `print("中文测试")` 直接重定向到文件，写出来的字节是 `214 208 206 196 178 226 202 212`（GBK）；
- 一旦在环境变量里设了 `PYTHONIOENCODING=utf-8` 再运行同一句 `print`，`sys.stdout.encoding` 变成 `utf-8`，重定向写出来的字节立刻变成 `228 184 173 230 150 135 230 181 139 232 175 149`（UTF-8）。

所以遇到 Python 管道乱码，通常有两个方向可以选，选一个统一就行：要么在 PowerShell 会话里设 `$env:PYTHONIOENCODING = "utf-8"`（或给 Python 加 `-X utf8`），让 Python 也说 UTF-8；要么在 Python 调子进程时显式写 `subprocess.run(..., capture_output=True, text=True, encoding="utf-8")`，别让它去猜父进程代码页。

### $OutputEncoding 管的是反方向，还会悄悄塞 BOM

`$OutputEncoding` 管的是 PowerShell 往**原生程序 stdin** 写文本时的编码。管道把字符串传给 `python` 这种外部命令时，走的是它。

我分别测了三种 `$OutputEncoding` 设置，把 `'中文'` 通过管道喂给 `sys.stdin.buffer.read()`：

| `$OutputEncoding` 设置 | Python 实际收到的十六进制字节 | 多出来的问题 |
| --- | --- | --- |
| 默认 `[Text.Encoding]::UTF8` | `ef bb bf` + `e4 b8 ad e6 96 87` + `0d 0a` | 开头多了 3 字节 UTF-8 BOM |
| `[Text.UTF8Encoding]::new($false)`（无 BOM） | `e4 b8 ad e6 96 87` + `0d 0a` | 干净，纯 UTF-8 |
| `GetEncoding(936)` | `d6 d0 ce c4` + `0d 0a` | 两个汉字是 GBK，换行符是 CRLF |

第一行那个 `ef bb bf` 很值得注意：如果接收端的 Python 脚本用普通 `sys.stdin.read()` 而不做 BOM 剥离，开头就会多出一个字符；如果后续还要去匹配字符串开头（比如 `startswith` 或按行首解析 JSON），就会莫名其妙地失败。要用 UTF-8 管道输入，正确写法是无 BOM 的 `[Text.UTF8Encoding]::new($false)`。

## 三、子进程调用成本实测：能合批就别循环起进程

顺手测了一组跟 PowerShell 工具箱相关的性能数据。很多批处理喜欢对每个文件起一个 `python -c` 或 `node -e`，我测了连续调用 20 次空脚本 `python -c "pass"` 的总耗时：1082.8 ms，平均每次 **54.1 ms**（前一批 10 次 `Measure-Command` 均值约 44.8 ms）；作为对照，PowerShell 进程内执行一次内置 `Get-Date` 平均约 **0.77 ms**。

差着大约两个数量级。如果只是处理几十上百个文件，在 PowerShell 里收集好列表后一次性传给一个 Python 脚本处理（或者直接用 PowerShell 原生命令），比在外面套 `ForEach-Object { python ... }` 循环省下的启动开销要多得多。

## 四、收个尾

把上面几件事浓缩成日常能直接用的四条：

- 带参数或多段命令一律写 `function`，记得带 `@args`，别用 `Set-Alias`；
- 看到乱码先看字节是 `e4...`（UTF-8）还是 `d6...`（GBK），再决定改 `[Console]::OutputEncoding` 还是设 `PYTHONIOENCODING=utf-8`；
- 给外部程序管道喂中文时，用 `[Text.UTF8Encoding]::new($false)`，避开 BOM；
- 高频小脚本合并批处理，少在循环里反复冷启动解释器。
