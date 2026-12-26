---
title: "终端里的效率，从少量别名和函数开始"
description: "别急着武装到牙齿，先给最高频的几个操作加别名。几个我在 PowerShell 里每天用的片段。"
date: 2026-08-18
tags: ["终端", "效率"]
series: "工具的手感"
seriesOrder: 3
updated: 2026-12-17
---

很多人的终端配置很豪华，但也有人跟我一样，只想让每天敲几百次的几个操作更省事。别名和简单函数就够了。

## 给最高频命令加别名

先统计自己每天在敲什么，再给它们加别名。别一次加五十个，用不上几个反而记不住。

```powershell
Set-Alias ll  Get-ChildItem
Set-Alias ..  Set-Location ..
```

`Set-Alias` 的值只能是**单个命令名**，不能带参数，也不能是 `git status` 这种带空格的命令行——写 `Set-Alias gs git status` 会报“找不到接受自变量的位置参数”，加引号后调用也会报“术语不被识别”。多词命令一律放到下面的函数里写。

## 带参数的命令用函数而非别名

像 `git status`、`git add`、`git commit` 这种多词命令，用函数包一层，并用 `@args` 把后面的参数原样转发：

```powershell
function gs { git status @args }
function ga { git add @args }
function gc { git commit @args }
```

这样敲 `gs -sb` 就会执行 `git status -sb`，既省字又不会卡住参数。

## 多条命令组合写成函数

当一件事需要两条以上命令组合，同样封装成一个函数，放进 profile：

```powershell
function Find-PortProcess($port) {
  Get-NetTCPConnection -LocalPort $port -State Listen |
    ForEach-Object { Get-Process -Id $_.OwningProcess }
}
```

之后输入 `Find-PortProcess 3000`，一次调用，省去每次回忆那条长命令。

## 少打字 vs 好记忆

> 别名省的是每次敲击，函数省的是每次回忆。

别名的收益是“打字变短”，只适合单命令；函数的收益是“省掉整段记忆，还能接参数”——绝大多数高频操作都属于后者。

## 一条铁律

刚加完别名/函数的那一周，如果发现自己从没用过，就删掉。终端配置的目标是让操作更快，不是让配置看上去很专业。

这些片段我都放进 dotfiles 仓库托管，换机器拉下来即可用。
