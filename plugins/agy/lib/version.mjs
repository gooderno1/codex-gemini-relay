import manifest from "../.codex-plugin/plugin.json" with {type:"json"};

export const version = manifest.version;

// Historical installations may still be running a numbered development build.
export function compareVersions(left, right) {
  const parts = version => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-dev\.(\d+))?$/.exec(version);
    if (!match) throw Error("无法识别版本号：" + version);
    return match.slice(1).map(value => value === undefined ? Infinity : Number(value));
  };
  const a = parts(left), b = parts(right);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}
