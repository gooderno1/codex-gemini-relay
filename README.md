# Codex Gemini Relay

简体中文 · [English](README.en.md)

**和 Gemini 把需求聊明白，让 Codex 动手，最后回到同一个聊天验收。** 这是一个运行在 macOS 和 Windows 上的非官方 Codex 桌面插件，当前版本为 `0.9.1`。

Plan with Gemini in Antigravity CLI. Build with Codex. Review in the same chat.

做这个插件，是因为用 GPT-6.2 写代码时有个很具体的烦恼：活儿能干，话却常常说得难懂。用 Antigravity CLI（反重力，命令名 `agy`）里的 Gemini 聊需求、定计划，把实现留给 Codex，就不用在两个窗口间来回复制任务和结果。

```text
你 → agy 问清需求、拟定计划
   → 当前聊天的 Codex 执行，交回结果和核验依据
   → agy 对照需求验收，需要时让 Codex 补做，再用自己的话回复你
```

例如，发送 `/agy 读一下这个目录里的示例 CSV，按项目汇总工时`。Codex 使用当前聊天已获准的工具读取文件，agy 查看汇总结果并回复。也可以打开「agy 全量执行」，让 agy 自己执行并核验。

## 安装

**首次安装后还需启用三项 Hooks，才能自动接待普通消息。** 在 Codex 选择 **文件 → 新建窗口**，然后打开 **设置 → Hooks**，逐项审阅并启用 agy 的三项 Hook。回到目标聊天询问三项 agy Hooks 是否都已就绪。三项就绪后发送 `/agy`，再发一句普通消息确认由 agy 回复。

### 🤖 让 AI 自主安装

把下面这句话复制给 Codex 或其他编程助手：

> 帮我在当前账户安装 Codex Gemini Relay 0.9.1。有本地仓库就用这份，否则从 https://github.com/gooderno1/codex-gemini-relay 克隆。按 docs/AI_INSTALL.zh-CN.md 先体检、预演，再安装并跑测试，最后分别报告组件安装结果、三项 Hook 的实际状态和我需要完成的桌面操作。

助手可按[中文安装指南](docs/AI_INSTALL.zh-CN.md)读取 JSON 结果，遇到市场路径或自定义文件冲突时会指出原因。[0.9.1 版本说明](docs/RELEASE-0.9.1.md)

### 在 macOS 终端或 Windows PowerShell 安装

需要 Git、带内置 SQLite 的 Node.js（推荐 24 LTS，也支持 22.x 从 22.13 起及 23.4 以上版本）、Codex 桌面端，以及 Codex 和 Antigravity 两个 CLI。分别登录两端的个人订阅。要用 Gemini 沟通，在 agy 中选择 Gemini，并保持超额 credits 关闭。安装和更新无需 npm。插件沿用 CLI 的模型选择，当前桌面控件和智能体指令使用中文。

在仓库根目录运行 `node scripts/install.mjs --check` 体检，再运行 `node scripts/install.mjs` 安装。脚本成功后直接看第 2 步。手动安装从第 1 步开始。

1. 在仓库根目录打开终端，运行：

   ```powershell
   codex plugin marketplace add .
   codex plugin add agy@codex-agy-local --json
   codex plugin add agy-hooks@codex-agy-local --json
   node scripts/install-desktop-skill.mjs
   ```

2. 在 Codex 选择 **文件 → 新建窗口**，选回聊天。打开 **设置 → Hooks**，逐项审阅并启用 agy 的「登记本条消息」「核对接单与工具顺序」「核对最终回执」。
3. 在输入框输入 `/agy`，出现候选时选 `prompts:agy`，写上任务后发送。安装标识保留为 `agy@codex-agy-local`。

### Mac 使用方式

