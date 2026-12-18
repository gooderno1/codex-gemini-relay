# Codex Gemini Relay v1.1.1

## 修复升级时的 `verify-tests` 报错

如果安装 1.1.0 时看到「更新未完成」和 `verify-tests`，请在插件更新窗口点 **重新检查**，再点 **安装 1.1.1**。当前版本显示 0.9.0 或 1.1.0 都可以直接升级。也可以在原安装目录运行 `node scripts/update.mjs`。

安装后选择 **文件 → 新建窗口**。主插件为 1.1.1，独立 Hooks 保持 1.1.0。在 **设置 → Hooks** 仅审阅待确认的项目。已经就绪的三项无需再次确认。

旧版在登记插件后运行整套开发测试。Windows 脚本策略或 Git 安装位置可能导致其中的文件操作测试失败，窗口仍显示更新前的版本。新版直接核验登记版本、缓存入口、原生服务和桌面命令。新版更新器收到安装失败报告时，会重新查询版本并显示可读取的 Hooks 状态。

无需卸载、调整 PowerShell 策略或关闭安全检查。受控文件操作和 Kiro 差异审查仍遵守本机权限与 Git 安全要求。

## English

If the 1.1.0 upgrade stopped at `verify-tests`, check again and install 1.1.1 from the original checkout. The installer now checks the installed components independently of the developer test suite. Open a new Codex window and review only pending hooks. The hook companion remains at 1.1.0.
