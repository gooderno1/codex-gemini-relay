# Codex Gemini Relay v1.0.2

## Mac 看板跟随窗口

- 拖动或缩放已吸附的 Codex 窗口时，若系统延迟发送通知，看板会主动跟随已核验的窗口。松开鼠标后重新检查聊天和遮挡状态。拖动期间的坐标只用于定位。
- 窗口通知暂时注册失败时自动重试。切换窗口、收起看板或转到后台时，停止跟随旧窗口。
- 等待吸附时，看板会提示窗口大小、聊天区宽度、右侧栏或权限等具体原因。已让位时可右键菜单栏双环图标查看提示。
- 吸附后不能再把看板单独拖走。调整独立窗口位置后立即切换显示方式，也会记住调整后的位置。

## 更新

在看板里点「更新」安装 v1.0.2，然后点「重新启动看板」。也可在安装目录运行 `node scripts/update.mjs`，再运行 `node scripts/install-mac.mjs restart`。保留已有显示偏好和独立 Hooks 1.0.0 的审阅状态。

若当前为「独立」，点标题栏的显示方式，选择「吸附在 Codex 内」。看板需要辅助功能权限。请保留一个前台 Codex 聊天窗口，尺寸至少为 1060 × 471 点，收起右侧栏和预览。

## 复测

在已登录图形桌面的 Mac 上，可从安装目录运行以下命令。

- `node scripts/verify-mac-dock.mjs` 使用独立的临时目录和模拟宿主窗口，驱动真实 AppKit 看板。覆盖 61 组移动和缩放、通知延迟、松手复核、设置返回、重复唤出和独立窗口位置恢复。无需读取个人聊天或额度。
- `node scripts/verify-mac-dock.mjs --live` 在编译期间切回 Codex，让已吸附的看板保持可见。此检查只核对当前可见窗口的边距。预期右侧 13 点、顶部 80 点。它不会操作 Codex，也不记录聊天标题或内容。

## English

The docked Mac board tracks movement even when window notifications arrive late. It retries failed subscriptions, explains blocked placement, and remembers the standalone position across quick mode switches. Restart the board after updating. The separate Hooks package stays at 1.0.0.
