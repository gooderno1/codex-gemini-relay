# 用 AI 助手安装 Codex Gemini Relay

简体中文 · [English](AI_INSTALL.md)

在 macOS 或 Windows 上安装 `1.1.2` 时，助手可以检查环境、注册本地插件市场、安装插件并复查安装结果。你负责登录个人订阅，并在 Codex 桌面端审阅 Hooks。

使用 Kiro 时以 `relay_status` 的 `refresh:true` 核对客户端、登录、模型和 `hooks.kiroReady`。在一次性聊天中用 `/kiro` 开启，收到普通消息的 Kiro 回执后才算持续接待通过。agy 与 Kiro CLI 至少安装一个。Crew 另需 Windows 和 Kiro CLI。

## 回答「现在能用了吗？」

在目标聊天调用 `agy_status` 并传入 `{"refresh":true}`。如果助手还没有这个工具，在目标项目目录用 Node 运行本仓库的 `scripts/install.mjs --check-hooks --json`（脚本路径可用绝对路径）。读取 `hooks.status` 并检查每一项。

- `action_required` 时说明哪些 Hook 缺失、关闭或待审阅，请用户按下方桌面步骤启用。
- `unknown` 或 `not_checked` 时说明自动接待尚未核验。安装器的 `ok` 只表示该次命令执行成功。
- `ready` 时可报告三项 Hooks 已就绪。若聊天尚未接待，发送 `/agy`，再发一句普通消息。收到 agy 回执后，才可报告这个聊天已实测可用。

## 选定安装目录

如果已有本项目的本地仓库，从仓库根目录开始。首次安装可运行：

```powershell
git clone https://github.com/gooderno1/codex-gemini-relay.git
cd codex-gemini-relay
```

确认 `package.json` 的名称为 `codex-gemini-relay`，版本为 `1.1.2`，并查看 `scripts/install.mjs`。选一个可以长期保留的位置，Codex 会把这个目录登记为本地市场来源。

## 检查、安装和复查

在仓库根目录逐条运行。每次读取标准输出中的 JSON，遇到 `ok: false` 或非零退出码，先查看失败步骤的 `code` 和 `remedy`。

| 命令 | 怎么判断结果 |
| --- | --- |
| `node scripts/install.mjs --check --json` | 核对操作系统、Node.js、SQLite、Git、Codex CLI 和至少一种协作客户端、订阅配置和桌面入口。`missing` 或 `needed` 表示组件待安装。 |
| `node scripts/install.mjs --dry-run --json` | 查看标为 `planned` 的动作。预演只读，不会修改安装状态或发起模型请求。 |
| `node scripts/install.mjs --json` | 注册市场、安装插件与桌面入口，默认通过 `verify-install` 复查插件登记、缓存入口、Windows 原生服务和桌面命令。重复执行会识别已有组件。 |
| `node scripts/install.mjs --check --json` | 确认 `marketplace`、`plugin`、`hook-plugin`、`desktop` 都为 `ready`。Hooks 信任状态需另行检查。 |

Windows 安装器从仓库将 x64 原生程序复制到当前用户的运行目录，为本版本插件生成本机绝对路径。复查 `native-entry` 为 `ready`。如果 `configure-native` 失败，保留自定义清单和宿主锁，核对本地缓存及运行目录。不要把本机生成的路径提交到源码仓库。

### macOS 看板与后台服务

- 主插件的 `version` 应为 `1.1.2`，独立 Hooks 的 `hookVersion` 应为 `1.1.0`。已安装 1.1.0 版 Hooks 时，更新主插件会保留该组件和已有审阅结果。检查目标项目的三项 Hook，仅对待确认项提示用户审阅。
- 本机看板需要 macOS 13 及以上版本、Apple 命令行工具或 Xcode。安装器先编译看板和当前版本的文件助手，验证成功后才换入应用。后台服务沿用 Node，`configure-mac-worker` 为正在运行的连接保留相应版本的资源。
- 安装后复查 `mac-board`。状态为 `ready` 表示本地组件已准备好。宿主下次加载插件时才会自动启动看板。可运行 `node scripts/install-mac.mjs status` 分别查看磁盘版本 `version`、进程版本 `loadedVersion`、`running` 与登录项 `login`。手动 `start` 可打开已有看板，`restart` 可加载新版本，`stop` 暂停本次宿主会话内的自动启动。保留原安装目录。
- 只有看板识别聊天和吸附窗口需要辅助功能权限。由用户在系统设置中为 Codex Gemini Relay 授权。保留一个前台 Codex 窗口，窗口、聊天或草稿与本地记录唯一匹配时才能切换接待。无法确认或多窗口时，在原聊天用 `/agy` 或 `/agyoff`。未授权也可以查看额度和更新。
- 检查吸附时，保留聊天右侧的「来源」「更改」或「输出内容」卡片。看板应与卡片对齐，在卡片下方留出 12 点间距。宽度较小时使用紧凑布局。依次打开「窗口设置」「插件更新」和「使用帮助」，每页都应保持在卡片下方。返回首页后，检查高度是否随内容调整。若没有安全的留白，看板会让位。右键点菜单栏双环图标查看原因，可放大聊天窗口、关闭遮挡的预览或改用独立窗口。

