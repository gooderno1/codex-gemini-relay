// Keep this probe independent of the plugin's static node:sqlite imports.
// An older updater can run the newly downloaded installer with its own Node.
async function probeSQLite() {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    if (db.prepare("SELECT ? AS value").get(1).value !== 1) throw Error("SQLite query failed");
  } finally { db.close(); }
}

export async function runtimeIssue(node = process.versions.node, sqlite = probeSQLite) {
  const [major, minor] = node.split(".").map(Number);
  const supported = major >= 24 || (major === 22 && minor >= 13) || (major === 23 && minor >= 4);
  if (supported) {
    try { await sqlite(); return null; }
    catch { /* Report the runtime used by the card, which may differ from PATH. */ }
  }
  const reason = supported ? "无法使用内置 node:sqlite，请检查是否禁用了 SQLite" : "版本过低";
  const retry = process.platform === "win32" ? "双击原安装目录的 Update.cmd" : "在原安装目录运行 node scripts/update.mjs";
  return `当前进程使用 Node.js ${node}，${reason}。请使用带内置 SQLite 的 Node.js（22.x 从 22.13 起，或 23.4 及以上）。建议安装 Node.js 24 LTS。已有安装可${retry}重试。`;
}
