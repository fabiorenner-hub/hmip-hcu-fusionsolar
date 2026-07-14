"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { decideBundle, MAX_BOOT_ATTEMPTS } = require("../../src/bootstrap/loader");

const manifest = (version, minCore = "0.1.0", extra = {}) => ({ version, minCoreVersion: minCore, ...extra });

test("no active payload → image (no-bundle)", () => {
	const d = decideBundle({ hasActiveMain: false, manifest: null, mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: 0 });
	assert.deepStrictEqual(d, { target: "image", reason: "no-bundle" });
});

test("invalid manifest → image + quarantine", () => {
	const d = decideBundle({ hasActiveMain: true, manifest: null, mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: 0 });
	assert.strictEqual(d.target, "image");
	assert.strictEqual(d.reason, "bad-manifest");
	assert.strictEqual(d.quarantine, true);
});

test("main.js hash mismatch → image + quarantine", () => {
	const d = decideBundle({ hasActiveMain: true, manifest: manifest("0.8.0"), mainSha256Ok: false, coreVersion: "0.7.0", bootAttempts: 0 });
	assert.strictEqual(d.reason, "sha-mismatch");
	assert.strictEqual(d.quarantine, true);
});

test("payload needs a newer core → image, NO quarantine (requires-core)", () => {
	const d = decideBundle({ hasActiveMain: true, manifest: manifest("0.9.0", "1.0.0"), mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: 0 });
	assert.strictEqual(d.target, "image");
	assert.strictEqual(d.reason, "requires-core");
	assert.ok(!d.quarantine);
});

test("equal/older payload vs fresh core → image (core-supersedes)", () => {
	const same = decideBundle({ hasActiveMain: true, manifest: manifest("0.7.0", "0.1.0"), mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: 0 });
	assert.strictEqual(same.reason, "core-supersedes");
	const older = decideBundle({ hasActiveMain: true, manifest: manifest("0.6.0", "0.1.0"), mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: 0 });
	assert.strictEqual(older.reason, "core-supersedes");
});

test("crash-loop (attempts ≥ max) → image + quarantine", () => {
	const d = decideBundle({ hasActiveMain: true, manifest: manifest("0.8.0"), mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: MAX_BOOT_ATTEMPTS });
	assert.strictEqual(d.reason, "crash-loop");
	assert.strictEqual(d.quarantine, true);
});

test("healthy newer payload → ota", () => {
	const d = decideBundle({ hasActiveMain: true, manifest: manifest("0.8.0"), mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: 1 });
	assert.deepStrictEqual(d, { target: "ota", reason: "ok" });
});

test("experimental build of same core → ota (newer via build tail)", () => {
	const d = decideBundle({ hasActiveMain: true, manifest: manifest("0.7.0+exp.20260626", "0.1.0"), mainSha256Ok: true, coreVersion: "0.7.0", bootAttempts: 0 });
	assert.strictEqual(d.target, "ota");
});