### 其他安装选项

Windows 的服务和页面按内容校验后保存在用户运行目录中。保留正在使用的旧副本。若出现 `SCAN_UNAVAILABLE`，安装器未能核验旧连接。遇到 `Transport closed` 时，请等其他任务结束再重启 Codex，并在原聊天复查状态。不要自动重发任务。

只有用户要求登录 Windows 或 macOS 时启动额度卡，才加 `--with-startup`。若用户选择 `--skip-verify`，交付时说明跳过了安装复查。完整开发测试可在开发环境单独运行 `npm test`。

## 更新已有安装

若升级 1.1.0 时遇到 `verify-tests`，重新检查后直接更新到 1.1.1 或更新版本。旧窗口可能仍显示更新前的版本。保留原安装目录、PowerShell 策略和 Hooks 信任设置。

从 0.8.0 起，`plugin` 对应主插件，`hook-plugin` 对应独立的 `agy-hooks@codex-agy-local`。两者版本分别见 `version` 与 `hookVersion`，允许不同。只升级主插件时保留已安装的 Hooks。若组件已停用，保留用户选择。安装成功后仍需按目标项目的 `hooks.status` 核验。

从 `codex plugin marketplace list --json` 读取 `codex-agy-local` 的 `root`，在该目录执行 `node scripts/update.mjs --check --json`。只询问版本时，报告 `installed`、`latest` 和 `status`。用户要求更新时，执行 `node scripts/update.mjs --json`。0.4.0 首次升级按[首页的引导](../README.md#更新已安装的插件)取得更新器。

更新成功后报告前后版本、`hooks` 和返回的额度卡提示，请用户新建 Codex 窗口加载插件。`ahead` 表示本机版本高于最新正式版。`error` 的 `message` 给出处理方式，修复后可重跑。

## 遇到冲突

- **Mac 看板不可用**（`MAC_BOARD_UNAVAILABLE`）。首次安装可能仅警告，须明确报告尚无原生看板。若现有看板需要重新编译或请求了登录启动，安装器会停止。检查系统版本，需要时由用户完成 `xcode-select --install`，再运行安装器。临时可用 `node scripts/quota-panel.mjs` 打开网页额度面板。
- **Mac 构建失败或文件冲突**（`MAC_BUILD_FAILED`、`MAC_BOARD_CONFLICT`）。编译失败可在原目录运行 `node scripts/install-mac.mjs install` 定位原因。若同名应用、启动配置或登录项已有自定义内容，保留文件并报告冲突。

- **Node 与 SQLite**（`NODE_SQLITE_REQUIRED`）。如果旧版更新器提示需要 Node 24，先重新检查并安装 0.5.2 或更高版本。支持带内置 SQLite 的 Node 22.x（从 22.13 起）或 23.4 及以上。运行 `node -p "process.version + ' ' + process.execPath"` 核对终端的 Node，额度卡可能仍使用启动时的旧版本。必要时安装 Node.js 24 LTS，打开新终端在原目录运行 `node scripts/update.mjs`。Windows 也可双击 `Update.cmd`。保留原目录与插件登记。

- **旧市场路径**（`MARKETPLACE_CONFLICT`）。运行 `codex plugin marketplace list --json` 核对 `codex-agy-local` 指向哪个目录。用户明确选择迁移后，运行 `codex plugin marketplace remove codex-agy-local` 移除旧的市场登记，在新仓库重新预演并安装。保留原目录和聊天数据。
- **自定义文件或停用状态**（`DESKTOP_CONFLICT`、`PLUGIN_DISABLED`）。说明冲突的组件，由用户决定是否保留或启用。
- **环境或计费设置**。按错误提示补齐缺失的工具，或请用户核对 Antigravity 的订阅、超额 credits 和计费环境变量。不要输出密钥。若宿主文件被锁定，等现有操作结束后再重新体检。

## 用户完成桌面设置

1. 首次安装或更新斜杠命令后，打开 **文件 → 新建窗口**，在新窗口选回聊天。
2. 首次安装或将旧版 Hooks 升级到 1.1.0 时，打开 **设置 → Hooks**，逐项审阅「agy 接待 Hooks」的「登记本条消息」「核对接单与工具顺序」「核对最终回执」。这一步由用户确认。三项均为 `ready` 时，无需提示再次审阅。

审阅完成后，在一次性聊天发送 `/agy`，再发送普通消息验证接待。Mac 原生看板与接待链路分开验收。[看板使用与卸载](../README.md#mac-看板) · [返回中文首页](../README.md)
