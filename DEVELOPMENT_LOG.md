# Release notes

## 0.5.4

Windows 额度卡保留独立的问号和 Hooks 状态条。已识别的项目显示三项是否就绪，待处理时可看每项的原因和启用步骤，收起说明或点击重试会跳过状态缓存。未识别聊天时保留额度与未核验原因，隐藏两个开关。浅色卡以蓝色、青色区分两组额度，深色卡提高背景与数字亮度，窄卡保留最低剩余与重置时间。

检查更新时并行查询正式版与安装目录的 Hooks。更新窗口逐项显示结果，远端版本读取失败仍可查看本地核验结果。项目识别规则、接待授权和 Hook 信任决定保持原样。

本机 Windows 环境使用 Node.js 22.13.0、24.24.0、25.2.1 分别通过 57 项测试。原生布局自检覆盖 188、260、302 逻辑像素与五档缩放。示例数据复核浅色、深色、未识别聊天、待生效、帮助和更新界面。隔离窗口 18 个可见性场景通过，真实指针验证全量执行、更新入口、展开与收起、两种重试和正文穿透。

在隔离账户目录中用真实 Codex CLI 和本地 Git 发布源，从 0.5.3 原生更新窗口安装 0.5.4。核对本地笔记、测试数据与缓存服务版本及七个工具。重新打开新版窗口，验证待审阅、混合状态、全部关闭、远端不可用、本地结果保留与重试恢复。以上不涉及用户日常安装和真实聊天的接待切换。

## 0.5.3

更新器在核对目标正式版后比较本地改动与本次发布涉及的路径。保留根目录与 `docs/` 中不冲突的未暂存或新增 Markdown、TXT 文件。暂存、删除、冲突、插件及脚本等改动仍会暂停安装，并在窗口列出最多三个待检查的文件名。更新过程不暂存、不清理本地修改。

Windows 隔离环境用真实 Codex CLI 和 0.5.1 原生更新窗口复现了源码已到 0.5.2、插件仍为 0.5.1、仅改动根目录 `AGENTS.md` 时被拦截的问题。快进至本地 0.5.3 测试标签后，原窗口成功补装并复查，缓存服务可加载七项工具。再次模拟后续版本更新，确认同名笔记和插件指令改动被拦截，解决冲突后升级成功，原有规则与未跟踪笔记内容保留。Node.js 22.13.0、24.24.0 和 25.2.1 各通过 55 项测试。

## 0.5.2

旧版额度卡使用启动它的 Node.js 运行更新器。安装器此前只看主版本号，拒绝了已有内置 SQLite 的 Node.js 22，并要求旁边装有 npm。现在安装器用内存数据库执行参数化查询，用同一 Node 直接跑全套测试。更新器执行更新时先检查环境，失败时给出实际版本与重试方法。兼容 Node.js 22.13 起的 22.x 及 23.4 以上版本，早期 22.x 的测试通过异步模块加载器注入隔离替身。

在 Windows 隔离账户目录、真实 Codex CLI 与本地发布源上，用 0.4.4 的原生更新窗口复现 Node.js 22.13.0 更新至 0.5.1 时的报错。源码已快进，登记仍为 0.4.4。同一窗口重新检查后成功安装 0.5.2。另用未附带 npm 的 Node.js 24.24.0 从 0.4.4 直接更新成功。两条路径均核对了重新检查结果、插件登记、保留的测试数据和缓存中 MCP 服务的版本及七项工具。

Node.js 22.13.0、23.4.0、24.24.0 与 25.2.1 各通过 53 项测试。22.12.0 版本过低和 25.2.1 禁用 SQLite 时分别验证了阻止安装和错误提示。未访问反馈者的设备。

## 0.5.1

Windows 桌面端 26.1209.2770.0 的聊天工具栏会把标题放在按钮名称里，不再单独提供标题文本与项目图标。额度卡读取该按钮，忽略分享与摘要等操作。缺少项目名时，必须用本地聊天 ID 核对标题才能显示开关。跨项目同名且缺少前台文档 ID 时保持不可切换。旧工具栏仍按项目与标题匹配。

验收脚本分别记录接待开关和 Hook 状态。Windows 本机 51 项自动化测试、五档缩放自检、18 种隔离窗口状态和隔离窗口的鼠标点击通过。新版真实工具栏标题与同一时间的路由记录回放匹配。真实桌面展开右侧栏后卡片隐藏，收起后 `chat-controls` 复测通过，卡片随前台窗口显示、聊天已确认、开关可操作。未在真实聊天点击开关。

用桌面端随附的 Codex CLI 0.177.1 加载已安装插件，验证七项工具、额度和界面资源。使用一次性数据运行显式 `/agy` 工时汇总，核对写入结果及同一 agy 会话的验收原文。另一条隔离聊天使用模拟工具栏和真实执行器，默认交办、全量执行、恢复交办的磁盘结果与回执均通过。三项 Hooks 待用户审阅，普通消息自动接待留待启用后核验。

## 0.5.0

新增 macOS 安装、终端更新和长任务原生提醒。安装器与运行时支持 agy 默认安装目录和 Homebrew 工具目录。Mac 用户在原聊天发送 `/agy` 接待与验收，通过聊天工具或本机网页查看额度。系统浮动卡仍使用 Windows UI Automation。

