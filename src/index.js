"use strict";

// hmip-plugin-fusionsolar — plugin entry.
//
// This module exports `main()` and is started by the bootstrap loader
// (src/bootstrap/loader.js), which decides between this image-baked build and
// an OTA payload from /data/ota/active. When run directly (node src/index.js)
// it boots itself. After a successful boot it calls global.__otaMarkHealthy()
// so the loader can reset its crash-loop counter.
//
// CLI:  node src/index.js <pluginId> <hcuHost> <authTokenFile>

const path = require("path");
const { promises: fsp } = require("fs");
const log = require("./logger");
const config = require("./config");
const history = require("./history");
const historyStore = require("./history-store");
const hcuLog = require("./hcuLog");
const { HcuClient } = require("./hcu/client");
const M = require("./hcu/messages");
const cfgTpl = require("./hcu/configTemplate");
const { Poller } = require("./sun2000/poller");
const { buildDevices, handleControl } = require("./devices/mapper");
const { buildServer } = require("./dashboard/server");
const notifications = require("./notifications");
const updateCheck = require("./update-check");
const { OtaManager } = require("./ota/manager");
const { CallHome } = require("./analytics/call-home");

// CORE_VERSION = the image build (Dockerfile HMIP_VERSION); RUNNING_VERSION =
// the OTA payload version when booted from OTA, else the core. The OTA bundle
// does not ship package.json, so env wins over the file fallback.
let _pkgVersion = "";
try { _pkgVersion = require("../package.json").version || ""; } catch { /* ignore */ }
const CORE_VERSION = process.env.HMIP_VERSION || _pkgVersion || "0.0.0";
const RUNNING_VERSION = process.env.HMIP_OTA_VERSION || CORE_VERSION;
const PKG_VERSION = RUNNING_VERSION;

const PLUGIN_FRIENDLY = {
	en: "Sun2000 / FusionSolar",
	de: "Sun2000 / FusionSolar",
};

const DATA_DIR = process.env.HMIP_DATA_DIR || "/data";

