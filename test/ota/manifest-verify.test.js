"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { parseManifest, parseManifestJson } = require("../../src/ota/manifest");
const { sha256Hex, sha256Matches, verifySignature } = require("../../src/ota/verify");
const { generateKeyPairSync, sign: edSign } = require("node:crypto");

const good = {
	version: "1.2.3",
	minCoreVersion: "1.0.0",
	sha256: "a".repeat(64),
	assetUrl: "https://example.com/bundle.json",
	bundleName: "bundle.json",
};

test("parseManifest accepts a well-formed manifest and optional fields", () => {
	assert.deepStrictEqual(parseManifest(good), good);
	const withOpt = parseManifest({ ...good, signature: "sig", notes: "hi" });
	assert.strictEqual(withOpt.signature, "sig");
	assert.strictEqual(withOpt.notes, "hi");
});

test("parseManifest rejects malformed manifests", () => {
	assert.strictEqual(parseManifest(null), null);
	assert.strictEqual(parseManifest({ ...good, version: "nope" }), null);
	assert.strictEqual(parseManifest({ ...good, sha256: "xyz" }), null);
	assert.strictEqual(parseManifest({ ...good, assetUrl: "http://insecure/b.json" }), null);
	assert.strictEqual(parseManifest({ ...good, assetUrl: "not a url" }), null);
	assert.strictEqual(parseManifest({ ...good, bundleName: "" }), null);
	assert.strictEqual(parseManifestJson("{ broken"), null);
});

test("sha256 helpers", () => {
	const bytes = Buffer.from("hello");
	const h = sha256Hex(bytes);
	assert.match(h, /^[0-9a-f]{64}$/);
	assert.ok(sha256Matches(bytes, h.toUpperCase()));
	assert.ok(!sha256Matches(bytes, "b".repeat(64)));
});

test("verifySignature: no key → no-op true; key present enforces the signature", () => {
	const bytes = Buffer.from("payload-bytes");
	assert.strictEqual(verifySignature(bytes, undefined, undefined), true);

	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const pubPem = publicKey.export({ type: "spki", format: "pem" });
	const sig = edSign(null, bytes, privateKey).toString("base64");
	assert.strictEqual(verifySignature(bytes, sig, pubPem), true);
	assert.strictEqual(verifySignature(Buffer.from("tampered"), sig, pubPem), false);
	assert.strictEqual(verifySignature(bytes, undefined, pubPem), false);
});