- 在终端运行 `node scripts/install.mjs --check` 确认 Node 和 SQLite 可用。若终端安装成功、桌面却报找不到 `node`，完全退出 Codex，从同一终端运行 `/Applications/Codex.app/Contents/MacOS/Codex` 再查 Hooks。
- 在聊天中用 `/agy` 开启接待，用 `/agyoff` 退出。需要看额度时，在聊天中请助手「查看 agy 和 Codex 额度」，也可以运行 `npm run quota:panel`，在浏览器打开终端打印的本机地址。按 Ctrl+C 关闭面板。
- Mac 上默认由 Codex 在当前聊天执行文件操作，agy 验收。指定「这次请 agy 亲自做」时，受限聊天中的 agy 只能使用已有聊天资料。跟随窗口的浮动卡、卡片开关和登录自启动目前仅在 Windows 提供。
- 更新用 `npm run update:agy`。卸载时先发送 `/agyoff`，然后依次运行 `codex plugin remove agy-hooks@codex-agy-local`、`codex plugin remove agy@codex-agy-local` 和 `codex plugin marketplace remove codex-agy-local`。Mac 聊天状态保存在 `~/.local/state/codex-agy/state.sqlite`。

## 更新已安装的插件

**0.9.1 支持用自然语言指定本轮执行者。** 直接告诉 agy 这次由谁操作即可。agy 按整条消息判断意图，插件核对消息归属和操作权限。若无法切换，回执会说明原因和已有操作。配套 Hooks 保持 0.8.2，已审阅的三项无需重新确认。[本版说明](docs/RELEASE-0.9.1.md)

**0.9.0 优先避免图片超限，恢复时保护已经执行的操作。** 插件按会话去重，历史图片按需读取，多图放不下时分批核验。若 agy 仍报告超限，仅在尚未使用工具或请求权限等安全条件下换会话恢复一次。有操作记录时先核对结果。在聊天内打开「订阅额度 → 查看本聊天最近回执」，可复制原文或脱敏诊断。[本版说明](docs/RELEASE-0.9.0.md)

**从更早的 Hooks 升级到 0.8.2 时需要重新审阅。** 更新后选择「文件 → 新建窗口」，到「设置 → Hooks」逐项审阅三项。插件不会代为确认。

**0.8.5 让已经打开的 Windows 聊天也能用上媒体超限修复。** 旧连接空闲后会在下次调用时核对新版并切换。可用 `agy_status` 返回的 `workerVersion` 确认实际运行版本。[升级说明](docs/RELEASE-0.8.5.md)

**0.8.4 修复了看图过多后聊天没有回复的问题。** 如果 agy 报媒体超限，在原聊天发送下一条消息即可。插件会保留 Codex 聊天记录，换用新的 agy 会话。上轮可能已经写入的内容请先核对，插件不会自动重跑。[恢复说明](docs/RELEASE-0.8.4.md)

**0.8.3 修复了 Windows 升级插件后旧聊天调用 agy 报 `Transport closed` 的问题。** 新连接保留各自的运行文件。更新前已经断开的聊天若仍报错，请等其他任务结束，完全退出并重新打开 Codex，再回到原聊天。先核对上一次操作的结果，避免重复执行。已就绪的「agy 接待 Hooks」保持 0.8.1，无需重新审阅。[升级说明](docs/RELEASE-0.8.3.md)

**从 0.4.4 更新时卡在「Use Node.js 24+ with node:sqlite」**，先点「重新检查」，再点「安装 0.5.2」或更高版本。即使上次已下载源码，也可在原目录继续。若仍提示 Node 版本过低或 SQLite 不可用，请安装带内置 SQLite 的 Node.js 24 LTS，双击原安装目录里的 `Update.cmd` 重试，无需卸载插件。

**Windows 用户可点击额度卡右上角的「更新」**。从 0.6.0 起也可右键系统托盘图标，选择「检查更新」。窗口顶部显示检查结果，下面并排展示当前版本和最新正式版。有新版时点带版本号的「安装」按钮。安装完成后可看到结果和三项 Hooks 状态。长说明可滚动，右键选择「复制说明」。在 Codex 选择 **文件 → 新建窗口** 加载新版。也可双击原安装目录的 `Update.cmd`，或请 Codex 代为更新。

在安装目录运行 `node scripts/update.mjs --check` 检查版本和安装目录的 Hooks，不安装更新。运行 `node scripts/update.mjs` 执行更新。更新器从该仓库的 `origin` 选择最高的 `vX.Y.Z` 标签，沿用已登记的插件和聊天设置。网络中断后可重复运行。

