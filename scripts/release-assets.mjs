import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const json = path => JSON.parse(readFileSync(path, "utf8"));

// Match packaging/macos/bundle_version.py and reserve two digits per minor and patch.
export function mobileBuildNumbers(version) {
  const [major, minor, patch] = version.split(".").map(Number);
  if (major > 9995 || minor > 99 || patch > 99) {
    throw new Error("Version does not fit the native build number");
  }
  return {
    buildNumber: [major + 4, minor, patch].join("."),
    versionCode: (major + 4) * 10000 + minor * 100 + patch,
  };
}

export function projectVersion(root) {
  const version = json(join(root, "package.json")).version;
  if (typeof version !== "string" || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    throw new Error("Expected a stable release version");
  }
  for (const path of [
    "apps/desktop/package.json",
    "apps/mobile/package.json",
    "services/cloud-relay/package.json",
  ]) {
    const metadata = json(join(root, path));
    if (metadata.version !== version) {
      throw new Error("Version mismatch in " + path + ", expected " + version);
    }
  }
  const { expo } = json(join(root, "apps/mobile/app.json"));
  const { buildNumber, versionCode } = mobileBuildNumbers(version);
  if (expo?.version !== version || expo.ios?.buildNumber !== buildNumber ||
      expo.android?.versionCode !== versionCode) {
    throw new Error(`Version mismatch in apps/mobile/app.json, expected ${version}, iOS ${buildNumber}, Android ${versionCode}`);
  }
  const required = [
    ["apps/desktop/src/relayd/version.ts", /^export const RELAY_VERSION = "([^"]+)";$/m],
    ["pyproject.toml", /^version = "([^"]+)"$/m],
    ["uv.lock", /^name = "relayd"\r?\nversion = "([^"]+)"$/m],
  ];
  for (const [path, pattern] of required) {
    if (readFileSync(join(root, path), "utf8").match(pattern)?.[1] !== version) {
      throw new Error("Version mismatch in " + path + ", expected " + version);
    }
  }
  return version;
}

export function installers(version) {
  const mac = "Relay-" + version + "-arm64";
  return [mac + ".zip", mac + ".dmg", "Relay-Mobile-v" + version + ".apk"];
}

// The default React Native debug variant expects Metro and omits this entry.
export function verifyApk(path) {
  const options = { stdio: "pipe", maxBuffer: 64 * 1024 * 1024 };
  const apk = resolve(path);
  execFileSync("unzip", ["-tq", apk], options);
  const entry = "assets/index.android.bundle";
  const bundle = execFileSync("unzip", ["-p", apk, entry], options);
  if (!bundle.length) throw new Error("Empty " + entry);
}

export async function verifyFiles(directory, version) {
  for (const name of installers(version)) {
    const path = join(directory, name);
    const file = statSync(path);
    if (!file.isFile() || !file.size) throw new Error("Empty or invalid installer " + name);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const expected = hash.digest("hex") + "  " + name;
    if (readFileSync(path + ".sha256", "utf8").trimEnd() !== expected) {
      throw new Error("Invalid checksum or filename for " + name);
    }
    if (name.endsWith(".apk")) verifyApk(path);
  }
}

export function verifyPublished({ tagName, assets }, version) {
  if (tagName !== "v" + version) throw new Error("Unexpected release tag " + tagName);
  const expected = installers(version).flatMap(name => [name, name + ".sha256"]);
  const missing = expected.filter(name => !assets.some(
    asset => asset.name === name && asset.state === "uploaded" && asset.size > 0
  ));
  if (missing.length) {
    throw new Error("Missing or incomplete release assets: " + missing.join(", ") +
      ". For a temporary Android build see Build Mobile Android APK in Actions (debug, 30 days).");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = projectVersion(fileURLToPath(new URL("../", import.meta.url)));
  const [, , mode, input] = process.argv;
  if (mode === "verify") await verifyFiles(input, version);
  else if (mode === "apk") verifyApk(input);
  else if (mode === "published") verifyPublished(json(input), version);
  else if (mode !== "version") throw new Error("Expected version, apk <file>, verify <dir> or published <json>");
  console.log(version);
}
