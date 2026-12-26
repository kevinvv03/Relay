import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installers, mobileBuildNumbers, projectVersion, verifyApk, verifyFiles, verifyPublished } from "../scripts/release-assets.mjs";

function scratch(t) {
  const path = mkdtempSync(join(tmpdir(), "relay-assets-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test("a stable version must agree across all application manifests", t => {
  const root = scratch(t);
  for (const name of ["", "apps/desktop/", "services/cloud-relay/", "apps/mobile/"]) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "package.json"), '{"version":"1.2.3"}');
  }
  const expo = join(root, "apps/mobile/app.json");
  writeFileSync(expo, '{"expo":{"version":"1.2.2"}}');
  assert.throws(() => projectVersion(root), /apps\/mobile\/app.json/);
  for (const [buildNumber, versionCode] of [["5.2.3", 1], ["1", 50203], ["5.2.3", "50203"]]) {
    writeFileSync(expo, JSON.stringify({ expo: { version: "1.2.3", ios: { buildNumber }, android: { versionCode } } }));
    assert.throws(() => projectVersion(root), /apps\/mobile\/app.json/);
  }
  writeFileSync(expo, '{"expo":{"version":"1.2.3","ios":{"buildNumber":"5.2.3"},"android":{"versionCode":50203}}}');
  mkdirSync(join(root, "apps/desktop/src/relayd"), { recursive: true });
  const client = join(root, "apps/desktop/src/relayd/version.ts");
  writeFileSync(client, 'export const RELAY_VERSION = "0.1.0";\n');
  assert.throws(() => projectVersion(root), /version\.ts/);
  writeFileSync(client, 'export const RELAY_VERSION = "1.2.3";\n');
  writeFileSync(join(root, "pyproject.toml"), '[project]\nversion = "0.1.0"\n');
  assert.throws(() => projectVersion(root), /pyproject\.toml/);
  writeFileSync(join(root, "pyproject.toml"), '[project]\nversion = "1.2.3"\n');
  writeFileSync(join(root, "uv.lock"), 'name = "relayd"\nversion = "0.1.0"\n');
  assert.throws(() => projectVersion(root), /uv\.lock/);
  writeFileSync(join(root, "uv.lock"), 'name = "relayd"\nversion = "1.2.3"\n');
  assert.equal(projectVersion(root), "1.2.3");
  writeFileSync(join(root, "package.json"), '{"version":"01.2.3"}');
  assert.throws(() => projectVersion(root), /stable/);
});

test("mobile build numbers increase across patch, minor and major releases", () => {
  assert.deepEqual(mobileBuildNumbers("0.4.0"), { buildNumber: "4.4.0", versionCode: 40400 });
  const versions = ["0.3.99", "0.4.0", "0.4.1", "0.99.99", "1.0.0"];
  const codes = versions.map(v => mobileBuildNumbers(v).versionCode);
  assert.deepEqual(codes, [40399, 40400, 40401, 49999, 50000]);
  for (const version of ["0.0.100", "0.100.0", "9996.0.0"]) {
    assert.throws(() => mobileBuildNumbers(version), /native build number/);
  }
});

test("a desktop-only release must flag the missing Android download and checksum", () => {
  const release = { tagName: "v0.3.0", assets: [] };
  const add = file => {
    for (const name of [file, file + ".sha256"]) {
      release.assets.push({ name, state: "uploaded", size: 1 });
    }
  };
  add("Relay-0.3.0-arm64.zip");
  add("Relay-0.3.0-arm64.dmg");
  const check = () => verifyPublished(release, "0.3.0");
  assert.throws(check, /Relay-Mobile-v0\.3\.0\.apk, Relay-Mobile-v0\.3\.0\.apk\.sha256/);
  add("Relay-Mobile-v0.3.0.apk");
  check();
  assert.throws(() => verifyPublished(release, "0.4.0"), /tag/);
  release.assets[0].state = "starter";
  assert.throws(check, /arm64.zip/);
  release.assets[0].state = "uploaded";
  release.assets.at(-1).size = 0;
  assert.throws(check, /apk.sha256/);
});

function apkFixture(root, name, bundle) {
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "assets/app.config"), "{}");
  if (bundle !== undefined) writeFileSync(join(root, "assets/index.android.bundle"), bundle);
  execFileSync("zip", ["-q", "-r", name, "assets"], { cwd: root });
  return join(root, name);
}

test("an intact Android archive must include the standalone application bundle", t => {
  const root = scratch(t);
  const debug = apkFixture(root, "debug.apk");
  assert.throws(() => verifyApk(debug), /index.android.bundle/);
  const empty = apkFixture(root, "empty.apk", "");
  assert.throws(() => verifyApk(empty), /Empty/);
  verifyApk(apkFixture(root, "preview.apk", "sample"));
});

test("require nonempty binaries and matching SHA-256 values and filenames", async t => {
  const root = scratch(t);
  const check = () => verifyFiles(root, "1.2.3");
  for (const name of installers("1.2.3")) {
    if (name.endsWith(".apk")) apkFixture(root, name, "sample");
    else writeFileSync(join(root, name), "installer");
    const digest = createHash("sha256").update(readFileSync(join(root, name))).digest("hex");
    writeFileSync(join(root, name + ".sha256"), digest + "  " + name + "\n");
  }
  await check();
  const apk = join(root, "Relay-Mobile-v1.2.3.apk");
  const original = readFileSync(apk);
  const digest = createHash("sha256").update(original).digest("hex");
  writeFileSync(apk, "modified");
  await assert.rejects(check, /checksum/);
  writeFileSync(apk, original);
  writeFileSync(apk + ".sha256", digest + "  app-debug.apk\n");
  await assert.rejects(check, /filename/);
  writeFileSync(apk, "");
  await assert.rejects(check, /Empty/);
});