从 0.5.4 起，新版更新窗口每次检查会逐项显示安装目录的 Hooks 状态。目标聊天可能属于另一个项目，请以该聊天额度卡中的检查结果为准。从旧版升级后，关闭旧更新窗口，再从新版额度卡点「更新」即可使用新界面。

从 0.5.3 起，根目录和 `docs/` 下未暂存的 Markdown、TXT 修改及新增笔记可以保留，前提是新版不改动同一路径。其他本地改动会暂停更新并列出文件名。旧更新器若卡在「原安装目录有本地修改或未跟踪文件」，请按[首次升级说明](docs/RELEASE-0.5.3.md)处理。

**从 0.4.0 首次升级**时，旧安装目录还没有更新器。正式标签发布后，在原 Git 安装目录用 PowerShell 运行一次：

```powershell
git fetch origin tag v0.4.1
if ($LASTEXITCODE -eq 0) { git merge --ff-only --no-autostash --no-overwrite-ignore v0.4.1 }
if ($LASTEXITCODE -eq 0) { node scripts/update.mjs }
```

## 日常使用

| 入口 | 效果 |
| --- | --- |
| `/agy` 或 `/agy 任务` | 为当前聊天开启接待，可同时发送第一项任务。以后直接输入即可。 |
| `/agyoff` 或 `/agy off` | 退出本聊天的接待，下一条普通消息由 Codex 回复。 |
| 额度卡的「本聊天由 agy 接待」 | 切换当前前台聊天的接待状态。遇到同名聊天难以识别时，在输入框里用命令。 |
| 「agy 全量执行」 | 从下一轮起由 agy 执行和验收。关闭后恢复 Codex 执行。也可以只在一条任务里说「这次请 agy 亲自做」。 |
| 卡片标题的 `?` 和下方的 Hooks 状态条 | 问号展开或收起说明。待处理时点状态条看逐项结果和步骤，收起后复查。就绪时点状态条可刷新，未核验时可重试。 |

**新建聊天时**，Windows 额度卡识别出当前草稿后就会显示「首条起由 agy 接待」和「agy 全量执行」。打开接待后直接输入第一条消息，发出前可以取消。选择只跟随该草稿，首条消息提交后绑定到对应的本地聊天。已选项目会提前核验 Hooks，未选项目时在提交时核验。三项 Hooks 就绪后，已开启接待的聊天才能自动转交普通消息。若多个窗口或同名项目导致草稿无法确认，可以直接用 `/agy 任务`。

**多轮交办时**，确认已有最终正文后，插件不会要求 Codex 自动重发全文。正文与 agy 回执有实质差异时会提示核对。只有确认缺少最终消息，才会尝试从缓存补取一次。用户再次提问会正常收到回复。

## 数据与权限

开启接待后，本轮任务、**当前聊天**可导出的历史（包括开启前已有的消息），以及支持的原图，会发给已登录的 Antigravity 会话。插件也会读取适用的项目指令和支持的工具记录。验收时 agy 还会收到执行结果和相关工具记录。希望限定分享范围时，可以从空聊天开始。插件在本机运行，两家服务仍会处理经各自客户端提交的请求。

Windows 上的聊天开关、会话对应关系和回执保存在 `%LOCALAPPDATA%\codex-agy\state.sqlite`。退出接待会停止后续自动转交，已有记录保留在磁盘上。工具沿用当前聊天的权限和审批决定。Windows 受限环境中，agy 的专用文件接口每次处理一个不超过 256 KiB 的 UTF-8 文本文件，只读环境仅可读取。

## Windows 托盘、额度卡与卸载

从 0.7.2 起，托盘、独立窗口、设置和更新窗口统一使用[蓝绿双环图标](docs/brand/README.md)。从吸附切到独立时，原卡片保持可见，独立窗口绘制完成后接替它。

