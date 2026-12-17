# Codex Gemini Relay v1.0.0

## Mac 菜单栏看板

打开 Codex 并加载插件后，点菜单栏双环图标即可查看 agy 与 Codex 的全部订阅窗口。每行显示剩余比例与本地重置时间，分组显示服务提供的手动重置余次。看板约每两分钟刷新一次，点「刷新额度」可立即重读。点「更新」单独检查正式版，选择安装才会升级。

- 独立窗口支持拖动、调宽、置顶、记住位置和窄窗摘要。可切换到吸附模式。右键菜单栏图标可打开更新、窗口设置或退出。登录常驻需主动选择。
- 当前项目三项 Hooks 通过后，可按聊天选择 agy 接待、全量执行，或在识别出的新聊天草稿上预选。看板只在能核实前台聊天时接受切换。多个窗口、重名或信息不完整时，请直接在原聊天输入 `/agy`、`/agy 任务` 或 `/agyoff`。
- Mac 受限聊天可按现有权限逐次读写单个 UTF-8 文本文件，最大 256 KiB。只读聊天不能写入。完整权限下支持经授权的大图内存预览。检测 Python 3 并提示文档读取条件。
- 1.0 系列保留运行中的服务文件。兼容补丁可在空闲时切换，进行中的审批、执行和交验不主动切版。

## 升级步骤

1. 在原安装目录运行 `node scripts/update.mjs`。Windows 也可从原有额度卡更新。安装器使用本机 Apple 命令行工具或 Xcode 构建 Mac 应用，最低 macOS 13。新安装缺少工具时仍可使用命令行和聊天内的额度页。
2. **主插件与独立 Hooks 均升级到 1.0.0。** 在 Codex 选择「文件 → 新建窗口」，进入「设置 → Hooks」，逐项审阅「登记本条消息」「核对接单与工具顺序」「核对最终回执」。旧连接可能仍运行旧版本。使用 `agy_status` 核对新窗口的服务版本和项目状态。
3. 查看额度和检查更新无需辅助功能权限。要使用聊天开关和吸附，按需在 macOS 辅助功能设置里允许看板识别前台窗口。升级不会自动信任 Hooks、改变聊天接待选择或开启超额计费。

[Mac 实机与隔离验收记录](VERIFICATION-MACOS-1.0.0.md) · [安装指南](AI_INSTALL.zh-CN.md)

## English

The Mac menu bar app displays every returned quota window, reset times and manual reset counts. Refreshing quotas and installing updates are separate actions. The app supports detached and attached views, optional login startup and verified per-chat controls. Ambiguous windows fall back to commands in the original chat. Scoped text operations retain host approval and permission checks.

The native Mac app builds locally with Apple Command Line Tools or Xcode on macOS 13 or later. Open a new Codex window after this major upgrade and review all three hooks for the 1.0.0 companion. Existing sessions may keep their original worker. The Windows x64 executable is unchanged.
