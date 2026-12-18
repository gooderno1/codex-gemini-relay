# Codex Gemini Relay v1.1.3

## Mac 看板跟随当前 Codex 窗口

可以同时打开多个 Codex 窗口。切换到另一个窗口，看板会自动核对该窗口正在显示的聊天。每个聊天单独保留 Codex、agy、Kiro 和全量执行设置。

- **吸附在 Codex 内**。看板跟随前台窗口，贴在「来源」「更改」或「输出内容」卡片下方。没有合适位置、空间不足或打开遮挡面板时会让位，条件恢复后自动重试。
- **独立窗口**。看板保持原位置，接待开关跟着前台聊天切换。不需要等待右侧卡片出现。
- **切换保护**。换窗后旧点击和旧窗口的移动通知失效。无法区分同名聊天、确认多窗口草稿或核对本地记录时，看板会暂停开关。可在目标聊天中发送 `/agy`、`/kiro` 或相应的退出命令。

## 更新

在看板点 **更新 → 安装 v1.1.3 → 重新启动看板**。也可在原安装目录运行 `node scripts/update.mjs`，然后运行 `node scripts/install-mac.mjs restart`。识别聊天和吸附需要在系统设置中为 Codex Gemini Relay 开启辅助功能。主插件升级至 1.1.3，独立 Hooks 保持 1.1.0。

## 验证范围

自动化使用合成的 Codex 窗口和聊天数据，操作原生 AppKit 看板，核对位置、遮挡恢复、开关写入和旧点击。真实桌面上能否读到聊天地址取决于宿主提供的辅助功能信息。未取得地址时，看板会核对标题、项目和各窗口的本地记录。详见[验证步骤](VERIFICATION.md#macos)。

## English

The Mac board now follows the focused Codex window. In standalone mode the board stays in place and updates the selected chat. Switching focus invalidates earlier clicks. Ambiguous chats and drafts keep their in-chat commands. Restart the board after updating. The hook companion stays at 1.1.0.
