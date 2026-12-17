# v0.9.1 macOS 实机验收

2026-12-17，Apple Silicon，macOS 26.6.2（25G83）。正式版通过本机安装、升级和个人订阅聊天验收。普通消息由 agy 接待，Codex 按交办读写合成工时文件，agy 在原会话验收。退出接待后，下一轮由 Codex 回复。

## 版本与环境

GitHub 最新正式 Release 与 `origin` 最高正式标签均为 `v0.9.1`，提交为 `52744f7`。起始工作区的 HEAD、包清单和主插件清单均为 `0.5.0`，含未提交修改。该目录的常规 Git fetch 在检查本地引用时报告一个 Codex 检查点指向缺失对象。测试取自正式标签的干净克隆，当前账户使用单独的长期安装目录。[正式版本](https://github.com/gooderno1/codex-gemini-relay/releases/tag/v0.9.1)

实机使用宿主自带的 Node.js 24.22.3、Codex CLI 0.171.0-alpha.13.2，以及 Google 官方安装包的 arm64 Antigravity CLI 1.5.32。下载校验通过，真实 agy 完成 ACP 协议版本 1 握手。Codex 已登录 ChatGPT。用户在本机终端完成 agy 个人订阅登录，`agy login --status` 退出 0，relay 订阅体检通过。用户审阅三项 Hooks 后，在一次性项目和当前聊天分别刷新状态，三项均为 `ready`。

## 实测结果

| 入口 | 观察结果 |
| --- | --- |
| 自动化套件 | 首次运行 153 项，149 项通过，4 项跳过。在隔离 Python 环境补齐可选的 `pypdf` 后整套重跑，150 项通过，0 项失败。余下 3 项为 Windows 文件句柄和图片预览测试。 |
| 安装 | 分别在隔离配置和当前用户配置运行体检、预演、安装及复查。安装器的 10 项复查均为 `ready`。真实 Codex CLI 登记主插件 `0.9.1`、独立 Hooks `0.8.2`，两者均已安装并启用。 |
| 已安装服务 | 从缓存清单启动 MCP 服务，再让真实 Codex 宿主在合成项目中连接。七个工具可发现，两个 UI 资源可读取。空聊天绑定成功，接待关闭，`agy_status.workerVersion` 为 `0.9.1`。 |
| Hooks 待审阅时的命令 | 在一次性只读聊天中明确指定命令所用的插件工具。`/agy` 调用 `agy_open`，保存接待选择并提示等待审阅。`/agyoff` 调用 `agy_submit` 后，复查为关闭，下一条普通消息由 Codex 按要求回复随机校验词。 |
| 更新器 | 当前账户查询 GitHub 得到已安装、最新均为 `0.9.1`。在另一隔离配置实际安装 `v0.9.0`，查到 `available`，执行更新后为 `updated`，再次查询为 `current`。升级后的 Git 提交与正式标签相符。隔离配置重复运行同版本更新也返回 `current`。 |
| Hooks 迁移 | 真实 Codex CLI 配合合成版本完成旧包迁移、重复安装、仅更新主插件、更新 Hooks 包及移除主插件。主插件更新保留三项 Hook 的键和摘要，Hooks 包内容变更后三项摘要都改变。 |
| Mac 原生等待提醒 | 从已安装缓存调用 `watchSilence`，将本次测试的静默间隔设为 450 毫秒。通过 macOS 辅助功能在合成标签对应的真实弹窗点「继续等待」，观察到第二个弹窗，再点「停止」。等待方收到一次取消。 |
| 额度网页 | 从已登记的安装目录启动 `scripts/quota-panel.mjs`，本机回环网页和额度 JSON 返回 HTTP 200。登录后两个供应方均有有效的额度读数，独立配置的 Chrome 在 agy 和 Codex 标题下都渲染了额度条，并显示刷新按钮。 |
| 宿主插件探针 | 登录前 `scripts/verify-plugin.mjs` 只能读到 Codex 额度。登录后在一次性项目中重跑，探针退出 0，服务为 `connected`，两个供应方均有额度窗口，订阅额度页面可读，空聊天持续关闭。 |

同一提交在 macOS 15 的 Apple Silicon 和 Intel CI 均通过。CI 使用替身验证 agy 发现，Intel 证据来自 CI。[GitHub Actions](https://github.com/gooderno1/codex-gemini-relay/actions/runs/50071962786)

## 个人订阅聊天验收

下列三个入口通过本机 Codex app-server 向各自的一次性聊天提交消息，使用当前账户已安装的 `agy-local` 和已审阅的三项 Hooks。测试输入与工时文件均为现场生成的合成资料。

| 入口 | 实际结果 |
| --- | --- |
| `node scripts/verify-composer-mode.mjs --standalone` | 只读聊天发送 `/agy` 后开启接待。连续两条无前缀消息各得到一条最终回复，均与保存的 agy 原文一致，两轮复用同一 agy 会话。`/agyoff` 后下一条普通消息由 Codex 回复，agy 回执数保持为两条。 |
| `node scripts/verify-handoff.mjs` | 脚本通过聊天状态接口开启一次性工作区聊天的接待，再提交普通消息。六轮各有一条最终回复，三轮接待均有宿主 Hook 登记，显示文字与 agy 回执逐字一致。工时任务依次调用 `agy_submit`、`read_hours_csv`、`save_hours_summary` 和 `agy_review`，交办和验收使用同一 agy 原生会话。退出后 Codex 单独回复了指定词。 |
| `node scripts/verify-handoff.mjs --explicit` | 新聊天第一条直接提交 `/agy 任务`。同一回合完成交办、一次读取、一次保存并读回，以及原 agy 会话验收。独立重算所有项目小计和合计，与新生成的磁盘结果相符。唯一一条最终回复与保存的回执逐字一致。 |

两次工时任务都在消息中授权了两个固定文件操作。每次宿主记录读取工具一次、保存工具一次，保存工具写入后从磁盘读回。逐份重算 CSV 的六行数据，三个项目小计和总计均与各自的磁盘 JSON 相符。六轮聊天的验收副本另经 SHA-256 核对，与原件一致。

这组六轮中，测试宿主收到五次 `agy_submit` 和一次 `agy_review` 的 MCP 确认请求，均按合成任务授权接受。文件操作来自当前聊天提供的两个固定工具，运行记录中的 shell 调用为零。[验收入口](VERIFICATION.md#installed-plugin-and-handoff)
