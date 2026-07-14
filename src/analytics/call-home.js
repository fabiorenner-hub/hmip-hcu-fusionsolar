"use strict";

// Anonymous usage statistics ("HCU Plugin Analytics"). ON by default with the
// endpoint prefilled, but always with a visible off-switch in the dashboard
// and a "what is sent" preview (full transparency).
//
// Privacy: only pseudonymous technical metadata is sent — a stable 64-hex
// installId (sha256 of a random seed, NOT the HCU serial), plugin/core/OTA
// version, arch, language. NEVER any PII, serial/SGTIN, tokens, config, room
// or device data, measurements or locations. Fire-and-forget: short timeout,
// silent failures, capped retry — the plugin never blocks or crashes on it.

const { promises: fsp } = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { PLUGIN_ID } = require("../plugin-meta");

// Fixed collector endpoint — not configurable and not surfaced in the UI.
const ENDPOINT = "https://hcu.fabiorenner.de/ingest.php";
const MAX_BYTES = 4096;
const TOTAL_TIMEOUT_MS = 5000;
const RETRY_MS = 15 * 60 * 1000; // no fast retry loop
const EVENTS = new Set(["start", "heartbeat", "update"]);

// Stable, pseudonymous 64-hex id. Seeded from a random UUID (never the HCU
// serial/SGTIN), so nothing identifying is derivable from it.
async function loadInstallId(dataDir) {
	const p = path.join(dataDir, "analytics-id");
	try {
		const v = (await fsp.readFile(p, "utf8")).trim();
		if (/^[0-9a-f]{64}$/.test(v)) return v;
	} catch { /* new install */ }
	const id = createHash("sha256").update(`hcu-plugin-analytics|${randomUUID()}`).digest("hex");
	try {
		await fsp.mkdir(dataDir, { recursive: true });
		await fsp.writeFile(p, `${id}\n`, "utf8");
	} catch { /* ignore */ }
	return id;
}

class CallHome {
	constructor(deps) {
		this._deps = deps;
		this._fetch = deps.fetchImpl || ((u, i) => globalThis.fetch(u, i));
		this._idPromise = null;
		this._timer = null;
		this._bootTimer = null;
		this._retryTimer = null;
		this._last = { success: null, attempt: null, event: null };
	}

	_cfg() { return this._deps.getConfig() || {}; }
	enabled() { return !!this._cfg().enabled; }
	async _installId() {
		if (!this._idPromise) this._idPromise = loadInstallId(this._deps.dataDir);
		return this._idPromise;
	}

	async buildPayload(event) {
		const ev = EVENTS.has(event) ? event : "start";
		const meta = (this._deps.buildMeta ? this._deps.buildMeta() : {}) || {};
		const p = {
			schema: 1,
			event: ev,
			installId: await this._installId(),
			pluginId: PLUGIN_ID,
			coreVersion: meta.coreVersion || "0.0.0",
			otaVersion: meta.otaVersion || meta.coreVersion || "0.0.0",
			ts: new Date().toISOString(),
		};
		if (meta.buildId) p.buildId = String(meta.buildId);
		if (meta.arch) p.arch = String(meta.arch);
		if (meta.hcuFirmware) p.hcuFirmware = String(meta.hcuFirmware);
		if (meta.lang) p.lang = String(meta.lang);
		return p;
	}

	// Exactly what a send would transmit (for the UI transparency preview).
	async preview(event = "start") { return this.buildPayload(event); }

	async send(event) {
		if (!this.enabled()) return { sent: false, reason: "disabled" };
		this._last.attempt = Date.now();
		this._last.event = event;
		let body;
		try {
			body = JSON.stringify(await this.buildPayload(event));
		} catch {
			return { sent: false, reason: "build-failed" };
		}
		if (Buffer.byteLength(body, "utf8") > MAX_BYTES) return { sent: false, reason: "too-large" };
		const c = this._cfg();
		const headers = { "Content-Type": "application/json" };
		if (c.pingSecret) headers["X-HPA-Ping-Secret"] = String(c.pingSecret);
		const ctrl = new AbortController();
		const to = setTimeout(() => ctrl.abort(), TOTAL_TIMEOUT_MS);
		try {
			const res = await this._fetch(ENDPOINT, { method: "POST", headers, body, signal: ctrl.signal });
			clearTimeout(to);
			if (res.status === 204 || res.ok) {
				this._last.success = Date.now();
				this._clearRetry();
				if (this._deps.logger) this._deps.logger("info", `analytics ${event} ok`);
				return { sent: true, status: res.status };
			}
			this._scheduleRetry(event); // 400/500 → one delayed retry, no fast loop
			return { sent: false, status: res.status };
		} catch {
			clearTimeout(to);
			this._scheduleRetry(event);
			return { sent: false, reason: "network" }; // fail-silent
		}
	}

	reportUpdate() { return this.send("update"); }

	_scheduleRetry(event) {
		if (this._retryTimer) return; // at most one pending retry
		this._retryTimer = setTimeout(() => { this._retryTimer = null; this.send(event).catch(() => undefined); }, RETRY_MS);
		if (this._retryTimer && typeof this._retryTimer.unref === "function") this._retryTimer.unref();
	}
	_clearRetry() { if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; } }

	start() {
		if (this._timer || this._bootTimer) return;
		// "start" ~60 s after boot (non-blocking).
		this._bootTimer = setTimeout(() => { this.send("start").catch(() => undefined); }, 60000);
		if (this._bootTimer && typeof this._bootTimer.unref === "function") this._bootTimer.unref();
		// Heartbeat once per configured interval (default 24 h) — never per request.
		const h = Math.max(1, this._cfg().intervalHours || 24);
		this._timer = setInterval(() => { this.send("heartbeat").catch(() => undefined); }, h * 3600000);
		if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
	}
	stop() {
		if (this._bootTimer) { clearTimeout(this._bootTimer); this._bootTimer = null; }
		if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
		if (this._timer) { clearInterval(this._timer); this._timer = null; }
	}
	status() { return { ...this._last, enabled: this.enabled() }; }
}

module.exports = { CallHome, loadInstallId };
