# Codex Gemini Relay v0.7.0

## Windows 常驻内存优化

- 托盘、额度卡、窗口识别和 MCP 连接改用轻量原生进程。绘制、设置、更新和工具请求按需启动。等待确认和等待取回回复时会保留工作进程。
- 保留原额度卡样式、两组额度、Hooks 状态、聊天开关、帮助和更新入口。仍可用标题菜单切换吸附与独立窗口，用齿轮设置置顶、位置和登录启动。托盘可以在卡片异常退出后恢复它。
- Windows x64 实测，12 至 14 条桌面连接下，约 355 秒的常驻私有工作集最高 14.60 MiB。固定 10 条连接时，含自动刷新平均 18.63 MiB。调用外部 CLI、执行任务和打开窗口会临时超出 30 MiB。详见[测试范围与数据](https://github.com/gooderno1/codex-gemini-relay/blob/v0.7.0/docs/MEMORY-0.7.0.md)。
- 在原卡片点 **更新** 或运行 `npm run update:agy`。通过仓库安装器或更新器安装，Windows 才会配置原生插件入口。发布包含可从源码重建、未签名的 x64 程序。macOS 沿用原有 Node 入口。
- 在 Codex 选择 **文件 → 新建窗口** 加载新版。若提示审阅，到 **设置 → Hooks** 核对 agy 的三项 Hooks。旧窗口仍使用旧进程时，先完成其中的任务，再关闭旧窗口。

## English

Windows x64 now keeps the tray, quota card, window reader and MCP connections in lightweight native processes. Rendering and tools start on demand. Existing quota views, controls, settings and update actions remain available. The macOS entry remains unchanged.

With 12 to 14 live connections, resident private working sets peaked at 14.60 MiB during a 355-second test. External CLI activity and task execution can exceed 30 MiB. The release includes an unsigned, reproducible x64 executable. Use the installer or updater to configure the native entry, open a new Codex window and review the three agy hooks if prompted.
