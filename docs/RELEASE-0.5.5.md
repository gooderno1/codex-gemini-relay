# Codex Gemini Relay v0.5.5

## Windows 额度卡修复

- 同名附属记录不再遮挡原聊天的开关。卡片会核对当前本地路由、目录和直接附属关系。
- 项目已确认时，独立的同名聊天也能显示该项目的 Hooks 检查结果。无法确认具体聊天时保留开关保护，可在当前输入框使用 `/agy` 或 `/agyoff`。
- 项目尚未确定时显示「等待识别项目」。检查失败才显示「Hooks 未核验」。已有的接待选择与 Hooks 信任保持原样。

在旧卡片点「更新 → 安装 0.5.5」，然后在 Codex 选择「文件 → 新建窗口」。打开原聊天查看卡片，无需改名或删除聊天。

## English

The Windows card now recognizes the original chat when a directly attached thread shares its title and directory and the local route uniquely points to the parent. Project hook checks stay visible even if the card must hide ambiguous chat switches. A missing project and a failed check have distinct messages.

Install 0.5.5 from the card and open **File → New Window**. Existing reception preferences and hook approvals are preserved.
