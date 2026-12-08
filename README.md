# Codex Gemini Relay

简体中文 · [English](README.en.md)

**和 Gemini 把需求聊明白，让 Codex 动手，最后回到同一个聊天验收。** 这是一个运行在 Windows 上的非官方 Codex 桌面插件，当前版本为 `0.4.0`。

Plan with Gemini in Antigravity CLI. Build with Codex. Review in the same chat.

做这个插件，是因为用 GPT-6.2 写代码时有个很具体的烦恼：活儿能干，话却常常说得难懂。用 Antigravity CLI（反重力，命令名 `agy`）里的 Gemini 聊需求、定计划，把实现留给 Codex，就不用在两个窗口间来回复制任务和结果。

```text
你 → agy 问清需求、拟定计划
   → 当前聊天的 Codex 执行，交回结果和核验依据
   → agy 对照需求验收，需要时让 Codex 补做，再用自己的话回复你
```

例如，发送 `/agy 读一下这个目录里的示例 CSV，按项目汇总工时`。Codex 使用当前聊天已获准的工具读取文件，agy 查看汇总结果并回复。也可以打开「agy 全量执行」，让 agy 自己执行并核验。

## 安装

### 🤖 让 AI 自主安装

把下面这句话复制给 Codex 或其他编程助手：

> 帮我在当前 Windows 账户安装 Codex Gemini Relay 0.4.0。有本地仓库就用这份，否则从 https://github.com/gooderno1/codex-gemini-relay 克隆。按 docs/AI_INSTALL.zh-CN.md 先体检、预演，再安装并跑测试，最后告诉我需要亲自完成哪两步。

助手可按[中文安装指南](docs/AI_INSTALL.zh-CN.md)读取 JSON 结果，遇到市场路径或自定义文件冲突时会指出原因。[0.4.0 版本说明（英文）](docs/RELEASE-0.4.0.md)

### 用 PowerShell 安装

需要 Windows、Git、Node.js 24 或更高版本（使用内置 SQLite）、Codex 桌面端，以及 Codex 和 Antigravity 两个 CLI。分别登录两端的个人订阅。要用 Gemini 沟通，在 agy 中选择 Gemini，并保持超额 credits 关闭。项目没有 npm 依赖。插件沿用 CLI 的模型选择，当前桌面控件和智能体指令使用中文。

在仓库根目录运行 `npm run doctor` 体检，再运行 `node scripts/install.mjs` 安装。脚本成功后直接看第 2 步。手动安装从第 1 步开始。

1. 在仓库根目录打开 PowerShell，运行：

   ```powershell
   codex plugin marketplace add .
   codex plugin add agy@codex-agy-local --json
   node scripts/install-desktop-skill.mjs
   ```

2. 在 Codex 选择 **文件 → 新建窗口**，选回聊天。在 **设置 → Hooks** 审阅 agy 的「登记本条消息」「核对接单与工具顺序」「核对最终回执」。三项就绪后可以直接发送无前缀消息，也可以先用显式命令 `/agy 任务` 体验。
3. 在输入框输入 `/agy`，出现候选时选 `prompts:agy`，写上任务后发送。安装标识保留为 `agy@codex-agy-local`。

## 日常使用

| 入口 | 效果 |
| --- | --- |
| `/agy` 或 `/agy 任务` | 为当前聊天开启接待，可同时发送第一项任务。以后直接输入即可。 |
| `/agyoff` 或 `/agy off` | 退出本聊天的接待，下一条普通消息由 Codex 回复。 |
| 额度卡的「本聊天由 agy 接待」 | 切换所选聊天的接待状态。遇到同名聊天难以识别时，在输入框里用命令。 |
| 「agy 全量执行」 | 从下一轮起由 agy 执行和验收。关闭后恢复 Codex 执行。也可以只在一条任务里说「这次请 agy 亲自做」。 |
| 卡片标题的 `?` | 展开或收起接待规则。两张订阅卡显示可用的额度窗口和重置时间。 |

## 数据与权限

开启接待后，本轮任务、**当前聊天**可导出的历史（包括开启前已有的消息），以及支持的原图，会发给已登录的 Antigravity 会话。插件也会读取适用的项目指令和支持的工具记录。验收时 agy 还会收到执行结果和相关工具记录。希望限定分享范围时，可以从空聊天开始。插件在本机运行，两家服务仍会处理经各自客户端提交的请求。

聊天开关、会话对应关系和回执保存在 `%LOCALAPPDATA%\codex-agy\state.sqlite`。退出接待会停止后续自动转交，已有记录保留在磁盘上。工具沿用当前聊天的权限和审批决定。Windows 受限环境中，agy 的专用文件接口每次处理一个不超过 256 KiB 的 UTF-8 文本文件，只读环境仅可读取。

## 额度卡、自启动与卸载

运行 `npm run quota:card -- start --session` 可在本次登录显示额度卡。卡片跟随前台的 Codex 聊天，打开右侧栏或图片预览时自动隐藏。定位依赖 Windows UI Automation 和可识别的桌面控件，桌面改版或不同界面语言可能影响识别。

如需登录时自启动，运行 `.\scripts\card-startup.ps1`。卸载时先在已接待的聊天发送 `/agyoff`，再从仓库根目录运行：

```powershell
.\scripts\card-startup.ps1 -Remove
npm run quota:card -- stop
codex plugin remove agy@codex-agy-local
codex plugin marketplace remove codex-agy-local
```

桌面辅助脚本会在 `CODEX_HOME`（默认 `~/.codex`）下安装 `prompts/agy.md` 和 `prompts/agyoff.md`，并将技能安装到 `~/.agents/skills/agy`。不再使用时可移除辅助脚本安装的副本，再开一个 Codex 窗口。插件还会在 `~/.gemini/config/agents/` 下创建自己的两个定义 `codex-agy-frontdesk` 和 `codex-agy-native-v1`，不再需要时可移除这两项。如需一并清除插件在本机保存的状态，先关闭 Codex 和额度卡，再移除插件的 `%LOCALAPPDATA%\codex-agy` 目录。

## 测试与许可证

在仓库根目录运行 `npm test` 执行自动化测试。验证指南还列有桌面测试窗口及使用个人订阅的可选实测步骤。[验证指南](docs/VERIFICATION.md) · [MIT 许可证](LICENSE)
