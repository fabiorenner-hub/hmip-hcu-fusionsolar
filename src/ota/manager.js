"use strict";

// OtaManager — orchestrates channel selection, the GitHub check, install, and
// status. All network access goes through an injectable `fetchImpl`; all disk
// work is delegated to installer/state. It never throws out of its public
// methods (best-effort, fail-soft).

const { fetchLatestRelease, fetchLatestPrerelease, findOtaAssets } = require("./github");
const { parseManifest } = require("./manifest");
const { installBundle } = require("./installer");
const { readState } = require("./state");
const { isNewer, isNewerWithBuild, isAtLeast } = require("./semver");
const { GITHUB_REPO } = require("../plugin-meta");

const RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;

class OtaManager {
	constructor({ getConfig, dataDir, coreVersion, fetchImpl, requestRestart, publicKeyPem, log } = {}) {
		this._getConfig = getConfig || (() => ({}));
		this._dataDir = dataDir || process.env.HMIP_DATA_DIR || "/data";
		this._coreVersion = coreVersion || "0.0.0";
		this._fetch = fetchImpl || ((u, o) => globalThis.fetch(u, o));
		this._requestRestart = requestRestart || (() => {});
		this._publicKeyPem = publicKeyPem || process.env.HMIP_OTA_PUBLIC_KEY || "";
		this._log = log || null;
		this._timer = null;
		this._checking = false;
		this._lastError = null;
		this._checkedAt = null;
		this._latest = null; // { version, releaseUrl, manifest, updateAvailable, requiresCore }
	}

	getChannel() {
		const u = this._getConfig().updates || {};
		return u.channel === "experimental" ? "experimental" : "stable";
	}
	getMode() {
		const u = this._getConfig().updates || {};
		return u.mode === "auto" ? "auto" : "manual";
	}
	otaActive() { return process.env.HMIP_OTA_ACTIVE === "1"; }
	otaVersion() { return process.env.HMIP_OTA_VERSION || this._coreVersion; }

	async _resolveRelease(channel) {
		return channel === "experimental" ? fetchLatestPrerelease(this._fetch) : fetchLatestRelease(this._fetch);
	}

	async _fetchManifest(asset) {
		try {
			const r = await this._fetch(asset.url, { headers: { "User-Agent": "hcu-ota" } });
			if (!r.ok) return null;
			return parseManifest(JSON.parse(await r.text()));
		} catch {
			return null;
		}
	}

	async check() {
		this._checking = true;
		try {
			const channel = this.getChannel();
			const rel = await this._resolveRelease(channel);
			if (!rel) { this._lastError = "no-release"; this._latest = null; return this.getStatus(); }
			const assets = findOtaAssets(rel);
			if (!assets.manifest) { this._lastError = "no-manifest-asset"; this._latest = null; return this.getStatus(); }
			const manifest = await this._fetchManifest(assets.manifest);
			if (!manifest) { this._lastError = "bad-manifest"; this._latest = null; return this.getStatus(); }
			const current = this.otaVersion();
			const updateAvailable = channel === "experimental" ? isNewerWithBuild(manifest.version, current) : isNewer(manifest.version, current);
			const requiresCore = !isAtLeast(this._coreVersion, manifest.minCoreVersion);
			this._latest = { version: manifest.version, releaseUrl: rel.htmlUrl || RELEASES_PAGE, manifest, updateAvailable, requiresCore };
			this._lastError = null;
			return this.getStatus();
		} catch (e) {
			this._lastError = e && e.message ? e.message : "check-failed";
			return this.getStatus();
		} finally {
			this._checking = false;
			this._checkedAt = Date.now();
		}
	}

	async install() {
		if (!this._latest) await this.check();
		const l = this._latest;
		if (!l) return { ok: false, reason: this._lastError || "no-update" };
		if (!l.updateAvailable) return { ok: false, reason: "already-current" };
		if (l.requiresCore) return { ok: false, reason: "requires-core" };
		let bytes;
		try {
			const r = await this._fetch(l.manifest.assetUrl, { headers: { "User-Agent": "hcu-ota" } });
			if (!r.ok) return { ok: false, reason: `download-${r.status}` };
			bytes = Buffer.from(await r.arrayBuffer());
		} catch (e) {
			return { ok: false, reason: "download-failed", error: e && e.message };
		}
		const res = installBundle({ manifest: l.manifest, bundleBytes: bytes, dataDir: this._dataDir, publicKeyPem: this._publicKeyPem });
		if (res.ok) {
			if (this._log) this._log("info", `OTA installed ${res.version}, requesting restart`);
			try { this._requestRestart(); } catch { /* ignore */ }
		}
		return res;
	}

	getStatus() {
		const st = readState(this._dataDir);
		return {
			coreVersion: this._coreVersion,
			otaVersion: this.otaVersion(),
			otaActive: this.otaActive(),
			channel: this.getChannel(),
			mode: this.getMode(),
			latest: this._latest ? this._latest.version : null,
			releaseUrl: this._latest ? this._latest.releaseUrl : RELEASES_PAGE,
			updateAvailable: !!(this._latest && this._latest.updateAvailable),
			requiresCore: !!(this._latest && this._latest.requiresCore),
			checking: this._checking,
			checkedAt: this._checkedAt,
			lastError: this._lastError,
			bootAttempts: st.bootAttempts,
			quarantined: st.quarantined,
			lastGoodAt: st.lastGoodAt,
		};
	}

	start() {
		if (this._timer) return;
		const hrs = Math.max(1, (this._getConfig().updates || {}).checkIntervalHours || 6);
		const tick = async () => {
			await this.check();
			if (this.getMode() === "auto" && this._latest && this._latest.updateAvailable && !this._latest.requiresCore) {
				try { await this.install(); } catch { /* ignore */ }
			}
		};
		setTimeout(() => { tick().catch(() => {}); }, 60000);
		this._timer = setInterval(() => { tick().catch(() => {}); }, hrs * 3600000);
		if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
		return () => this.stop();
	}
	stop() { if (this._timer) { clearInterval(this._timer); this._timer = null; } }
}

module.exports = { OtaManager, RELEASES_PAGE };