从 0.7.0 起，Windows x64 用轻量原生进程保持托盘、额度卡、窗口识别和插件连接。绘制卡片、打开设置、读取额度和执行任务时才启动相应程序。使用仓库安装器或更新器，安装后用 `node scripts/install.mjs --check --json` 确认 `native-entry` 为 `ready`。只执行 `codex plugin add` 会保留通用 Node 入口。详见[内存实测与复测方法](docs/MEMORY-0.7.0.md)。

在额度卡标题行点 **吸附 ⌄** 或 **独立 ⌄** 切换显示方式，选择后自动保存。最窄的摘要卡点 **订阅额度 ⌄**。点 **齿轮** 打开窗口设置，选择图示、运行方式和独立窗口选项，点「保存」应用。未识别聊天时也能用这两个入口。

独立卡默认显示在当前 Codex 窗口上方。想让它也盖在其他应用上方，可在窗口设置中打开「窗口置顶」。要切回吸附，点 **独立 ⌄ → 吸附在 Codex 内**。如果打开了右侧栏或图片预览，请先收起它。

打开 Codex 桌面端并加载插件后，在任务栏右下角或 **∧** 中找到 **Codex Gemini Relay · 订阅额度**。组件运行时保留一个托盘图标。左键查看额度，右键打开菜单。

| 右键菜单 | 使用方法 |
| --- | --- |
| 检查更新 | 直接打开更新窗口。看到可用版本后，点「安装」才会升级。卡片无法定位或异常退出时也可以用。 |
| 切换到独立窗口 / 恢复吸附 | 保存显示方式。独立窗口可拖动「订阅额度」移动，拖动左右边缘调宽，点 × 收回托盘。恢复吸附前先打开 Codex 聊天，定位失败会保留独立窗口。 |
| 窗口设置… | 分别选择显示方式和运行方式。独立窗口可设为置顶、记住位置或恢复默认位置。 |
| 退出组件 | 结束本次运行。保留 Codex 和原有聊天设置。 |

新安装默认**吸附在 Codex 内**并**随 Codex 启停**。打开右侧栏或图片预览时吸附卡会隐藏。左键托盘可临时用独立窗口查看，点 × 后恢复原偏好。最后一个 Codex 桌面窗口关闭约 12 秒后组件退出，期间重新打开窗口会取消退出。

选择**登录后常驻**可在登录 Windows 后启动托盘，即使未打开 Codex 也能看额度、检查更新。旧版已启用的受管登录项会自动迁移。若 Codex 改版导致插件没有加载且托盘也未启动，可从原安装目录双击 `Update.cmd`。

点进独立卡后，卡片会继续读取刚才的 Codex 聊天。切到其他应用时，已识别聊天的开关变为只读。打开了多个 Codex 窗口时，先切到目标聊天。点开关时会再次核对前台窗口、标题和本地聊天标识，项目 Hooks 单独检查。没有足够信息时隐藏或禁用开关，额度和更新仍可用。

也可用 `npm run quota:card -- start --session` 临时启动，或运行 `.\scripts\card-startup.ps1` 登记登录启动。卸载前，在已接待的聊天发送 `/agyoff`，然后从仓库根目录依次执行以下命令。

```powershell
.\scripts\card-startup.ps1 -Remove
npm run quota:card -- stop
codex plugin remove agy-hooks@codex-agy-local
codex plugin remove agy@codex-agy-local
codex plugin marketplace remove codex-agy-local
```

桌面辅助脚本会在 `CODEX_HOME`（默认 `~/.codex`）下安装 `prompts/agy.md` 和 `prompts/agyoff.md`，并将技能安装到 `~/.agents/skills/agy`。不再使用时可移除辅助脚本安装的副本，再开一个 Codex 窗口。插件还会在 `~/.gemini/config/agents/` 下创建自己的两个定义 `codex-agy-frontdesk` 和 `codex-agy-native-v1`，不再需要时可移除这两项。如需一并清除插件在本机保存的状态，先关闭 Codex 和额度卡，再移除插件的 `%LOCALAPPDATA%\codex-agy` 目录。

## 测试与许可证

在仓库根目录运行 `npm test` 执行自动化测试。验证指南还列有桌面测试窗口及使用个人订阅的可选实测步骤。[验证指南](docs/VERIFICATION.md) · [MIT 许可证](LICENSE)
