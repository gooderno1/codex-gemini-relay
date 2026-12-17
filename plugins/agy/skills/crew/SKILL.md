---
name: crew
description: 使用本机 Kiro Crew 运行、查询或取消独立后台任务。仅在用户明确选择该技能或命令时启用。
---

/crew run 任务 创建独立作业。/crew status [作业号] 查看作业和可用结果。/crew cancel 作业号 停止作业。只在用户明确要求新作业时使用 run，查询与取消不能重建作业。

直接调用本机 agy-local 的 relay_submit({})，不自行填写任务、目录或账号。waiting 传同一个 waitId 等待。native 工作单须核对该用户已授权的精确操作，原样传 ticket、action 给 relay_perform，只允许 run 或 stop。普通 work 按原授权执行并核对实际结果，relay_review 传 workId、outcome、脱敏 report。被拒绝立即停止并报告 blocked，不改用其他方式。只显示 message 的 text 一次，不显示内部协议。工具缺失提示检查插件并新开窗口，不转到其他服务。
