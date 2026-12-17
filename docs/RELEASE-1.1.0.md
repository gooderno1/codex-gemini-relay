# Codex Gemini Relay v1.1.0

## 在原聊天选择 Kiro 或 agy

- 输入 `/kiro once 任务`，由 Kiro 接单，Codex 在当前权限下执行并提交实际证据，Kiro 验收后回复。`/kiro review 材料` 只做独立评审。两者均保留原来的聊天选择。
- `/kiro` 开启当前项目当前聊天的持续接待，`/kirooff` 退出。可在额度卡切换接待方、执行模式和模型。`/kiro status` 列出账号当前可见的模型。
- `/kiro full 任务` 允许 Kiro 为本次任务提出受控文本读写。持续接待中也可明确点名 Kiro 亲自执行本轮操作。每个动作在宿主逐项核对，写入后读回。没有原生 Shell、联网或任意目录访问权限。
- `/kiro resume` 仅补验收。出现拒绝、断线、未确认的写入或用量不足时，不会自动重发原操作。
- Windows 支持 `/crew run 任务`、`/crew status` 和 `/crew cancel 作业号`。后台作业独立运行，默认只处理提供的文字。运行进程被系统终止时，需要核对已有记录。
- 额度面板分开展示本机任务点数与账户入口。额度未知时不推算余额。登录与模型调用使用本机个人订阅。

## 升级

主插件和独立 Hooks 一同升级至 1.1.0。在原安装目录运行 `node scripts/update.mjs`，然后在 Codex 选择「文件 → 新建窗口」。在「设置 → Hooks」逐项审阅待确认的三项。已开启的旧窗口可能保留原工具清单。已有 agy 聊天不会自动开启 Kiro。

只使用 Kiro 时无需安装 agy。Crew 后台作业另需 Windows 官方 Crew 桌面端。安装器保留同名自定义文件并提示冲突。兼容新版可选 PDF 解析库的资源限制配置。

[使用手册](KIRO.md) · [验证方法](VERIFICATION.md) · [验收记录](VERIFICATION-KIRO-1.1.0.md)

## English

Select Kiro or Antigravity per Codex chat. Single-turn delegation and independent reviews preserve the prior selection. Kiro file actions require exact, single-use approval and are limited to explicitly named workspace text files. Windows users can submit isolated text jobs to Crew and retrieve the result by job ID. Upgrade both plugins, open a new Codex window and review pending hooks. Local consumption is tracked separately from account limits.
