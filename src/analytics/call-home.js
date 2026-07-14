"use strict";

// Opt-in, anonymous call-home analytics. OFF by default (the plugin family is
// LOCAL / no-telemetry). Only sends when analytics.enabled === true AND a
// https endpoint is configured. NO PII, NO tokens, NO coordinates/addresses,
// NO device names — only a random persistent installId and aggregate counts.
// HTTPS-only, best-effort, fail-silent; never blocks.

const { promises: fsp } = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { PLUGIN_ID } = require("../plugin-meta");

async function loadInstallId(dataDir) {
	const p = path.join(dataDir, "analytics-id");
	try {
		const v = (await fsp.readFile(p, "utf8")).trim();
		if (v.length >= 8) return v;
	} catch { /* new install */ }
	const id = randomUUID();
	try {
		await fsp.mkdir(dataDir, { recursive: true });
		await fsp.writeFile(p, `${id}\n`, "utf8");
	} catch { /* ignore */ }
	return id;
}

class CallHome {
	constructor(deps) {
		this._deps = deps;
		this._timer = null;
		this._bootTimer = null;
		this._idPromise = null;
		this._fetch = deps.fetchImpl || ((u, i) => globalThis.fetch(u, i));
	}

	// Exactly the payload the UI also shows (full transparency).
	async preview() {
		if (!this._idPromise) this._idPromise = loadInstallId(this._deps.dataDir);
		const installId = await this._idPromise;
		return { installId, pluginId: PLUGIN_ID, ts: new Date().toISOString(), ...this._deps.buildPayload() };
	}

	async _send() {
		const cfg = this._deps.getConfig();
		if (!cfg.enabled || !cfg.endpoint || !cfg.endpoint.startsWith("https://")) return { sent: false };
		try {
			const body = JSON.stringify(await this.preview());
			const res = await this._fetch(cfg.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body });
			if (this._deps.logger) this._deps.logger("info", `analytics ping ${res.status}`);
			return { sent: true, status: res.status };
		} catch {
			return { sent: false }; // fail-silent
		}
	}

	start() {
		if (this._timer) return;
		const h = Math.max(1, this._deps.getConfig().intervalHours || 24);
		this._bootTimer = setTimeout(() => { this._send().catch(() => undefined); }, 60000);
		this._timer = setInterval(() => { this._send().catch(() => undefined); }, h * 3600000);
		if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
		if (this._bootTimer && typeof this._bootTimer.unref === "function") this._bootTimer.unref();
	}
	stop() {
		if (this._timer) { clearInterval(this._timer); this._timer = null; }
		if (this._bootTimer) { clearTimeout(this._bootTimer); this._bootTimer = null; }
	}
}

module.exports = { CallHome, loadInstallId };
