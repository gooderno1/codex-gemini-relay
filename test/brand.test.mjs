import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const read = name => readFileSync(new URL(name, import.meta.url));
const plugin = "../plugins/agy/";

function pngDimensions(bytes) {
  assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
  assert.equal(bytes[25], 6, "Expected an RGBA icon");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

test("the plugin lists the transparent product mark and ships both lockups and monochrome variants", () => {
  const brand = JSON.parse(read(plugin + ".codex-plugin/plugin.json")).interface;
  assert.equal(brand.composerIcon, brand.logo);
  assert.equal(brand.logo, "./assets/relay.png");
  const [side, height] = pngDimensions(read(plugin + brand.logo));
  assert.equal(side, height);
  assert.ok(side >= 1024);
  for (const variant of ["black", "white", "light", "dark"]) {
    const [w, h] = pngDimensions(read("../docs/brand/relay-" + variant + ".png"));
    assert.equal(w, ["light", "dark"].includes(variant) ? 3 * h : h);
  }
});

test("the distributed native host embeds every Windows icon size from the renderer's ICO", () => {
  const ico = read(plugin + "assets/relay.ico");
  const binary = read(plugin + "native/relay-x64.exe");
  const sizes = [16, 20, 24, 28, 32, 36, 40, 48, 56, 60, 64, 72, 80, 96, 128, 256];
  assert.equal(ico.readUInt32LE(0), 0x10000);
  assert.equal(ico.readUInt16LE(4), sizes.length);
  for (const [i, size] of sizes.entries()) {
    const pos = 6 + i * 16;
    assert.equal(ico[pos] || 256, size);
    assert.equal(ico[pos + 1] || 256, size);
    assert.equal(ico.readUInt16LE(pos + 6), 32);
    const length = ico.readUInt32LE(pos + 8), start = ico.readUInt32LE(pos + 12);
    const frame = ico.subarray(start, start + length);
    assert.equal(frame.length, length);
    assert.deepEqual(pngDimensions(frame), [size, size]);
    assert.ok(binary.includes(frame), "Rebuild the native host with the " + size + " px icon");
  }
});
