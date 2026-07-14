// Build an OTA payload bundle + manifest for stable or experimental release.
//
//   node scripts/build-ota.mjs stable        → dist/<name>-ota-<version>.json + ota-manifest.json
//   node scripts/build-ota.mjs experimental  → dist/<name>-ota-exp.json + ota-manifest-exp.json
//
// The bundle packs the whole src/ tree (backend + vanilla frontend) plus a
// tiny main.js shim as base64. Third-party deps are NOT bundled — the OTA
// payload resolves them from the image's node_modules via NODE_PATH.

import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const channel = process.argv[2] === "experimental" ? "experimental" : "stable";
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const NAME = "hmip-hcu-fusionsolar";
const REPO = "fabiorenner-hub/hmip-hcu-fusionsolar";
const BUNDLE_FORMAT = "hmip-fusionsolar-ota-1";
const MIN_CORE = "0.8.0"; // first image version that ships the OTA loader

function walk(dir, acc) {
	for (const e of readdirSync(dir)) {
		const p = join(dir, e);
		if (statSync(p).isDirectory()) walk(p, acc);
		else acc.push(p);
	}
	return acc;
}

const srcDir = join(root, "src");
const files = { "main.js": Buffer.from('"use strict";\nmodule.exports = require("./src/index.js");\n', "utf8").toString("base64") };
for (const abs of walk(srcDir, [])) {
	const rel = `src/${relative(srcDir, abs).split(sep).join("/")}`;
	files[rel] = readFileSync(abs).toString("base64");
}

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14); // YYYYMMDDHHMMSS
const version = channel === "experimental" ? `${pkg.version}+exp.${stamp}` : pkg.version;
const tag = channel === "experimental" ? "experimental" : `v${pkg.version}`;
const bundleName = channel === "experimental" ? `${NAME}-ota-exp.json` : `${NAME}-ota-${pkg.version}.json`;
const manifestName = channel === "experimental" ? "ota-manifest-exp.json" : "ota-manifest.json";

const bundleBytes = Buffer.from(JSON.stringify({ format: BUNDLE_FORMAT, version, files }), "utf8");
const sha256 = createHash("sha256").update(bundleBytes).digest("hex");
const assetUrl = `https://github.com/${REPO}/releases/download/${tag}/${bundleName}`;
const manifest = { version, minCoreVersion: MIN_CORE, sha256, assetUrl, bundleName, notes: `${channel} OTA ${version}` };

const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, bundleName), bundleBytes);
writeFileSync(join(dist, manifestName), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`[ota] ${channel}: ${bundleName} (${(bundleBytes.length / 1024).toFixed(0)} KB, ${Object.keys(files).length} files)`);
console.log(`[ota] sha256 ${sha256}`);
console.log(`[ota] manifest ${manifestName} → tag ${tag}, minCore ${MIN_CORE}`);
