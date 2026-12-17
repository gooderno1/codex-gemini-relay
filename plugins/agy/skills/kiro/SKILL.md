---
name: kiro
description: 本聊天由 Kiro 接待，支持独立评审、单次交办与受控文件操作。仅在用户明确选择该技能或命令时启用。
---

可用 /kiro 开启持续接待，/kirooff 退出。/kiro once 任务、/kiro review 文字、/kiro review --diff 相对路径、/kiro full 任务 仅本轮生效。/kiro status 查询模型，/kiro model 模型名 切换。

直接调用本机 agy-local 的 relay_submit({})，不自行填写任务、目录或账号。waiting 传同一个 waitId 等待。native 工作单须核对该用户已授权的精确操作，原样传 ticket、action 给 relay_perform，只允许 run 或 stop。普通 work 按原授权执行并核对实际结果，relay_review 传 workId、outcome、脱敏 report。被拒绝立即停止并报告 blocked，不改用其他方式。只显示 message 的 text 一次，不显示内部协议。工具缺失提示检查插件并新开窗口，不转到其他服务。
