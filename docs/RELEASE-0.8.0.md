# Codex Gemini Relay v0.8.0

## 主插件和接待 Hooks 分开更新

以前，更新额度卡、图标或主插件版本号都会改变 Codex 用于审阅的插件内容哈希。从这一版起，三项 Hooks 和所需代码由独立的「agy 接待 Hooks」组件提供。只升级主插件时，原有 Hooks 组件会留在原位。

**从 0.7.2 或更早版本迁移时，需要审阅一次新组件。** 在额度卡点 **更新**，或在原安装目录运行 `node scripts/update.mjs`。随后在 Codex 打开 **文件 → 新建窗口 → 设置 → Hooks**，核对「agy 接待 Hooks」的三项。

- 登记本条消息
- 核对接单与工具顺序
- 核对最终回执

如果三项已就绪，无需重复审阅。更新接待组件、换用新配置或撤销原信任后，Codex 可能再次要求确认。安装器不会代为信任或重新启用已停用的组件。可以在目标项目运行 `node scripts/install.mjs --check-hooks --json` 查看实际状态。

## English

The main plugin and the self-contained hook companion now update separately. Main-only releases leave the three hook keys and content hashes intact. The first migration from 0.7.2 or earlier requires one review of **agy 接待 Hooks** in **File → New Window → Settings → Hooks**. A new companion build or a new profile can require another review. The installer respects disabled components and leaves trust decisions to the user.

The Windows x64 executable is unchanged from v0.7.2 and remains unsigned. Its SHA-256 is `922D656B25027C226B2E4C6661C976CACA85A26E782F791FC7404DE1D77C9F8A`.
