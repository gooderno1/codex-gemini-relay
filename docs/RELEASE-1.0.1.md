# Codex Gemini Relay v1.0.1

## 修复 Mac 看板停在「临时」

- 选择「吸附在 Codex 内」后，重新唤出看板、从设置返回或重启看板都会沿用该偏好。左键点菜单栏双环图标可以收起或重新显示。
- 窗口位置跟随前台 Codex 聊天。已吸附时，切换应用或打开遮挡面板会让位。重新打开时若暂时无法定位，看板显示「待吸附」和原因，条件恢复后自动贴回。
- 窗口定位独立于聊天开关。改变接待或全量执行仍需核验目标、权限和本轮切换凭据。

## 如何更新

在看板里点「更新」并安装 v1.0.1，再点「重新启动看板」。也可在原安装目录运行 `node scripts/update.mjs`，然后运行 `node scripts/install-mac.mjs restart`。独立 Hooks 保持 1.0.0，已有审阅决定保持不变。

吸附需要为看板授予辅助功能权限。请保留一个前台 Codex 窗口，尺寸至少为 1060 × 471 点，收起右侧栏和图片预览。菜单栏查额度和更新无需此权限。

## 验证范围

Apple 芯片实机复现旧版唤出后显示「临时」。补丁连续唤出三次后，按实际窗口边界核对，右侧间距为 13 点，顶部间距为 80 点。打开设置再取消后也恢复到相同位置。移动、缩放、权限恢复、遮挡和副屏坐标另用 Swift 自动化回归覆盖。隔离升级、安装复查及独立 Hooks 校验通过。

## English

The Mac board now remembers docking when reopened. It follows window changes and retries automatically when the chat becomes available again. Restart the board after installing the patch. The separate Hooks package remains at 1.0.0.
