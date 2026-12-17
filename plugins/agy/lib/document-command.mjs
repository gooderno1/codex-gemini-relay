import { fileURLToPath } from "node:url";
import { macExecutable } from "./process.mjs";
import { hasDeveloperTools } from "./mac-tools.mjs";

// Advertise an installed interpreter, never run one during discovery. The
// approved reader checks pypdf in that same isolated interpreter on demand.
export function documentCommand() {
  const reader = fileURLToPath(new URL("./document-text.py",import.meta.url));
  if (process.platform === "win32") return 'python -I "' + reader + '"';
  const quote = s => "'" + s.replaceAll("'","'\\''") + "'";
  try {
    const bin = process.platform === "darwin" ? macExecutable("python3") : "python3";
    if (bin === "/usr/bin/python3" && !hasDeveloperTools()) return null;
    return quote(bin) + " -I " + quote(reader);
  } catch { return null; }
}