async function main() {
	const args = process.argv.slice(2);
	const pluginId = args[0];
	const hcuHost = args[1] || "host.containers.internal";
	const tokenFile = args[2] || "/TOKEN";

	if (!pluginId) {
		console.error("Usage: node src/index.js <pluginId> <hcuHost> <authTokenFile>");
		process.exit(2);
	}

	const authToken = HcuClient.readToken(tokenFile);
	if (!authToken) {
		log.error("No auth token, exiting");
		process.exit(2);
	}

	config.load();

	// Restore persisted history (non-fatal if missing/corrupt) and start the
	// periodic writer so the long-term tiers survive restarts.
	historyStore.loadInto(history);
	const histCfg = () => config.get().history || {};
	const stopHistoryWriter = historyStore.startPeriodicWriter(history, {
		intervalMs: (histCfg().persistIntervalSec || 300) * 1000,
		opts: { includeRawWindowMs: (histCfg().rawWindowSec || 0) * 1000 },
	});

	const hcu = new HcuClient({ pluginId, host: hcuHost, authToken, friendlyName: PLUGIN_FRIENDLY });
	const poller = new Poller(config.get());
	let lastDevices = [];

	// Notification subsystem: passive subscriptions to the poller/HCU.
	notifications.init(config.get);
	notifications.attach({ poller, hcu });

	// Header version-badge check (client-facing "newer on GitHub").
	const stopUpdateCheck = updateCheck.start({
		currentVersion: PKG_VERSION,
		notify: (s) => {
			notifications.notify(
				"plugin-update",
				"info",
				"Update verfügbar",
				`Version ${s.latest} ist verfügbar (installiert: ${PKG_VERSION}). ${s.releaseUrl}`,
				{ latest: s.latest, current: PKG_VERSION, url: s.releaseUrl }
			);
		},
	});

	// OTA update manager (stable/experimental channels, install + restart).
	const ota = new OtaManager({
		getConfig: () => config.get(),
		dataDir: DATA_DIR,
		coreVersion: CORE_VERSION,
		requestRestart: () => { void gracefulExit(0); },
		log: (lvl, msg) => (typeof log[lvl] === "function" ? log[lvl](msg) : log.info(msg)),
	});
	ota.start();

	// Anonymous usage statistics (on by default, off-switch + preview in the UI).
	// Sends only pseudonymous technical metadata — never PII/serial/config.
	const callHome = new CallHome({
		dataDir: DATA_DIR,
		getConfig: () => config.get().analytics || {},
		buildMeta: () => ({
			coreVersion: CORE_VERSION,
			otaVersion: RUNNING_VERSION,
			buildId: RUNNING_VERSION,
			arch: process.arch,
			lang: "de",
		}),
		logger: (lvl, msg) => (typeof log[lvl] === "function" ? log[lvl](msg) : log.info(msg)),
	});
	callHome.start();

	// Emit an "update" event once when the running version changed since the
	// last boot (e.g. after an OTA update). Best-effort, non-blocking.
	(async () => {
		try {
			const vFile = path.join(DATA_DIR, ".plugin-version");
			let prev = null;
			try { prev = (await fsp.readFile(vFile, "utf8")).trim(); } catch { /* first boot */ }
			try { await fsp.mkdir(DATA_DIR, { recursive: true }); await fsp.writeFile(vFile, `${RUNNING_VERSION}\n`, "utf8"); } catch { /* ignore */ }
			if (prev && prev !== RUNNING_VERSION) {
				setTimeout(() => { callHome.reportUpdate().catch(() => undefined); }, 90000);
			}
		} catch { /* ignore */ }
	})();

	const lastSentFeatures = new Map();

	function recomputeReadiness() {
		if (!config.isReady()) return "CONFIG_REQUIRED";
		const snap = poller.getSnapshot();
		if (!snap.connected && !snap.lastUpdate) return "CONFIG_REQUIRED";
		return "READY";
	}

	function publishStatusEvents({ force = false } = {}) {
		if (!hcu.connected) return;
		const snap = poller.getSnapshot();
		const devices = buildDevices(config.get(), snap);
		lastDevices = devices;
		config.get()._lastSn = snap.static?.sn;

		const liveSn = snap.static?.sn;
		const cfg = config.get();
		if (liveSn && !cfg.persistedSn) {
			log.info(`Persisting inverter SN ${liveSn} for stable device IDs`);
			config.save({ persistedSn: liveSn });
		}

		const included = hcu.includedDeviceIds;
		for (const d of devices) {
			if (included.size && !included.has(d.deviceId)) continue;
			const key = JSON.stringify(d.features);
			if (!force && lastSentFeatures.get(d.deviceId) === key) continue;
			lastSentFeatures.set(d.deviceId, key);
			hcu.send(M.statusEvent(pluginId, d.deviceId, d.features));
		}
	}

	// Wire HCU events ───────────────────────────────────────────
	hcu.on("open", () => { hcu.sendPluginState(recomputeReadiness()); });
	hcu.on("pluginStateRequest", (msg) => { hcu.respondPluginState(msg.id, recomputeReadiness()); });
	hcu.on("discoverRequest", (msg) => {
		const devices = buildDevices(config.get(), poller.getSnapshot());
		lastDevices = devices;
		hcu.send(M.discoverResponse(pluginId, devices, msg.id));
	});
	hcu.on("statusRequest", (msg) => {
		const devices = buildDevices(config.get(), poller.getSnapshot());
		lastDevices = devices;
		const wantIds = new Set(msg.body?.deviceIds || []);
		const filtered = wantIds.size ? devices.filter((d) => wantIds.has(d.deviceId)) : devices;
		hcu.send(M.statusResponse(pluginId, filtered, msg.id));
	});
	hcu.on("controlRequest", async (msg) => {
		const { deviceId, features } = msg.body || {};
		const result = await handleControl(poller.getModbus(), config.get(), deviceId, features || []);
		hcu.send(M.controlResponse(pluginId, deviceId, result.success, result.error, msg.id));
		setTimeout(() => publishStatusEvents({ force: true }), 1500);
	});
	hcu.on("configTemplateRequest", (msg) => {
		const lang = msg.body?.languageCode || "de";
		hcu.send(M.configTemplateResponse(pluginId, cfgTpl.build(config.get(), lang), msg.id));
	});
	hcu.on("configUpdateRequest", async (msg) => {
		try {
			const next = cfgTpl.applyUpdate(config.get(), msg.body?.properties || {});
			config.save(next);
			const softUpdated = poller.updateConfig(config.get());
			if (!softUpdated) {
				log.info("Modbus connection settings changed — restarting poller");
				await poller.restart(config.get());
			}
			dashboard.maybeRestart(config.get());
			hcu.send(M.configUpdateResponse(pluginId, "APPLIED", config.isReady() ? "Konfiguration übernommen." : "Konfiguration gespeichert. Wechselrichter-Adresse fehlt.", msg.id));
			hcu.sendPluginState(recomputeReadiness());
		} catch (e) {
			log.error("Config update failed:", e);
			hcu.send(M.configUpdateResponse(pluginId, "FAILED", e.message, msg.id));
		}
	});
	hcu.on("inclusion", () => publishStatusEvents({ force: true }));

	// Wire poller events ───────────────────────────────────────
	poller.on("snapshot", (snap) => {
		history.pushSnapshot(snap);
		publishStatusEvents();
	});

	// Local debug dashboard ────────────────────────────────────
	const dashboard = (() => {
		let server = null;
		let activePort = null;

		function start(c) {
			if (!c.dashboardEnabled) return;
			const app = buildServer({
				getSnapshot: () => poller.getSnapshot(),
				getModbus: () => poller.getModbus(),
				getConfig: () => config.get(),
				saveConfig: async (patch) => {
					const clean = { ...patch };
					for (const k of ["cloudPassword", "adminPassword"]) {
						if (clean[k] === "•••") delete clean[k];
					}
					if (clean.notifications && clean.notifications.telegram && clean.notifications.telegram.botToken === "•••") {
						clean.notifications = { ...clean.notifications, telegram: { ...clean.notifications.telegram } };
						delete clean.notifications.telegram.botToken;
					}
					const next = config.save(clean);
					const softUpdated = poller.updateConfig(next);
					if (!softUpdated) {
						log.info("Modbus connection settings changed via dashboard — restarting poller");
						await poller.restart(next);
					}
					return next;
				},
				restoreConfig: async (doc) => {
					const next = config.restore(doc);
					const softUpdated = poller.updateConfig(next);
					if (!softUpdated) {
						log.info("Modbus connection settings changed via config restore — restarting poller");
						await poller.restart(next);
					}
					return next;
				},
				scheduleReset: config.scheduleReset,
				clearPersistedSn: config.clearPersistedSn,
				getHcuStatus: () => ({ connected: hcu.connected, includedDevices: hcu.includedDeviceIds.size, pluginId, host: hcuHost }),
				getDevices: () => lastDevices,
				notifications,
				ota,
				callHome,
			});
			server = app.listen(c.dashboardPort, "0.0.0.0", () => {
				activePort = c.dashboardPort;
				log.info(`Dashboard listening on :${c.dashboardPort}`);
			});
			// Dashboard start must be non-fatal (a bind error must not kill the plugin).
			if (server && typeof server.on === "function") {
				server.on("error", (e) => log.error("Dashboard server error (non-fatal):", e.message));
			}
		}

		function stop() {
			return new Promise((res) => {
				if (!server) return res();
				server.close(() => { server = null; activePort = null; res(); });
			});
		}

		async function maybeRestart(c) {
			const want = c.dashboardEnabled;
			const portChanged = c.dashboardPort !== activePort;
			if (server && (!want || portChanged)) await stop();
			if (want && !server) start(c);
		}

		return { start, stop, maybeRestart };
	})();

	let exiting = false;
	async function gracefulExit(code) {
		if (exiting) return;
		exiting = true;
		try {
			historyStore.persist(history, { includeRawWindowMs: (histCfg().rawWindowSec || 0) * 1000 });
			stopHistoryWriter();
			stopUpdateCheck();
			ota.stop();
			callHome.stop();
		} catch (e) {
			log.error("Shutdown cleanup failed:", e.message);
		}
		poller.stop();
		await dashboard.stop();
		process.exit(code);
	}

	process.on("SIGTERM", () => { log.info("SIGTERM received, shutting down"); void gracefulExit(0); });
	process.on("SIGINT", () => { log.info("SIGINT received, shutting down"); void gracefulExit(0); });

	// Boot ───────────────────────────────────────────────────────
	await poller.start();
	dashboard.start(config.get());
	hcu.connect();

	// Tell the loader this build booted cleanly (resets the crash-loop counter).
	if (typeof globalThis.__otaMarkHealthy === "function") {
		try { globalThis.__otaMarkHealthy(); } catch { /* ignore */ }
	}
}

// Global robustness: never let a stray rejection/exception kill the process.
process.on("unhandledRejection", (e) => log.error("UnhandledRejection:", e));
process.on("uncaughtException", (e) => log.error("UncaughtException:", e));

module.exports = { main };

if (require.main === module) {
	main().catch((e) => { log.error("Fatal boot error:", e && e.message ? e.message : e); process.exit(1); });
}
