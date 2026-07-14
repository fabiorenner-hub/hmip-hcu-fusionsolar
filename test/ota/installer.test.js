"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert");
const { installBundle, parseBundleFile, isSafeBundlePath, BUNDLE_FORMAT } = require("../../src/ota/installer");
const { sha256Hex } = require("../../src/ota/verify");

function b64(s) { return Buffer.from(s, "utf8").toString("base64"); }
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), "hmip-ota-")); }

function makeBundle(version) {
	const files = {
		"main.js": b64('"use strict";\nmodule.exports = require("./src/index.js");\n'),
		"src/index.js": b64('"use strict";\nexports.main = async () => {};\n'),
		"src/dashboard/public/app.js": b64("// front-end\n"),
	};
	return JSON.stringify({ format: BUNDLE_FORMAT, version, files });
}

test("isSafeBundlePath blocks traversal / absolute / drive paths", () => {
	assert.ok(isSafeBundlePath("main.js"));
	assert.ok(isSafeBundlePath("src/index.js"));
	assert.ok(isSafeBundlePath("public/app.js"));
	assert.ok(!isSafeBundlePath("../evil.js"));
	assert.ok(!isSafeBundlePath("/etc/passwd"));
	assert.ok(!isSafeBundlePath("C:/win.js"));
	assert.ok(!isSafeBundlePath("src/../../x.js"));
	assert.ok(!isSafeBundlePath("node_modules/x.js"));
});

test("parseBundleFile rejects wrong format, missing entry, unsafe keys", () => {
	assert.strictEqual(parseBundleFile("{bad"), null);
	assert.strictEqual(parseBundleFile(JSON.stringify({ format: "x", version: "1.0.0", files: {} })), null);
	assert.strictEqual(parseBundleFile(JSON.stringify({ format: BUNDLE_FORMAT, version: "1.0.0", files: { "src/x.js": "AA" } })), null); // no main.js
	assert.strictEqual(parseBundleFile(JSON.stringify({ format: BUNDLE_FORMAT, version: "1.0.0", files: { "main.js": "AA", "../x": "AA" } })), null);
});

test("installBundle: sha mismatch → verify aborts, active untouched", () => {
	const dir = tmpDir();
	const bytes = Buffer.from(makeBundle("1.0.0"), "utf8");
	const res = installBundle({ manifest: { version: "1.0.0", sha256: "b".repeat(64) }, bundleBytes: bytes, dataDir: dir });
	assert.strictEqual(res.ok, false);
	assert.strictEqual(res.reason, "sha-mismatch");
	assert.ok(!fs.existsSync(path.join(dir, "ota", "active")));
});

test("installBundle: happy path stages then promotes to active with mainSha256", () => {
	const dir = tmpDir();
	const json = makeBundle("1.2.0");
	const bytes = Buffer.from(json, "utf8");
	const manifest = { version: "1.2.0", minCoreVersion: "1.0.0", sha256: sha256Hex(bytes), assetUrl: "https://x/y.json", bundleName: "y.json" };
	const res = installBundle({ manifest, bundleBytes: bytes, dataDir: dir });
	assert.strictEqual(res.ok, true);
	assert.strictEqual(res.version, "1.2.0");

	const active = path.join(dir, "ota", "active");
	assert.ok(fs.existsSync(path.join(active, "main.js")));
	assert.ok(fs.existsSync(path.join(active, "src", "index.js")));
	const m = JSON.parse(fs.readFileSync(path.join(active, "manifest.json"), "utf8"));
	assert.strictEqual(m.mainSha256, sha256Hex(fs.readFileSync(path.join(active, "main.js"))));
	assert.ok(!fs.existsSync(path.join(dir, "ota", "staging")));
});

test("installBundle: re-install replaces the previous active payload", () => {
	const dir = tmpDir();
	for (const v of ["1.0.0", "1.1.0"]) {
		const bytes = Buffer.from(makeBundle(v), "utf8");
		const r = installBundle({ manifest: { version: v, sha256: sha256Hex(bytes) }, bundleBytes: bytes, dataDir: dir });
		assert.strictEqual(r.ok, true);
	}
	const m = JSON.parse(fs.readFileSync(path.join(dir, "ota", "active", "manifest.json"), "utf8"));
	assert.strictEqual(m.version, "1.1.0");
});
