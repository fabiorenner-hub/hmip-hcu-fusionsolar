"use strict";

// OTA manifest parsing + validation (hand-rolled, no Zod in this repo).
// A manifest describes a downloadable OTA payload: its version, the minimum
// core (image) version it needs, the payload URL, and integrity data.

const SEMVER_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;

function isHttpsUrl(s) {
	if (typeof s !== "string" || !s) return false;
	try {
		const u = new URL(s);
		return u.protocol === "https:";
	} catch {
		return false;
	}
}

// Validate a parsed object into an OtaManifest, or null if it is malformed.
function parseManifest(obj) {
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
	const str = (k) => (typeof obj[k] === "string" ? obj[k] : null);
	const version = str("version");
	const minCoreVersion = str("minCoreVersion");
	const sha256 = str("sha256");
	const assetUrl = str("assetUrl");
	const bundleName = str("bundleName");
	if (!version || !SEMVER_RE.test(version)) return null;
	if (!minCoreVersion || !SEMVER_RE.test(minCoreVersion)) return null;
	if (!sha256 || !SHA256_RE.test(sha256)) return null;
	if (!isHttpsUrl(assetUrl)) return null;
	if (!bundleName) return null;
	const m = { version, minCoreVersion, sha256, assetUrl, bundleName };
	if (typeof obj.signature === "string" && obj.signature) m.signature = obj.signature;
	if (typeof obj.notes === "string") m.notes = obj.notes;
	return m;
}

function parseManifestJson(json) {
	try {
		return parseManifest(JSON.parse(json));
	} catch {
		return null;
	}
}

module.exports = { parseManifest, parseManifestJson, SEMVER_RE, SHA256_RE, isHttpsUrl };
