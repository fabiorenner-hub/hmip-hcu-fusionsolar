"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert");
const { OtaManager } = require("../../src/ota/manager");
const { LATEST_RELEASE_API, RELEASES_API } = require("../../src/ota/github");
const { sha256Hex } = require("../../src/ota/verify");
const { BUNDLE_FORMAT } = require("../../src/ota/installer");

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), "hmip-mgr-")); }
function b64(s) { return Buffer.from(s, "utf8").toString("base64"); }

function bundleBytes(version) {
	const files = { "main.js": b64('module.exports=require("./src/index.js");'), "src/index.js": b64("exports.main=async()=>{};") };
	return Buffer.from(JSON.stringify({ format: BUNDLE_FORMAT, version, files }), "utf8");
}
function resp(body) {
	return {
		ok: true,
		status: 200,
		json: async () => (typeof body === "string" ? JSON.parse(body) : body),
		text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
		arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(String(body))),
	};
}
function notFound() { return { ok: false, status: 404, json: async () => null, text: async () => "", arrayBuffer: async () => Buffer.alloc(0) }; }

function release(tag, prerelease) {
	return {
		tag_name: tag,
		html_url: `https://github.com/x/y/releases/tag/${tag}`,
		prerelease,
		assets: [
			{ name: "ota-manifest.json", browser_download_url: "https://ex/manifest.json" },
			{ name: `bundle-ota-${tag}.json`, browser_download_url: "https://ex/bundle.json" },
		],
	};
}

function makeManager({ version, coreVersion = "0.7.0", channel = "stable", minCore = "0.1.0", prerelease = false }) {
	const dir = tmpDir();
	const bytes = bundleBytes(version);
	const manifest = { version, minCoreVersion: minCore, sha256: sha256Hex(bytes), assetUrl: "https://ex/bundle.json", bundleName: "bundle.json" };
	const map = {
		[LATEST_RELEASE_API]: resp(release(`v${version}`, false)),
		[RELEASES_API]: resp([release("experimental", true)]),
		"https://ex/manifest.json": resp(JSON.stringify(manifest)),
		"https://ex/bundle.json": resp(bytes),
	};
	// experimental manifest is the same object here for simplicity
	let restarted = false;
	const mgr = new OtaManager({
		getConfig: () => ({ updates: { channel, mode: "manual", checkIntervalHours: 6 } }),
		dataDir: dir,
		coreVersion,
		fetchImpl: async (url) => map[url] || notFound(),
		requestRestart: () => { restarted = true; },
	});
	return { mgr, dir, restarted: () => restarted };
}

test("stable channel: newer release → updateAvailable", async () => {
	const { mgr } = makeManager({ version: "0.8.0" });
	const s = await mgr.check();
	assert.strictEqual(s.channel, "stable");
	assert.strictEqual(s.latest, "0.8.0");
	assert.strictEqual(s.updateAvailable, true);
	assert.strictEqual(s.requiresCore, false);
});

test("already-current: same version → no update, install refuses", async () => {
	const { mgr } = makeManager({ version: "0.7.0" });
	const s = await mgr.check();
	assert.strictEqual(s.updateAvailable, false);
	const r = await mgr.install();
	assert.strictEqual(r.ok, false);
	assert.strictEqual(r.reason, "already-current");
});

test("requiresCore: payload needs newer core → install refuses", async () => {
	const { mgr } = makeManager({ version: "0.9.0", minCore: "1.0.0" });
	const s = await mgr.check();
	assert.strictEqual(s.requiresCore, true);
	const r = await mgr.install();
	assert.strictEqual(r.reason, "requires-core");
});

test("happy path: install downloads + stages, requests restart", async () => {
	const { mgr, dir, restarted } = makeManager({ version: "0.8.0" });
	await mgr.check();
	const r = await mgr.install();
	assert.strictEqual(r.ok, true);
	assert.strictEqual(r.version, "0.8.0");
	assert.ok(fs.existsSync(path.join(dir, "ota", "active", "main.js")));
	assert.strictEqual(restarted(), true);
});

test("experimental channel selects the prerelease", async () => {
	const { mgr } = makeManager({ version: "0.7.0", channel: "experimental" });
	const s = await mgr.check();
	assert.strictEqual(s.channel, "experimental");
	// experimental manifest version equals core here → build-tail comparison, no tail → not newer
	assert.strictEqual(s.latest, "0.7.0");
});
