"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert");
const { CallHome } = require("../../src/analytics/call-home");
const { PLUGIN_ID } = require("../../src/plugin-meta");

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), "hmip-ana-")); }

const buildPayload = () => ({
	version: "0.7.0",
	coreVersion: "0.7.0",
	channel: "stable",
	otaActive: false,
	locale: "de",
	uptimeH: 3,
	counts: { devices: 4 },
});

const FORBIDDEN = ["inverterHost", "adminPassword", "botToken", "sn", "serial", "lat", "lon", "latitude", "longitude", "address", "chatId", "token"];

test("does NOT send when disabled", async () => {
	const dir = tmpDir();
	let calls = 0;
	const cm = new CallHome({ dataDir: dir, getConfig: () => ({ enabled: false, endpoint: "https://c/collect", intervalHours: 24 }), buildPayload, fetchImpl: async () => { calls += 1; return { ok: true, status: 204 }; } });
	const r = await cm._send();
	assert.strictEqual(r.sent, false);
	assert.strictEqual(calls, 0);
});

test("does NOT send to a non-https endpoint", async () => {
	const dir = tmpDir();
	let calls = 0;
	const cm = new CallHome({ dataDir: dir, getConfig: () => ({ enabled: true, endpoint: "http://insecure/collect", intervalHours: 24 }), buildPayload, fetchImpl: async () => { calls += 1; return { ok: true, status: 204 }; } });
	await cm._send();
	assert.strictEqual(calls, 0);
});

test("sends exactly the preview payload when enabled + https, with no forbidden fields", async () => {
	const dir = tmpDir();
	let sentBody = null;
	const cm = new CallHome({
		dataDir: dir,
		getConfig: () => ({ enabled: true, endpoint: "https://collect.example/ingest", intervalHours: 24 }),
		buildPayload,
		fetchImpl: async (_u, i) => { sentBody = JSON.parse(i.body); return { ok: true, status: 204 }; },
	});
	const preview = await cm.preview();
	const r = await cm._send();
	assert.strictEqual(r.sent, true);
	// Same shape as preview() (ts is generated per call, so compare the rest).
	const { ts: _t1, ...pRest } = preview;
	const { ts: t2, ...sRest } = sentBody;
	assert.deepStrictEqual(sRest, pRest);
	assert.match(t2, /^\d{4}-\d{2}-\d{2}T/);
	assert.strictEqual(sentBody.pluginId, PLUGIN_ID);
	assert.ok(sentBody.installId && sentBody.installId.length >= 8);
	for (const key of FORBIDDEN) assert.ok(!(key in sentBody), `payload must not contain ${key}`);
});

test("installId is stable across instances (persisted to /data)", async () => {
	const dir = tmpDir();
	const mk = () => new CallHome({ dataDir: dir, getConfig: () => ({ enabled: false }), buildPayload });
	const a = await mk().preview();
	const b = await mk().preview();
	assert.strictEqual(a.installId, b.installId);
	assert.ok(fs.existsSync(path.join(dir, "analytics-id")));
});
