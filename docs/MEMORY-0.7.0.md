# Windows 常驻内存实测 · v0.7.0

2026-12-14，Windows x64，系统内部版本 26300，Node.js 25.2.1，Codex CLI 0.177.4。

**本机实测的三组常驻样本均低于 30 MiB。** 额度刷新、实际任务和用户打开的窗口会产生短时额外开销。数据来自下列观察窗口，无法推断任意连接数或全天峰值。

| 本次场景 | 采样时长 | 样本 | 常驻中位数 | 常驻 P95 | 常驻最高 | 含临时进程的平均值 | 含临时进程的峰值 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 安装后的真实桌面，12 至 14 条连接，有实际工具活动 | 354.9 秒 | 3,279 | 12.05 | 12.70 | 14.60 | 51.76 | 591.73 |
| 实际托盘和卡片，另取 10 条固定的隔离连接，包含自动刷新 | 285.0 秒 | 2,633 | 11.82 | 13.73 | 14.04 | 18.63 | 140.40 |
| 恢复随 Codex 启停，桌面非前台，13 条连接 | 189.9 秒 | 1,732 | 9.26 | 9.38 | 9.40 | 9.28 | 9.40 |

所有内存值均为 MiB。采用 Windows 进程私有工作集，以 1,048,576 字节折算。托盘、卡片、UI Automation 识别器、指定范围内的全部 MCP 连接及直接控制台宿主计入常驻。整棵进程树另计 Node、绘制和设置程序、agy、Codex CLI 及其后代。独立运行的桌面宿主、测量器和测试驱动不计入插件。三次观测均未调用清空工作集接口。前两组有时间重叠，共享同一实际卡片，各自只计该组连接。第三组在测试连接全部退出后进行。

- 同机 v0.6.3 的现场基线为卡片组 309.14 MiB，加 10 条连接和对应控制台后合计 488.09 MiB。基线是一次现场读数。v0.7.0 固定 10 条连接的常驻 P95 为 13.73 MiB，含自动刷新的时间加权平均值为 18.63 MiB。单独计算卡片组和它的临时进程，平均 13.04 MiB。
- 固定连接组已实际完成初始化、工具发现和资源读取，确认工作进程退出后开始采样。超过 30 MiB 的整树时间约 19.20 秒，agy 被采到约 15.84 秒。采样结束后，全部连接均可再次读取页面。
- 真实桌面组的全部后代在约 65.86 秒内超过 30 MiB。最高时刻包括正在执行的临时工具进程。连续接待、实际模型回复和审批等待需要保留正在进行的工作。30 MiB 是常驻目标，执行过程没有硬上限。
- 约每 0.11 秒采样，时间加权平均按每行到下一行的实际间隔计算，分位数按样本排序取最近秩。进程创建和退出之间仍可能存在采样未捕获的瞬时峰值。单独的 24 小时实机观察已开始，本报告没有将它计为已通过。

## 复测

在仓库根目录使用 Windows PowerShell 7。先用安装器安装并检查三个 Hooks，保持 Codex 聊天在前台。第一条命令在临时用户目录注册插件并保持 10 条连接。看到所有工作进程退出后，再在第二个终端运行后两条命令。

```powershell
node --no-warnings scripts/verify-native.mjs 360
.\scripts\measure-native.ps1 -Seconds 285 -Output local_dev_work/ten.csv
node scripts/summarize-memory.mjs local_dev_work/ten.csv
```

真实桌面组以实际 Codex app-server 的 PID 选择连接，脚本在每个样本重新清点。退出重启和应用更新后要重新确认宿主 PID。若发现同一宿主仍有旧版常驻服务，先核对插件入口和新窗口加载情况。

```powershell
Get-CimInstance Win32_Process -Filter "Name like 'Relay-%'" |
  Where-Object CommandLine -Match '--mcp' | Group-Object ParentProcessId
.\scripts\measure-native.ps1 -DesktopServer $serverId -Seconds 355 -Output local_dev_work/live.csv
node scripts/summarize-memory.mjs local_dev_work/live.csv
```

其中 `$serverId` 是上一步确认的桌面服务 PID。实际采集前先给该变量赋值。长测工具用 `.\scripts\build-native.ps1 -Observer` 单独编译。生成的 `local_dev_work/build-native/observe.exe` 接受运行时文件名和秒数，最长 86400 秒。在新的本地测试目录启动，每秒采样同一会话和相同版本文件名的进程及其后代，按分钟更新 `daily.csv` 和 `status.json`。长测不启动工具调用，也不保持虚拟连接。没有活动进程或读取不完整的样本不计入活跃平均值。退出登录、关机或换版本会影响覆盖率。

## 构建与交付

Windows 原生入口源代码位于 [plugins/agy/native](../plugins/agy/native)，用 [build-native.ps1](../scripts/build-native.ps1) 在安装了 MSVC x64 和 Windows SDK 的机器上构建。发布包含预编译的 x64 程序，普通安装无需 C++ 工具链。该程序未签名。本机以相同工具链重复构建得到相同的 SHA-256。

```text
433F09359394BB2F0D4B895DBB2347DE38C9EDB094F014BDBB06EFCA465A2658
```

安装器在用户运行目录按内容摘要保存程序和本版本工具清单，运行中的文件不会占用 Git 工作区。托盘和卡片通过原有状态入口管理。只在状态变化时使用原 WinForms 控件生成显示内容，设置、菜单和更新窗口按需打开。MCP 连接分别处理握手、工具清单和探活，业务请求交给该连接自己的 Node 服务。处理中的请求、待确认操作和未取回结果会阻止提前退出。关闭聊天连接时取消未完成操作。
