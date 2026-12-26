import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installers, projectVersion, verifyFiles, verifyPublished } from "../scripts/release-assets.mjs";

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
  writeFileSync(expo, '{"expo":{"version":"1.2.3"}}');
  assert.equal(projectVersion(root), "1.2.3");
  writeFileSync(join(root, "package.json"), '{"version":"01.2.3"}');
  assert.throws(() => projectVersion(root), /stable/);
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

test("require nonempty binaries and matching SHA-256 values and filenames", async t => {
  const root = scratch(t);
  const check = () => verifyFiles(root, "1.2.3");
  const digest = createHash("sha256").update("installer").digest("hex");
  for (const name of installers("1.2.3")) {
    writeFileSync(join(root, name), "installer");
    writeFileSync(join(root, name + ".sha256"), digest + "  " + name + "\n");
  }
  await check();
  const apk = join(root, "Relay-Mobile-v1.2.3.apk");
  writeFileSync(apk, "modified");
  await assert.rejects(check, /checksum/);
  writeFileSync(apk, "installer");
  writeFileSync(apk + ".sha256", digest + "  app-debug.apk\n");
  await assert.rejects(check, /filename/);
  writeFileSync(apk, "");
  await assert.rejects(check, /Empty/);
});
