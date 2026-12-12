# Codex Gemini Relay 0.5.3

更新器现在会保留安装目录根部和 `docs/` 下与新版无冲突的 `.md` 和 `.txt` 文件，包括未暂存的 `AGENTS.md` 修改和未跟踪的笔记。遇到同名冲突、暂存内容、删除或插件代码变更，更新器会暂停并列出需要检查的文件。

## 旧更新器已被本地修改拦住

旧版会在下载修复前停止。请在原安装目录运行 `git status --short`。如果只有未暂存的根目录 `AGENTS.md` 修改，可在 PowerShell 运行以下命令取得新版更新器。若有其他改动，先核对并保留这些文件。请勿清空工作区。

```powershell
git fetch origin tag v0.5.3
if ($LASTEXITCODE -eq 0) {
    git merge --ff-only --no-autostash --no-overwrite-ignore v0.5.3
    if ($LASTEXITCODE -eq 0) { node scripts/update.mjs }
}
```

若 Git 报冲突，请保留现场并查看提示。更新成功后，在 Codex 选择「文件 → 新建窗口」，按需审阅设置中的 agy Hooks。

## English

The updater preserves unstaged edits and new Markdown or TXT notes in the checkout root and under `docs/` when the release leaves their paths untouched. Other local changes pause installation and the dialog names affected files.

Older updaters may stop before downloading this fix. Run `git status --short` in the original checkout. If the only change is an unstaged edit to the root `AGENTS.md`, run the PowerShell block above once. Stop on conflicts and keep local files intact. After installation open a new Codex window and review pending agy hooks.
