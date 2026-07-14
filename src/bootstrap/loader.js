"use strict";

// Bootstrap loader — the Docker CMD entry. IMAGE-only, never OTA-updatable.
//
// HENNE-EI-REGEL: this file imports ONLY node builtins. It must never pull in
// app code or node_modules, so a broken OTA payload can never take the loader
// down with it. It decides whether to run the image-baked plugin
// (src/index.js) or an OTA payload from /data/ota/active, with crash-loop
// protection and automatic rollback to the image.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ENV_PREFIX = "HMIP";
const DATA_DIR = process.env[`${ENV_PREFIX}_DATA_DIR`] || "/data";
const OTA_DIR = path.join(DATA_DIR, "ota");
const ACTIVE_DIR = path.join(OTA_DIR, "active");
const STATE_FILE = path.join(OTA_DIR, "state.json");
const IMAGE_ENTRY = path.join(__dirname, "..", "index.js");
const MAX_BOOT_ATTEMPTS = 3;

// ── inlined semver (no app imports) ────────────────────────────
function parseSemver(v) {
	const core = String(v == null ? "" : v).trim().replace(/^v/i, "").split(/[-+]/)[0] || "";
	const p = core.split(".");
	const num = (s) => { const n = Number.parseInt(s == null ? "0" : s, 10); return Number.isFinite(n) && n >= 0 ? n : 0; };
	return [num(p[0]), num(p[1]), num(p[2])];
}
function compareSemver(a, b) {
	const pa = parseSemver(a), pb = parseSemver(b);
	for (let i = 0; i < 3; i += 1) { if (pa[i] > pb[i]) return 1; if (pa[i] < pb[i]) return -1; }
	return 0;
}
function buildTail(v) { const s = String(v == null ? "" : v); const i = s.indexOf("+"); return i >= 0 ? s.slice(i + 1) : ""; }
function isAtLeast(a, b) { return compareSemver(a, b) >= 0; }
function isNewerWithBuild(a, b) {
	const c = compareSemver(a, b); if (c !== 0) return c > 0;
	const ta = buildTail(a), tb = buildTail(b); if (ta === tb) return false; return ta > tb;
}

// ── state + manifest IO ────────────────────────────────────────
function readState() {
	try {
		const o = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
		return {
			activeVersion: typeof o.activeVersion === "string" ? o.activeVersion : null,
			bootAttempts: Number.isInteger(o.bootAttempts) && o.bootAttempts >= 0 ? o.bootAttempts : 0,
			lastGoodAt: typeof o.lastGoodAt === "number" ? o.lastGoodAt : null,
			quarantined: Array.isArray(o.quarantined) ? o.quarantined.filter((x) => typeof x === "string") : [],
		};
	} catch {
		return { activeVersion: null, bootAttempts: 0, lastGoodAt: null, quarantined: [] };
	}
}
function writeState(s) {
	const tmp = `${STATE_FILE}.tmp`;
	try {
		fs.mkdirSync(OTA_DIR, { recursive: true });
		fs.writeFileSync(tmp, JSON.stringify(s));
		fs.renameSync(tmp, STATE_FILE);
	} catch { /* non-fatal */ }
}
function readActiveManifest() {
	try {
		return JSON.parse(fs.readFileSync(path.join(ACTIVE_DIR, "manifest.json"), "utf8"));
	} catch {
		return null;
	}
}
function sha256File(p) {
	return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}
function coreVersion() {
	if (process.env[`${ENV_PREFIX}_VERSION`]) return process.env[`${ENV_PREFIX}_VERSION`];
	try {
		return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")).version || "0.0.0";
	} catch {
		return "0.0.0";
	}
}

// ── decision (pure, exported for tests) ────────────────────────
// Chooses between the image-baked plugin and the OTA payload. Order matters.
function decideBundle({ hasActiveMain, manifest, mainSha256Ok, coreVersion: core, bootAttempts }) {
	if (!hasActiveMain) return { target: "image", reason: "no-bundle" };
	if (!manifest || typeof manifest.version !== "string" || typeof manifest.minCoreVersion !== "string") {
		return { target: "image", reason: "bad-manifest", quarantine: true };
	}
	if (mainSha256Ok === false) return { target: "image", reason: "sha-mismatch", quarantine: true };
	if (!isAtLeast(core, manifest.minCoreVersion)) return { target: "image", reason: "requires-core" };
	// A fresh, equal-or-newer core image supersedes an older OTA payload.
	if (!isNewerWithBuild(manifest.version, core)) return { target: "image", reason: "core-supersedes" };
	if ((bootAttempts || 0) >= MAX_BOOT_ATTEMPTS) return { target: "image", reason: "crash-loop", quarantine: true };
	return { target: "ota", reason: "ok" };
}

function startModule(mod, label) {
	const main = mod && (mod.main || (mod.default && mod.default.main));
	if (typeof main !== "function") throw new Error("entry exposes no main()");
	console.log(`[loader] running ${label}`);
	Promise.resolve(main()).catch((e) => console.error("[loader] main() rejected:", e && e.message));
}

function quarantineActive(state, version) {
	if (version && !state.quarantined.includes(version)) state.quarantined.push(version);
	try { fs.rmSync(ACTIVE_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
	state.activeVersion = null;
	writeState(state);
}

function runImage() {
	process.env[`${ENV_PREFIX}_OTA_ACTIVE`] = "0";
	delete process.env[`${ENV_PREFIX}_OTA_VERSION`];
	global.__otaMarkHealthy = () => {
		const s = readState();
		s.bootAttempts = 0;
		s.lastGoodAt = Date.now();
		writeState(s);
	};
	startModule(require(IMAGE_ENTRY), "image bundle");
}

function runLoader() {
	const state = readState();
	const manifest = readActiveManifest();
	const hasActiveMain = fs.existsSync(path.join(ACTIVE_DIR, "main.js"));
	let mainSha256Ok = true;
	if (hasActiveMain && manifest && typeof manifest.mainSha256 === "string") {
		try { mainSha256Ok = sha256File(path.join(ACTIVE_DIR, "main.js")) === String(manifest.mainSha256).toLowerCase(); } catch { mainSha256Ok = false; }
	}

	const decision = decideBundle({ hasActiveMain, manifest, mainSha256Ok, coreVersion: coreVersion(), bootAttempts: state.bootAttempts });
	console.log(`[loader] decision: ${decision.target} (${decision.reason})`);

	if (decision.quarantine) quarantineActive(state, manifest && manifest.version);

	if (decision.target === "ota") {
		state.bootAttempts = (state.bootAttempts || 0) + 1;
		state.activeVersion = manifest.version;
		writeState(state);
		process.env[`${ENV_PREFIX}_OTA_ACTIVE`] = "1";
		process.env[`${ENV_PREFIX}_OTA_VERSION`] = manifest.version;
		global.__otaMarkHealthy = () => {
			const s = readState();
			s.bootAttempts = 0;
			s.lastGoodAt = Date.now();
			s.activeVersion = manifest.version;
			writeState(s);
		};
		try {
			startModule(require(path.join(ACTIVE_DIR, "main.js")), `OTA ${manifest.version}`);
			return;
		} catch (e) {
			console.error("[loader] OTA start failed, quarantining + falling back to image:", e && e.message);
			quarantineActive(readState(), manifest.version);
			// fall through to image
		}
	}

	runImage();
}

module.exports = { decideBundle, runLoader, MAX_BOOT_ATTEMPTS };

if (require.main === module) runLoader();
