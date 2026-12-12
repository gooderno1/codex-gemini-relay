# Codex Gemini Relay v0.5.4

## Windows 额度卡

- 标题下常驻 Hooks 状态。三项就绪时显示 3/3，有问题时点「查看步骤」查看具体项目，窄卡点「步骤」。点问号收起说明后重新核验。
- 未识别聊天时保留额度，显示「Hooks 未核验」和原因，隐藏两个开关。已保存接待选择但 Hooks 未就绪时提示待生效。
- 提亮浅色和深色界面，用蓝色与青色区分 agy 和 Codex。保留重置时间、手动重置次数和窄卡摘要。

## 检查和升级

更新窗口及 `node scripts/update.mjs --check` 同时检查正式版和安装目录的 Hooks。网络无法访问发布源时仍可查看本地结果。目标项目的状态请看该聊天中的额度卡。

从旧版额度卡点「更新」，选择「安装 0.5.4」。安装结束后关闭旧更新窗口，从新版卡片重新打开「更新」即可看到逐项检查。选择「文件 → 新建窗口」加载插件。如果提示待审阅，请在「设置 → Hooks」逐项核对并启用，再回到目标聊天复查。

## English

The Windows quota card keeps a dedicated hook status row, shows pending reception choices and hides the switches when it cannot identify the chat. The lighter palette separates agy and Codex quotas. Version checks report the installation directory's hooks even when the release source is offline. The quota card checks the chat's own project.

Install 0.5.4 from the existing update dialog. Close it and reopen **更新** from the new card to see the individual checks. Open **File → New Window** to load the plugin and review any pending entries in **Settings → Hooks**.
