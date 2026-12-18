# Codex Gemini Relay v1.1.2

## Mac 看板识别当前聊天

如果聊天内发送 `/agy` 已经生效，看板却显示「暂未识别当前聊天」，请点看板的 **更新 → 安装 v1.1.2 → 重新启动看板**。也可在原安装目录运行 `node scripts/update.mjs`，再运行 `node scripts/install-mac.mjs restart`。独立 Hooks 保持 1.1.0。

1. 只保留一个 Codex 窗口，点回目标聊天。此前已开启接待的聊天会选中 **agy**，无需重复发送命令。
2. 在另一条未开启接待的聊天里，点 **agy** 即可开启，点 **Codex** 可关闭。切换聊天后单独读取该聊天的设置。右侧没有「来源」「更改」「输出内容」卡片时，可用独立窗口操作。
3. 如果提示未收到窗口切换记录，切换到另一条聊天再切回。若长期提示多个窗口记录无法区分，请完全退出并重新打开 Codex。若提示辅助功能权限，请在 **系统设置 → 隐私与安全性 → 辅助功能** 中核对 Codex Gemini Relay。

## 改动

- 已授权的看板在只读到窗口外壳时，会请求 Codex 提供界面控件并自动重试。支持独立工具栏、嵌套标题和弹出菜单按钮，区分项目名与聊天标题。
- 关闭其他窗口后，收到明确的关闭记录和剩余窗口的新记录即可恢复识别。看板仍会核对当前窗口、本地聊天和切换记录。发生冲突或确认期间换到别的聊天时，旧开关不能写入。
- 看板区分窗口、工具栏、标题和本地记录的读取问题。无法确认目标时，仍可在原聊天发送 `/agy` 或 `/agyoff`。

## English

The Mac quota board retries when the foreground Codex window exposes only its outer shell. It recognizes more chat title controls and retires closed windows after a fresh navigation record. Update and restart the board, then focus the target chat in a single Codex window. The hook companion remains at 1.1.0.
