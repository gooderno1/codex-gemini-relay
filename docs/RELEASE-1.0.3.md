# Codex Gemini Relay v1.0.3

## 修复 Mac 看板遮住右侧原生卡片的问题

v1.0.2 把吸附位置固定在窗口顶部下方 80 点。即使卡片和窗口同步移动，也会遮住右侧内容。此次改用聊天右侧「来源」「更改」或「输出内容」所在整张卡片的边界定位。

- 看板排在原生卡片下方，两张卡片之间留 12 点。常规布局宽度跟随原生卡片，卡片展开或收起时重新测量。
- 空间较窄时切换为右对齐的 188 点摘要卡，可以展开明细。已吸附时，若下方空间不足、无法确认卡片或打开遮挡内容，看板会让位。条件恢复后自动贴回。
- 看板保留更新、Hooks、聊天开关、刷新和重置时间。在窄卡中，帮助和设置移入显示方式菜单。独立窗口的位置和显示偏好保持不变。

## 更新

在看板中点「更新」安装 v1.0.3，完成后点「重新启动看板」。命令行可在安装目录运行 `node scripts/update.mjs`，然后运行 `node scripts/install-mac.mjs restart`。本次只更新主插件，独立 Hooks 保持 1.0.0。

吸附需要为看板开启辅助功能权限，并保留一个前台 Codex 聊天窗口。没有右侧原生卡片时，可以从菜单栏双环图标查看额度或选择独立窗口。

## 如何验收

在 Apple 芯片的 Mac 上，读取原生卡片的辅助功能边界，并用系统窗口列表独立测量看板。旧版向左越界 85 点，与原生卡片重叠 290 点。修复后两张卡片同宽 300 点，左右边缘偏差均为 0，垂直间距 12 点。

- `node scripts/verify-mac-dock.mjs --live` 核对真实卡片和已运行的看板。需让 Codex 聊天处于前台，且运行检查的终端或宿主具备辅助功能权限。输出只包含尺寸、间距与偏差。
- `node scripts/verify-mac-dock.mjs` 用模拟宿主和真实 AppKit 看板复测移动、缩放、原生卡片变高、空间不足、恢复、重复唤出和独立位置恢复。

## English

The Mac board now sits 12 points below the native Sources, Changes or Outputs card. It matches the card width where space permits, switches to a compact summary in tighter spaces, and yields when no safe position is available. Restart the board after updating.
