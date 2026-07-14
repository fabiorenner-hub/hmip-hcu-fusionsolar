"use strict";

// OTA payload installer. A payload is a single JSON file:
//   { format, version, files: { "main.js": <b64>, "src/…": <b64>, … } }
// Flow: verify sha256 (mandatory) → optional Ed25519 → parse + path-guard →
// write to staging → record mainSha256 (hash of the unpacked main.js) in the
// staging manifest (the loader checks exactly that) → atomic rename to active.
// On any failure the existing active/ payload is left untouched.

const fs = require("fs");
const path = require("path");
const { sha256Matches, sha256Hex, verifySignature } = require("./verify");

const BUNDLE_FORMAT = "hmip-fusionsolar-ota-1";

// Guard against path traversal / absolute paths. Only the entry `main.js` and
// files under src/ or public/ are allowed.
function isSafeBundlePath(p) {
	if (typeof p !== "string" || !p) return false;
	if (p.includes("\0")) return false;
	if (p.startsWith("/") || p.startsWith("\\")) return false;
	if (/^[a-zA-Z]:/.test(p)) return false; // drive letter
	if (p.split(/[\\/]/).some((seg) => seg === "..")) return false;
	if (p === "main.js") return true;
	return /^(src|public)\//.test(p);
}

function parseBundleFile(json) {
	let o;
	try {
		o = JSON.parse(json);
	} catch {
		return null;
	}
	if (!o || typeof o !== "object" || o.format !== BUNDLE_FORMAT) return null;
	if (typeof o.version !== "string" || !o.files || typeof o.files !== "object") return null;
	const files = {};
	for (const [k, v] of Object.entries(o.files)) {
		if (!isSafeBundlePath(k) || typeof v !== "string") return null;
		files[k] = v;
	}
	if (!files["main.js"]) return null;
	return { format: o.format, version: o.version, files };
}

// bundleBytes: Uint8Array/Buffer of the downloaded payload JSON.
function installBundle({ manifest, bundleBytes, dataDir, publicKeyPem }) {
	if (!sha256Matches(bundleBytes, manifest.sha256)) return { ok: false, reason: "sha-mismatch" };
	if (!verifySignature(bundleBytes, manifest.signature, publicKeyPem)) return { ok: false, reason: "verify-failed" };

	const bundle = parseBundleFile(Buffer.from(bundleBytes).toString("utf8"));
	if (!bundle) return { ok: false, reason: "bad-bundle" };

	const otaDir = path.join(dataDir, "ota");
	const staging = path.join(otaDir, "staging");
	const active = path.join(otaDir, "active");
	const old = path.join(otaDir, "active.old");
	const stagingRoot = path.resolve(staging) + path.sep;
	try {
		fs.rmSync(staging, { recursive: true, force: true });
		fs.mkdirSync(staging, { recursive: true });
		for (const [rel, b64] of Object.entries(bundle.files)) {
			const dest = path.join(staging, rel);
			if (!(path.resolve(dest) + (rel.endsWith("/") ? path.sep : "")).startsWith(stagingRoot)) {
				return { ok: false, reason: "unsafe-path" };
			}
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.writeFileSync(dest, Buffer.from(b64, "base64"));
		}
		const mainBytes = fs.readFileSync(path.join(staging, "main.js"));
		const stagedManifest = { ...manifest, mainSha256: sha256Hex(mainBytes) };
		fs.writeFileSync(path.join(staging, "manifest.json"), JSON.stringify(stagedManifest));

		// Atomic-ish swap: move old active aside, promote staging, drop old.
		fs.rmSync(old, { recursive: true, force: true });
		if (fs.existsSync(active)) fs.renameSync(active, old);
		fs.renameSync(staging, active);
		fs.rmSync(old, { recursive: true, force: true });
		return { ok: true, version: manifest.version };
	} catch (e) {
		try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
		return { ok: false, reason: "io-error", error: e.message };
	}
}

module.exports = { installBundle, parseBundleFile, isSafeBundlePath, BUNDLE_FORMAT };