Windows 本机通过 50 项测试。Apple Silicon 和 Intel 的 macOS 15 CI 各通过 49 项，均跳过 Windows 专用文件句柄测试。两台 runner 在隔离账户用真实 Codex CLI 完成安装、复查、加载缓存中的 MCP 服务，以及检查并重跑当前版本更新。安装器均识别到三项 Hooks 待用户审阅。agy 发现使用替身，个人订阅回复和提醒按钮点击留待已登录的 Mac 桌面实测。[原生 CI 记录](https://github.com/gooderno1/codex-gemini-relay/actions/runs/48903604107)

## 0.4.4

额度卡使用前台聊天工具栏的标题和项目名，按桌面端保存的聊天归属、项目显示名和工作目录匹配记录。切换标题或窗口后重新识别并丢弃旧回执。只有唯一的标题和项目匹配时可以先只读显示接待设置，确认聊天标识后才允许从卡片切换。同名且缺少前台聊天标识时显示「同名聊天待区分」。

识别中的卡片隐藏两个开关的状态，只显示识别进度。接待开关显示聊天保存的选择，Hook 状态另行展示：未登记、未启用、待审阅或多项需处理；读取失败时显示「Hooks 未核验 · 重试」。真实 Windows 桌面工具栏复测确认自定义项目名可以匹配到聊天。隔离窗口验证了开关、帮助和更新入口。

## 0.4.3

额度卡沿用 Codex 侧栏的中性色层次。标题、分组名和比例使用正文色，次要信息使用灰色，表头留白，分组使用浅灰底。深色模式采用相同层次的炭灰色。开关开启时用蓝色，Hook 需要处理时保留琥珀色提示。

在 Windows 隔离窗口用示例额度渲染并核对浅色、深色和窄屏待启用提示。原生布局自检覆盖三种宽度及五档缩放，49 项自动化测试通过。

## 0.4.2

从额度卡点击「更新」打开新版 Windows 插件更新窗口。当前版本和最新正式版并排展示，主按钮写明将安装的版本。检查、安装、成功和失败各有独立标题，失败原因和 Hook 启用步骤按内容展开。

额度卡按确认的设计保留完整的「订阅额度」标题，帮助和更新按钮靠右，接待与全量执行各使用一行开关。详细视图分组显示 agy、Codex 的重置时间和剩余比例，窄屏使用摘要并收起刷新时间。未识别聊天或 Hook 需要处理时，在标题下单列可点击的设置提示。

Windows 原生布局自检覆盖 188、260、302 逻辑像素和 100% 至 200% 的五档缩放。使用示例额度复核了三个宽度的实际绘制，在隔离桌面窗口验证了开关点击、打开和关闭帮助、更新按钮及正文点击穿透。

在独立 Windows 用户配置、真实 Codex CLI 和本地模拟发布源中，打开原生更新窗口，验证了检查、发现新版、安装目录有修改时保留文件并显示原因、重试安装 0.4.2，以及重新检查显示已是最新正式版。插件缓存与安装登记一致，49 项自动化测试通过。

## 0.4.1

额度卡主视图右上角增加「更新」。点击先检查已安装版本和最新正式版，选择「安装」后才执行更新。窄屏和 Hook 待启用时，更新入口与设置入口可分别点击。更新窗口独立运行，每次操作从已登记的安装目录启动更新器。

在 Windows 隔离安装环境中验证了卡片的真实鼠标点击、五档缩放、安装目录有修改时的错误提示与重试。通过更新窗口将 0.4.1 升至模拟正式版 0.4.2 后，在同一窗口重新检查，显示已是最新正式版，并与 Codex 的安装登记一致。

版本采用连续补丁号。Windows 用户可双击原安装目录的 Update.cmd，也可在终端运行 `npm run update:agy`。更新器选择 origin 的最新正式标签，核对清单并快进源码，调用新版安装器并复查 Codex 登记和 Hook 状态。中英文指南包含 0.4.0 的首次升级步骤。

更新验收使用隔离的 Windows 用户配置、真实 Codex CLI 和本地 Git 远端。已验证 0.4.0 首次升级至 0.4.1、双击入口所调用的批处理升级至模拟的 0.4.2，以及重复执行。断网和本地修改均在快进前停止。源码快进后遇到自定义提示文件时，安装器保留原文件，处理冲突后可重试完成安装。当前自动化套件 49 项通过。

额度卡按宿主 DPI 调整按钮字体，两行开关使用整行宽度。待启用或未核验时，卡片顶部提供可直接点击的设置说明。安装器与当前聊天的 agy_status 提供项目级 Hook 状态和逐项检查结果，中英文安装指南增加启用与普通消息验证步骤。

Windows 本机验收覆盖 188、260、302 逻辑像素卡片宽度和 100% 至 200% 的五档缩放。46 项自动化测试、18 个桌面窗口状态及隔离窗口的提示点击通过。在全新配置实际安装后，安装器和已安装插件的 MCP 状态接口均报告三项 Hook 待审阅。已有信任配置的独立复查返回三项就绪。

## 仓库首页

默认首页改为简体中文。完整英文说明保存在 [README.en.md](README.en.md)，AI 安装步骤提供[中文版](docs/AI_INSTALL.zh-CN.md)和[英文版](docs/AI_INSTALL.md)。

## 0.4.0

Codex Gemini Relay now includes a local installer for AI assistants and human operators. The installer checks prerequisites, reports a machine-readable plan, registers the plugin and verifies the installation. Startup at sign-in is optional. [Release notes](docs/RELEASE-0.4.0.md)

The quota card help and pending reception messages now show the desktop menu paths for loading updated commands and reviewing the three agy hooks.

### Chat workflow

This snapshot introduces a per-chat choice of executor. By default, Antigravity clarifies and reviews each request while Codex executes it. The full-execution switch routes the next task to agy. A one-turn instruction can select agy without changing the default.

Existing reception settings continue to use Codex for execution. Long-running requests resume through the same pending call, and interrupted handoffs check recorded work before retrying. The Windows quota overlay includes reception and execution switches alongside provider reset information.

[Usage](README.md) · [Validation](docs/VERIFICATION.md)
