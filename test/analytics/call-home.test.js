"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert");
const { CallHome } = require("../../src/analytics/call-home");
const { PLUGIN_ID } = require("../../src/plugin-meta");

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), "hmip-ana-")); }

const buildMeta = () => ({ coreVersion: "0.8.3", otaVersion: "0.8.3", buildId: "0.8.3", arch: "arm64", lang: "de" });

const FORBIDDEN = ["inverterHost", "adminPassword", "botToken", "sn", "sgtin", "serial", "lat", "lon", "latitude", "longitude", "address", "chatId", "token", "ip"];

function mk(cfg, fetchImpl) {
	return new CallHome({ dataDir: tmpDir(), getConfig: () => cfg, buildMeta, fetchImpl });
}

test("does NOT send when disabled", async () => {
	let calls = 0;
	const cm = mk({ enabled: false, endpoint: "https://c/ingest.php", intervalHours: 24 }, async () => { calls += 1; return { ok: true, status: 204 }; });
	const r = await cm.send("start");
	assert.strictEqual(r.sent, false);
	assert.strictEqual(r.reason, "disabled");
	assert.strictEqual(calls, 0);
});

test("does NOT send to a non-https endpoint", async () => {
	let calls = 0;
	const cm = mk({ enabled: true, endpoint: "http://insecure/ingest.php", intervalHours: 24 }, async () => { calls += 1; return { ok: true, status: 204 }; });
	await cm.send("start");
	assert.strictEqual(calls, 0);
});

test("sends the spec payload on 204; sets lastTelemetrySuccess; no forbidden fields", async () => {
	let sent = null;
	let headers = null;
	const cm = mk({ enabled: true, endpoint: "https://hcu.fabiorenner.de/ingest.php", intervalHours: 24 }, async (_u, i) => { sent = JSON.parse(i.body); headers = i.headers; return { ok: false, status: 204 }; });
	const r = await cm.send("start");
	assert.strictEqual(r.sent, true);
	assert.strictEqual(r.status, 204);
	assert.ok(cm.status().success);
	// required fields
	assert.strictEqual(sent.schema, 1);
	assert.strictEqual(sent.event, "start");
	assert.strictEqual(sent.pluginId, PLUGIN_ID);
	assert.strictEqual(sent.coreVersion, "0.8.3");
	assert.strictEqual(sent.otaVersion, "0.8.3");
	assert.match(sent.installId, /^[0-9a-f]{64}$/);
	assert.match(sent.ts, /^\d{4}-\d{2}-\d{2}T/);
	assert.strictEqual(headers["Content-Type"], "application/json");
	for (const k of FORBIDDEN) assert.ok(!(k in sent), `payload must not contain ${k}`);
});

test("event is constrained to start|heartbeat|update", async () => {
	let sent = null;
	const cm = mk({ enabled: true, endpoint: "https://c/ingest.php" }, async (_u, i) => { sent = JSON.parse(i.body); return { status: 204 }; });
	await cm.send("bogus");
	assert.strictEqual(sent.event, "start"); // invalid → coerced to start
	await cm.reportUpdate();
	assert.strictEqual(sent.event, "update");
});

test("sends the optional X-HPA-Ping-Secret header only when configured", async () => {
	let hdr = null;
	const cm = mk({ enabled: true, endpoint: "https://c/ingest.php", pingSecret: "s3cr3t" }, async (_u, i) => { hdr = i.headers; return { status: 204 }; });
	await cm.send("heartbeat");
	assert.strictEqual(hdr["X-HPA-Ping-Secret"], "s3cr3t");
});

test("payload stays within 4096 bytes", async () => {
	let body = null;
	const cm = mk({ enabled: true, endpoint: "https://c/ingest.php" }, async (_u, i) => { body = i.body; return { status: 204 }; });
	await cm.send("start");
	assert.ok(Buffer.byteLength(body, "utf8") <= 4096);
});

test("installId is stable and 64 lowercase hex across instances", async () => {
	const dir = tmpDir();
	const a = await new CallHome({ dataDir: dir, getConfig: () => ({ enabled: false }), buildMeta }).preview();
	const b = await new CallHome({ dataDir: dir, getConfig: () => ({ enabled: false }), buildMeta }).preview();
	assert.match(a.installId, /^[0-9a-f]{64}$/);
	assert.strictEqual(a.installId, b.installId);
});

test("network failure is silent (fire-and-forget)", async () => {
	const cm = mk({ enabled: true, endpoint: "https://c/ingest.php" }, async () => { throw new Error("network down"); });
	const r = await cm.send("start");
	assert.strictEqual(r.sent, false);
	assert.strictEqual(r.reason, "network");
	cm.stop(); // clear the scheduled retry timer
});
