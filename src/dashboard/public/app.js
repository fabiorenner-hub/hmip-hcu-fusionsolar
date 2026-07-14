"use strict";

// Sun2000 / HmIP Plugin · Dashboard frontend
// No framework, no build step. Single-page with hash-routed tabs, SSE
// stream for live updates, vanilla canvas charts.

// Translations + pure i18n/theme helpers live in i18n.js (loaded first) so they
// can be unit-tested under node:test without executing DOM code.
const I18N = (typeof window !== "undefined" && window.I18N) || { de: {}, en: {} };
const TABS = [
	"overview", "live", "trend", "notifications", "inverter", "battery", "grid",
	"control", "registers", "hcu", "config", "update", "logs", "diag",
];
let lang = localStorage.getItem("lang") || "de";
const _storedTheme = localStorage.getItem("theme");
let theme = _storedTheme === "light" || _storedTheme === "dark"
	? _storedTheme
	: (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
document.documentElement.dataset.theme = theme;

const $ = (id) => document.getElementById(id);
const t = (key) => I18N[lang][key] || I18N.de[key] || key;

// ── Version badge & update check ───────────────────────────────
const GITHUB_RELEASES = "https://github.com/fabiorenner-hub/hmip-hcu-fusionsolar/releases";
let updateInfo = { version: "", latest: null, updateAvailable: false, releaseUrl: GITHUB_RELEASES };

function openReleases() {
	window.open(updateInfo.releaseUrl || GITHUB_RELEASES, "_blank", "noopener");
}

function renderVersionBadge() {
	const b = $("versionBadge");
	if (!b) return;
	if (!updateInfo.version) { b.hidden = true; return; }
	b.hidden = false;
	b.textContent = updateInfo.updateAvailable ? `v${updateInfo.version} ↑` : `v${updateInfo.version}`;
	b.classList.toggle("update", updateInfo.updateAvailable);
	b.title = updateInfo.updateAvailable
		? `${t("update.available")}: v${updateInfo.latest} — ${t("update.install")}`
		: t("update.current");
}

// The tab bar gets an extra "Update installieren" link only while an update is
// available; it opens the GitHub release directly (not an in-app section).
function renderUpdateMenu() {
	const bar = $("tabBar");
	if (!bar) return;
	let item = $("tabUpdate");
	if (updateInfo.updateAvailable) {
		if (!item) {
			item = document.createElement("a");
			item.id = "tabUpdate";
			item.className = "tabUpdate";
			item.target = "_blank";
			item.rel = "noopener";
			bar.appendChild(item);
		}
		item.href = updateInfo.releaseUrl || GITHUB_RELEASES;
		item.textContent = "⬇ " + t("update.install");
	} else if (item) {
		item.remove();
	}
}

async function refreshVersion() {
	try {
		const d = await fetch("/api/version").then((r) => r.json());
		updateInfo = {
			version: d.version || "",
			latest: d.latest || null,
			updateAvailable: !!d.updateAvailable,
			releaseUrl: d.releaseUrl || GITHUB_RELEASES,
		};
		const el = $("footVersion");
		if (el && d.version) el.textContent = `hmip-fusionsolar · lokal · v${d.version}`;
		renderVersionBadge();
		renderUpdateMenu();
	} catch {
		/* version is non-critical */
	}
}

// ── OTA updates tab ────────────────────────────────────────────
let otaWired = false;
async function loadOta() {
	await refreshOta();
	if (otaWired) return;
	otaWired = true;
	$("otaCheck")?.addEventListener("click", async () => {
		$("otaStatusMsg").textContent = "Prüfe …";
		try {
			const s = await fetch("/api/ota/check", { method: "POST", headers: authHeaders() }).then((r) => r.json());
			if (s && !s.error) { renderOta(s); $("otaStatusMsg").textContent = s.updateAvailable ? "" : "Aktuell."; }
			else $("otaStatusMsg").textContent = "Prüfung fehlgeschlagen.";
		} catch {
			$("otaStatusMsg").textContent = "Prüfung fehlgeschlagen.";
		}
	});
	$("otaInstall")?.addEventListener("click", installOta);
	$("otaMode")?.addEventListener("change", saveOtaConfig);
	$("otaChannel")?.addEventListener("change", saveOtaConfig);
	$("anaSave")?.addEventListener("click", saveAnalytics);
	loadAnalytics();
}

async function refreshOta() {
	try {
		const s = await fetch("/api/ota/status").then((r) => r.json());
		if (s && !s.error) renderOta(s);
	} catch {
		/* OTA is non-critical */
	}
}

function renderOta(s) {
	if (otaInstalling) return; // don't disturb the in-progress install UI
	dl("otaVersions", [
		["Installiert (Kern)", "v" + s.coreVersion],
		["Laufend (OTA)", s.otaActive ? "v" + s.otaVersion : "—"],
		[`Neueste (${s.channel === "experimental" ? "exp" : "stable"})`, s.latest ? "v" + s.latest : "—"],
	]);
	if ($("otaMode")) $("otaMode").value = s.mode;
	if ($("otaChannel")) $("otaChannel").value = s.channel;
	if ($("otaExpHint")) $("otaExpHint").hidden = s.channel !== "experimental";
	const inst = $("otaInstall");
	const core = $("otaCoreLink");
	if (inst) inst.hidden = !(s.updateAvailable && !s.requiresCore);
	if (core) {
		core.hidden = !(s.updateAvailable && s.requiresCore);
		if (!core.hidden) core.href = s.releaseUrl || GITHUB_RELEASES;
	}
	if (s.lastError && $("otaStatusMsg") && !$("otaStatusMsg").textContent) {
		$("otaStatusMsg").textContent = "Hinweis: " + s.lastError;
	}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let otaInstalling = false;

// Drive the progress UI. step: install|restart|done|error.
function setOtaProgress(step, msg, pct, indeterminate) {
	const wrap = $("otaProgress");
	if (!wrap) return;
	wrap.hidden = false;
	wrap.dataset.state = step;
	const bar = $("otaBar");
	if (bar) {
		bar.style.width = Math.max(0, Math.min(100, pct || 0)) + "%";
		bar.classList.toggle("indeterminate", !!indeterminate);
	}
	const lbl = $("otaProgressMsg");
	if (lbl) lbl.textContent = msg || "";
	// Highlight steps.
	const order = { install: 0, restart: 1, done: 2, error: 1 };
	const active = order[step] ?? 0;
	document.querySelectorAll("#otaSteps .otaStep").forEach((el) => {
		const idx = { install: 0, restart: 1, done: 2 }[el.dataset.step];
		el.classList.toggle("active", idx === active && step !== "error");
		el.classList.toggle("done", idx < active || step === "done");
		el.classList.toggle("error", step === "error" && idx === 1);
	});
}

// Poll /api/version until the plugin has restarted onto the new build, then
// reload. Robust against the install response never arriving (the server may
// exit mid-request) and against briefly catching the old server before it goes
// down (we require either an observed downtime or a changed version).
async function waitForRestart(beforeVersion) {
	let elapsed = 0;
	let sawDown = false;
	const step = 1500;
	const maxWait = 150000;
	while (elapsed < maxWait) {
		await sleep(step);
		elapsed += step;
		setOtaProgress("restart", "Plugin startet neu …", 55 + (elapsed / maxWait) * 40, true);
		let d = null;
		try {
			const r = await fetch("/api/version", { cache: "no-store" });
			d = r.ok ? await r.json() : null;
		} catch {
			d = null;
		}
		if (!d || !d.version) { sawDown = true; continue; }
		if (sawDown || d.version !== beforeVersion) {
			setOtaProgress("done", `Fertig – Version ${d.version}. Seite wird neu geladen …`, 100, false);
			await sleep(1300);
			location.reload();
			return;
		}
		// Server still up on the old version — it hasn't restarted yet.
	}
	setOtaProgress("error", "Neustart dauert länger als erwartet — bitte Seite manuell neu laden.", 95, false);
	otaInstalling = false;
}

function setOtaControlsDisabled(on) {
	for (const id of ["otaInstall", "otaCheck", "otaMode", "otaChannel"]) {
		const el = $(id);
		if (el) el.disabled = on;
	}
}

async function installOta() {
	if (otaInstalling) return; // guard against double-clicks
	if (!(await ensureAdmin())) return;
	otaInstalling = true;
	setOtaControlsDisabled(true);
	$("otaStatusMsg").textContent = "";
	const beforeVersion = updateInfo.version || "";
	setOtaProgress("install", "Update wird heruntergeladen und installiert …", 30, true);
	try {
		// The server restarts right after installing, so this request may
		// resolve with {ok:true}, or fail mid-flight — both mean "installed".
		const r = await fetch("/api/ota/install", { method: "POST", headers: authHeaders() })
			.then((x) => x.json())
			.catch(() => ({ ok: true, _restarting: true }));
		if (r && r.ok === false) {
			// A genuine refusal (already-current / requires-core / verify-failed).
			setOtaProgress("error", "Update nicht möglich: " + (r.reason || (r.error && r.error.message) || "unbekannt"), 0, false);
			setOtaControlsDisabled(false);
			otaInstalling = false;
			return;
		}
		setOtaProgress("restart", "Installiert – Plugin startet neu …", 55, true);
		await waitForRestart(beforeVersion);
	} catch {
		setOtaProgress("restart", "Plugin startet neu …", 55, true);
		await waitForRestart(beforeVersion);
	}
}

async function saveOtaConfig() {
	if (!(await ensureAdmin())) { refreshOta(); return; }
	const updates = { mode: $("otaMode").value, channel: $("otaChannel").value };
	try {
		await writeJSON("/api/config", { updates });
		$("otaStatusMsg").textContent = "Gespeichert.";
		refreshOta();
	} catch {
		$("otaStatusMsg").textContent = "Speichern fehlgeschlagen.";
	}
}

async function loadAnalytics() {
	try {
		const cfg = await fetch("/api/config").then((r) => r.json());
		const a = cfg.analytics || {};
		if ($("anaEnabled")) $("anaEnabled").checked = !!a.enabled;
		if ($("anaEndpoint")) $("anaEndpoint").value = a.endpoint || "";
	} catch {
		/* ignore */
	}
	try {
		const p = await fetch("/api/analytics/preview").then((r) => r.json());
		if ($("anaPreview")) $("anaPreview").textContent = JSON.stringify(p, null, 2);
	} catch {
		/* ignore */
	}
}

async function saveAnalytics() {
	if (!(await ensureAdmin())) return;
	const analytics = { enabled: $("anaEnabled").checked, endpoint: $("anaEndpoint").value.trim() };
	try {
		await writeJSON("/api/config", { analytics });
		$("anaStatus").textContent = "Gespeichert.";
		loadAnalytics();
	} catch (e) {
		$("anaStatus").textContent = "Fehler: " + (e.message || "");
	}
}

const fmt = {
	w: (v) => {
		if (v == null) return "–";
		const a = Math.abs(v);
		if (a >= 1000) return `${(v / 1000).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kW`;
		return `${Math.round(v).toLocaleString("de-DE")} W`;
	},
	kwh: (v) => v == null ? "–" : `${(+v).toFixed(2)} kWh`,
	pct: (v) => v == null ? "–" : `${(+v).toFixed(1)} %`,
	v: (v) => v == null ? "–" : `${(+v).toFixed(1)} V`,
	a: (v) => v == null ? "–" : `${(+v).toFixed(2)} A`,
	hz: (v) => v == null ? "–" : `${(+v).toFixed(2)} Hz`,
	deg: (v) => v == null ? "–" : `${(+v).toFixed(1)} °C`,
	rel: (ms) => ms == null ? "–" : `${Math.round((Date.now() - ms) / 1000)} s`,
};

let state = { snapshot: null, devices: [], hcu: {}, config: {}, stats: {} };
let registerMeta = null;
let history = null;
let charts = {};
let logsRaw = [];

// Admin/access state. The dashboard is LAN-gated server-side; write actions
// additionally require an admin session (token in sessionStorage).
let adminToken = sessionStorage.getItem("adminToken") || "";
let accessState = { lan: true, adminProtected: false, adminAuthenticated: false };

function authHeaders(base) {
	const h = Object.assign({}, base || {});
	if (adminToken) h["X-Admin-Token"] = adminToken;
	return h;
}

async function writeJSON(url, body) {
	const r = await fetch(url, {
		method: "POST",
		headers: authHeaders({ "Content-Type": "application/json" }),
		body: JSON.stringify(body || {}),
	});
	if (r.status === 401) {
		setAdmin(false);
		throw new Error("Admin-Modus erforderlich");
	}
	return r.json();
}

function setAdmin(on) {
	accessState.adminAuthenticated = on;
	if (!on) {
		adminToken = "";
		sessionStorage.removeItem("adminToken");
	}
	applyAccessUI();
}

function applyAccessUI() {
	const btn = $("adminToggle");
	if (btn) {
		btn.textContent = accessState.adminAuthenticated ? "🔓" : "🔒";
		btn.title = accessState.adminAuthenticated
			? "Admin aktiv – klicken zum Abmelden"
			: accessState.adminProtected
			? "Admin-Login (Passwort erforderlich)"
			: "Admin-Modus aktivieren (kein Passwort gesetzt)";
		btn.classList.toggle("active", accessState.adminAuthenticated);
	}
	document.body.classList.toggle("admin", accessState.adminAuthenticated);

	// Admin card in the Config tab (visible login surface).
	const status = $("adminStatus");
	const loginRow = $("adminLoginRow");
	const logoutRow = $("adminLogoutRow");
	if (status) {
		status.textContent = accessState.adminAuthenticated
			? "Aktiv – Schreibzugriff freigeschaltet."
			: accessState.adminProtected
			? "Gesperrt. Passwort eingeben, um Schreibzugriff freizuschalten."
			: "Gesperrt. Kein Passwort gesetzt – mit „Anmelden\" aktivieren (Schutz nur gegen versehentliche Änderungen). Für echten Schutz unten ein Admin-Passwort setzen.";
	}
	if (loginRow) loginRow.style.display = accessState.adminAuthenticated ? "none" : "flex";
	if (logoutRow) logoutRow.style.display = accessState.adminAuthenticated ? "flex" : "none";
}

async function refreshAccess() {
	try {
		const a = await fetch("/api/access", { headers: authHeaders() }).then((r) => r.json());
		accessState.lan = !!a.lan;
		accessState.adminProtected = !!a.adminProtected;
		accessState.adminAuthenticated = !!a.adminAuthenticated;
		if (!a.adminAuthenticated && adminToken) {
			adminToken = "";
			sessionStorage.removeItem("adminToken");
		}
		applyAccessUI();
	} catch {
		/* ignore */
	}
}

// Attempt a login with the given password. Returns {ok} or {ok:false,status}.
async function adminLogin(password) {
	try {
		const r = await fetch("/api/admin/login", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ password: password || "" }),
		});
		if (r.ok) {
			const d = await r.json();
			adminToken = d.token;
			sessionStorage.setItem("adminToken", adminToken);
			accessState.adminAuthenticated = true;
			accessState.adminProtected = !!d.protected;
			applyAccessUI();
			return { ok: true };
		}
		const e = await r.json().catch(() => ({}));
		// Server told us a password is required → reflect that in the UI.
		if (r.status === 403) accessState.adminProtected = true;
		applyAccessUI();
		return { ok: false, status: r.status, error: e.error };
	} catch (e) {
		return { ok: false, error: e.message };
	}
}

// Ensure an admin session before a write. First tries a password-less login
// (works when no password is set); if the server rejects it, prompts for the
// password and retries. This is robust even if the cached adminProtected flag
// is stale, so there is always a way to enter the password.
async function ensureAdmin() {
	if (accessState.adminAuthenticated) return true;
	let res = await adminLogin("");
	let tries = 0;
	while (!res.ok && res.status === 403 && tries < 3) {
		tries += 1;
		const pw = prompt("Admin-Passwort:");
		if (pw === null) return false;
		res = await adminLogin(pw);
		if (!res.ok && res.status === 403) alert("Falsches Passwort.");
	}
	if (!res.ok) {
		if (res.status !== 403) alert("Login fehlgeschlagen: " + (res.error || res.status || "unbekannt"));
		return false;
	}
	return true;
}

async function adminLogout() {
	try { await fetch("/api/admin/logout", { method: "POST", headers: authHeaders() }); } catch { /* ignore */ }
	setAdmin(false);
}

// ── Layout ─────────────────────────────────────────────────────
function buildTabs() {
	const bar = $("tabBar");
	bar.innerHTML = TABS.map((id) => {
		const badge = id === "notifications" ? `<span class="tabBadge" id="notifBadge" hidden>0</span>` : "";
		return `<button data-tab="${id}">${t("tab." + id)}${badge}</button>`;
	}).join("");
	bar.querySelectorAll("button").forEach((b) => {
		b.addEventListener("click", () => activateTab(b.dataset.tab));
	});
	renderUpdateMenu();
	const initial = location.hash.replace("#", "") || "overview";
	activateTab(TABS.includes(initial) ? initial : "overview");
}

function activateTab(name) {
	location.hash = name;
	document.querySelectorAll("#tabBar button").forEach((b) =>
		b.classList.toggle("active", b.dataset.tab === name)
	);
	document.querySelectorAll(".tab").forEach((s) =>
		s.classList.toggle("active", s.id === "tab-" + name)
	);
	if (name === "logs") refreshLogs();
	if (name === "registers" && !registerMeta) loadRegisters();
	if (name === "config" && !$("configForm").children.length) loadConfig();
	if (name === "live" || name === "battery" || name === "grid") refreshHistory();
	if (name === "trend") refreshTrend();
	if (name === "notifications") loadNotifications();
	if (name === "overview") refreshSparklines();
	if (name === "hcu") refreshHcuMessages();
	if (name === "diag") refreshDiag();
	if (name === "update") loadOta();
}
window.addEventListener("hashchange", () => {
	const n = location.hash.replace("#", "");
	if (TABS.includes(n)) activateTab(n);
});

// ── Theme & language ───────────────────────────────────────────
$("versionBadge").addEventListener("click", openReleases);
$("themeToggle").addEventListener("click", () => {
	theme = theme === "dark" ? "light" : "dark";
	document.documentElement.dataset.theme = theme;
	localStorage.setItem("theme", theme);
});
$("langSelect").value = lang;
$("langSelect").addEventListener("change", (e) => {
	lang = e.target.value;
	localStorage.setItem("lang", lang);
	document.documentElement.lang = lang;
	buildTabs();
	render();
});

// ── Server-Sent Events ─────────────────────────────────────────
function openStream() {
	const es = new EventSource("/api/stream");
	es.addEventListener("snapshot", (e) => {
		try {
			const data = JSON.parse(e.data);
			state = { ...state, ...data };
			render();
		} catch (err) {
			console.warn("Bad SSE payload", err);
		}
	});
	es.addEventListener("error", () => {
		setConn("bad", "Stream getrennt");
	});
}

// ── Header / status pill ───────────────────────────────────────
function setConn(state, text, sub) {
	const dot = $("connDot");
	// state: "good" | "warn" | "bad"
	dot.className = "dot " + state;
	$("connText").textContent = text;
	if (sub !== undefined) $("lastUpdate").textContent = sub;
}

// ── Render entry point ─────────────────────────────────────────
function render() {
	const s = state.snapshot || {};
	const v = s.values || {};
	const stat = state.stats || {};
	document.body.classList.remove("loading");
	renderNotifBadge(state.unread || 0);

	// Connection pill: green = reads OK, amber = link up but inverter asleep
	// (standby/night), red = link down.
	if (s.connected) {
		setConn("good", `Modbus · ${s.static?.model || "Sun2000"}`, s.lastUpdate ? `· vor ${fmt.rel(s.lastUpdate)}` : "");
	} else if (s.standby) {
		setConn("warn", "Wechselrichter im Standby", s.lastUpdate ? `· vor ${fmt.rel(s.lastUpdate)}` : "");
	} else {
		setConn("bad", "Modbus getrennt", s.lastUpdate ? `· vor ${fmt.rel(s.lastUpdate)}` : "");
	}

	// Overview KPIs
	$("kpiPv").textContent = fmt.w(v.inputPower);
	$("kpiPvDay").textContent = `heute ${fmt.kwh(v.dailyYield)} · gesamt ${fmt.kwh(v.totalYield)}`;
	const pvBar = clampBar(v.inputPower, s.static?.ratedPower);
	$("kpiPvBar").style.width = pvBar + "%";

	$("kpiAc").textContent = fmt.w(v.activePower);
	$("kpiInv").textContent = `${v.deviceStatusText || "–"} · ${fmt.deg(v.internalTemp)}`;

	$("kpiGrid").textContent = fmt.w(v.meterActivePower);
	$("kpiGridEnergy").textContent =
		`Bezug ${fmt.kwh(v.meterPositiveActiveEnergy)} · Einspeisung ${fmt.kwh(v.meterReverseActiveEnergy)}`;

	$("kpiBattery").textContent = fmt.pct(v.batterySoc);
	$("kpiBatteryPower").textContent = `${fmt.w(v.batteryChargeDischargePower)} · ${v.batteryRunningStatusText || "–"}`;
	$("kpiBatteryBar").style.width = (v.batterySoc || 0) + "%";

	const inv = v.activePower || 0;
	const grid = v.meterActivePower || 0;
	const house = Math.max(0, inv - grid);
	$("kpiHouse").textContent = fmt.w(house);
	$("kpiHouseSelf").textContent = stat.selfSufficiency != null
		? `Eigenverbrauch ${(stat.selfSufficiency * 100).toFixed(1)} %`
		: "Eigenverbrauch –";

	$("kpiHcu").textContent = state.hcu?.connected ? t("connected") : t("disconnected");
	$("kpiHcuDetails").textContent = `${state.hcu?.includedDevices ?? 0} Geräte · ${state.hcu?.pluginId || "–"}`;

	renderPeaks(stat);
	renderEnergyToday(stat);
	renderAutarky(stat);
	renderFlow(v, house);
	renderInverter(s);
	renderBattery(s);
	renderGrid(s);
	renderHcuPanel();
}

// ── Energie heute (from inverter counters) ────────────────────
function renderEnergyToday(stat) {
	const e = stat.energyToday || {};
	dl("energyToday", [
		["PV-Erzeugung", fmt.kwh(e.pv)],
		["Netzbezug", fmt.kwh(e.import)],
		["Einspeisung", fmt.kwh(e.export)],
		["Speicher geladen", fmt.kwh(e.battCharge)],
		["Speicher entladen", fmt.kwh(e.battDischarge)],
	]);
}

function renderAutarky(stat) {
	const arc = $("autarkyArc");
	const txt = $("autarkyText");
	if (!arc || !txt) return;
	const pct = stat.selfSufficiency != null ? Math.max(0, Math.min(100, stat.selfSufficiency * 100)) : null;
	const len = 251;
	arc.setAttribute("stroke-dashoffset", String(pct == null ? len : len - (len * pct) / 100));
	txt.textContent = pct == null ? "–" : pct.toFixed(0) + "%";
}

function clampBar(v, max) {
	if (!max || !v) return 0;
	return Math.max(0, Math.min(100, (v / max) * 100));
}

// ── KPI sparklines (6h history, fail-safe) ────────────────────
let overviewHistory = null;
async function refreshSparklines() {
	try {
		const r = await fetch("/api/history?seconds=21600").then((x) => x.json());
		overviewHistory = r.samples || [];
		drawSpark("sparkPv", "inputPower", "#4fbfa8");
		drawSpark("sparkAc", "activePower", "#60a5fa");
		drawSpark("sparkGrid", "meterActivePower", "#a78bfa");
		drawSpark("sparkHouse", "houseLoad", "#f59e0b");
	} catch {
		/* sparklines are decorative — never break the page */
	}
}

function drawSpark(id, key, color) {
	const c = $(id);
	if (!c || !overviewHistory || overviewHistory.length < 2) return;
	const dpr = window.devicePixelRatio || 1;
	const rect = c.getBoundingClientRect();
	if (!rect.width) return;
	c.width = rect.width * dpr;
	c.height = rect.height * dpr;
	const ctx = c.getContext("2d");
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	const w = rect.width;
	const h = rect.height;
	ctx.clearRect(0, 0, w, h);
	const data = overviewHistory;
	let mn = Infinity;
	let mx = -Infinity;
	for (const s of data) {
		const v = s[key];
		if (typeof v === "number") { if (v < mn) mn = v; if (v > mx) mx = v; }
	}
	if (mn === Infinity) return;
	if (mn === mx) { mn -= 1; mx += 1; }
	const n = data.length;
	ctx.beginPath();
	ctx.strokeStyle = color;
	ctx.lineWidth = 1.5;
	let started = false;
	for (let i = 0; i < n; i += 1) {
		const v = data[i][key];
		if (typeof v !== "number" || Number.isNaN(v)) { started = false; continue; }
		const x = (i / (n - 1)) * w;
		const y = h - 2 - ((v - mn) / (mx - mn)) * (h - 4);
		if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
	}
	ctx.stroke();
}

// ── Tagesspitzen ──────────────────────────────────────────────
function renderPeaks(stat) {
	const items = [
		["PV", fmt.w(stat.peakPv)],
		["Hausverbrauch", fmt.w(stat.peakHouse)],
		["Bezug", fmt.w(stat.peakImport)],
		["Einspeisung", fmt.w(stat.peakExport)],
		["Speicher laden", fmt.w(stat.peakBatteryCharge)],
		["Speicher entladen", fmt.w(stat.peakBatteryDischarge)],
		["SOC min", stat.minSoc != null ? `${stat.minSoc.toFixed(1)} %` : "–"],
		["SOC max", stat.maxSoc != null ? `${stat.maxSoc.toFixed(1)} %` : "–"],
	];
	$("peaks").innerHTML = items.map(([k, v]) =>
		`<div class="peak"><span class="muted">${k}</span><strong>${v}</strong></div>`
	).join("");
}

// ── Energy-flow SVG ───────────────────────────────────────────
function renderFlow(v, houseLoad) {
	const pv = v.inputPower || 0;
	const grid = v.meterActivePower || 0;          // + export, − import
	const battery = v.batteryChargeDischargePower || 0; // + charge, − discharge
	const flow = $("flow");

	flow.innerHTML = `
		<defs>
			<marker id="arrowH" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto">
				<path d="M0 0 L10 5 L0 10 Z" fill="var(--accent)" />
			</marker>
		</defs>
		${nodeBox(80, 50, "PV", fmt.w(pv), "var(--good)")}
		${nodeBox(360, 30, "Wechselrichter", fmt.w(v.activePower), "var(--accent)")}
		${nodeBox(640, 50, "Netz", fmt.w(grid), grid > 0 ? "var(--good)" : "var(--warn)")}
		${nodeBox(360, 200, "Haus", fmt.w(houseLoad), "var(--text)")}
		${nodeBox(640, 200, "Speicher", fmt.pct(v.batterySoc), battery > 0 ? "var(--good)" : "var(--warn)")}
		${flowLine(170, 90, 360, 90, pv > 50)}
		${flowLine(540, 90, 640, 90, true, grid > 50 ? "→" : grid < -50 ? "←" : "")}
		${flowLine(450, 130, 450, 200, houseLoad > 50)}
		${flowLine(540, 230, 640, 230, true, battery > 50 ? "→" : battery < -50 ? "←" : "")}
	`;
}
function nodeBox(x, y, label, value, color) {
	return `
		<g transform="translate(${x},${y})">
			<rect width="180" height="80" rx="10" ry="10" fill="var(--panel)" stroke="${color}" stroke-width="1.5"/>
			<text x="90" y="32" text-anchor="middle" font-size="13" fill="var(--muted)">${escape(label)}</text>
			<text x="90" y="56" text-anchor="middle" font-size="20" font-weight="600" fill="${color}">${escape(value)}</text>
		</g>
	`;
}
function flowLine(x1, y1, x2, y2, active, hint = "") {
	const cls = active ? "flow-line active" : "flow-line";
	return `
		<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${cls}" />
		${hint ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" fill="var(--accent)" font-size="14">${hint}</text>` : ""}
	`;
}

// ── Inverter tab ──────────────────────────────────────────────
function renderInverter(s) {
	if (!document.getElementById("tab-inverter").classList.contains("active") && !document.getElementById("tab-overview").classList.contains("active")) {
		// still update silently so switching is instant
	}
	const v = s.values || {};
	const st = s.static || {};
	dl("invInfo", [
		["Modell", st.model || "–"],
		["Seriennummer", st.sn || "–"],
		["Firmware", st.firmwareVersion || "–"],
		["Nennleistung", fmt.w(st.ratedPower)],
	]);
	dl("invAc", [
		["Wirkleistung", fmt.w(v.activePower)],
		["Blindleistung", v.reactivePower != null ? `${Math.round(v.reactivePower)} var` : "–"],
		["Leistungsfaktor", v.powerFactor != null ? v.powerFactor.toFixed(3) : "–"],
		["Frequenz", fmt.hz(v.gridFrequency)],
		["Wirkungsgrad", fmt.pct(v.efficiency)],
	]);
	const pv = [
		["1", v.pv1Voltage, v.pv1Current],
		["2", v.pv2Voltage, v.pv2Current],
		["3", v.pv3Voltage, v.pv3Current],
		["4", v.pv4Voltage, v.pv4Current],
	].filter((r) => (r[1] != null && r[1] !== 0) || (r[2] != null && r[2] !== 0));
	$("pvTable").querySelector("tbody").innerHTML = (pv.length ? pv : [["1", null, null]]).map(
		([n, vo, cu]) => `<tr><td>PV${n}</td><td>${fmt.v(vo)}</td><td>${fmt.a(cu)}</td><td>${fmt.w(vo != null && cu != null ? vo * cu : null)}</td></tr>`
	).join("");
	const phases = [
		["L1", v.phaseAVoltage, v.phaseACurrent],
		["L2", v.phaseBVoltage, v.phaseBCurrent],
		["L3", v.phaseCVoltage, v.phaseCCurrent],
	];
	$("phaseTable").querySelector("tbody").innerHTML = phases.map(
		([n, vo, cu]) => `<tr><td>${n}</td><td>${fmt.v(vo)}</td><td>${fmt.a(cu)}</td><td>${fmt.w(vo != null && cu != null ? vo * cu : null)}</td></tr>`
	).join("");
	dl("invYield", [
		["Heute", fmt.kwh(v.dailyYield)],
		["Gesamt", fmt.kwh(v.totalYield)],
	]);
	dl("invStatus", [
		["Status", v.deviceStatusText || "–"],
		["Innentemperatur", fmt.deg(v.internalTemp)],
		["Isolationswiderstand", v.insulationRes != null ? v.insulationRes.toFixed(2) + " MΩ" : "–"],
	]);
}

// ── Battery tab ───────────────────────────────────────────────
function renderBattery(s) {
	const v = s.values || {};
	const st = s.static || {};
	const soc = v.batterySoc;
	const arc = $("batteryArc");
	const len = 251;
	const pct = soc != null ? Math.max(0, Math.min(100, soc)) : 0;
	if (arc) arc.setAttribute("stroke-dashoffset", String(len - (len * pct) / 100));
	$("batteryText").textContent = soc != null ? soc.toFixed(1) + "%" : "–";

	dl("batMain", [
		["Zustand", v.batteryRunningStatusText || "–"],
		["Leistung", fmt.w(v.batteryChargeDischargePower)],
		["SOC", fmt.pct(soc)],
		["Bus-Spannung", fmt.v(v.batteryBusVoltage)],
		["Backup-Zeit", v.batteryBackupTime != null ? v.batteryBackupTime + " min" : "–"],
		["Nennkapazität", st.batteryRatedCapacity ? (st.batteryRatedCapacity / 1000).toFixed(2) + " kWh" : "–"],
	]);
	dl("batToday", [
		["Geladen", fmt.kwh(v.batteryDayChargeCapacity)],
		["Entladen", fmt.kwh(v.batteryDayDischargeCapacity)],
	]);
	dl("batLifetime", [
		["Geladen gesamt", fmt.kwh(v.batteryTotalCharge)],
		["Entladen gesamt", fmt.kwh(v.batteryTotalDischarge)],
	]);
}

// ── Grid tab ──────────────────────────────────────────────────
function renderGrid(s) {
	const v = s.values || {};
	dl("meterMain", [
		["Status", v.meterStatus === 1 ? "online" : v.meterStatus === 0 ? "offline" : "–"],
		["Wirkleistung", fmt.w(v.meterActivePower)],
		["Blindleistung", v.meterReactivePower != null ? Math.round(v.meterReactivePower) + " var" : "–"],
		["Leistungsfaktor", v.meterPowerFactor != null ? v.meterPowerFactor.toFixed(3) : "–"],
		["Frequenz", fmt.hz(v.meterFrequency)],
	]);
	$("meterPhases").querySelector("tbody").innerHTML = [
		["L1", v.meterPhaseAVoltage, v.meterPhaseACurrent],
		["L2", v.meterPhaseBVoltage, v.meterPhaseBCurrent],
		["L3", v.meterPhaseCVoltage, v.meterPhaseCCurrent],
	].map(([n, vo, cu]) => `<tr><td>${n}</td><td>${fmt.v(vo)}</td><td>${fmt.a(cu)}</td></tr>`).join("");
	dl("meterEnergy", [
		["Bezug heute", fmt.kwh(v.meterPositiveActiveEnergy)],
		["Einspeisung heute", fmt.kwh(v.meterReverseActiveEnergy)],
	]);
}

// ── HCU tab ───────────────────────────────────────────────────
function renderHcuPanel() {
	dl("hcuInfo", [
		["Plugin-ID", state.hcu?.pluginId || "–"],
		["HCU-Host", state.hcu?.host || "–"],
		["Verbunden", state.hcu?.connected ? "ja" : "nein"],
		["Inkludierte Geräte", state.hcu?.includedDevices ?? 0],
	]);
	const root = $("devicesList");
	const ds = state.devices || [];
	if (!ds.length) {
		root.innerHTML = '<p class="muted">Noch keine Geräte gemeldet.</p>';
	} else {
		root.innerHTML = ds.map((d) => `
			<div class="device">
				<h4>${escape(d.friendlyName)}</h4>
				<div>
					<span class="pill">${d.deviceType}</span>
					<span class="pill">${escape(d.modelType || "")}</span>
					<span class="pill">FW ${escape(d.firmwareVersion || "")}</span>
					<span class="pill mono">${escape(d.deviceId)}</span>
				</div>
				<div class="feature">${escape(JSON.stringify(d.features))}</div>
			</div>
		`).join("");
	}
}

async function refreshHcuMessages() {
	const r = await fetch("/api/hculog?n=200").then((x) => x.json());
	const types = new Set(r.messages.map((m) => m.type));
	const sel = $("hcuTypeFilter");
	const current = sel.value;
	sel.innerHTML = `<option value="">alle Typen</option>` +
		[...types].sort().map((tp) => `<option ${tp === current ? "selected" : ""}>${tp}</option>`).join("");
	const dirF = $("hcuFilter").value;
	const typeF = sel.value;
	$("hcuMessages").innerHTML = r.messages
		.filter((m) => (!dirF || m.dir === dirF) && (!typeF || m.type === typeF))
		.reverse()
		.map((m) => `
			<details class="msg ${m.dir}">
				<summary>
					<span class="dir">${m.dir === "in" ? "▼" : "▲"}</span>
					<span class="time mono">${new Date(m.t).toLocaleTimeString()}</span>
					<span class="type">${m.type}</span>
					<span class="muted mono">${m.id || ""}</span>
				</summary>
				<pre class="mono">${escape(JSON.stringify(m.body, null, 2))}</pre>
			</details>
		`).join("");
}
$("hcuFilter").addEventListener("change", refreshHcuMessages);
$("hcuTypeFilter").addEventListener("change", refreshHcuMessages);
$("hcuRefresh").addEventListener("click", refreshHcuMessages);

// ── History / charts ──────────────────────────────────────────
async function refreshHistory() {
	const sec = parseInt($("liveWindow").value, 10) || 3600;
	const r = await fetch(`/api/history?seconds=${sec}`).then((x) => x.json());
	history = r.samples;
	if (!history.length) return;
	if (!charts.power) {
		charts.power = new TimeChart($("chartPower"), { yLabel: "W", yFormat: (v) => Math.round(v) + " W", zeroLine: true });
		charts.soc = new TimeChart($("chartSoc"), { yFormat: (v) => v.toFixed(0) + " %", min: 0, max: 100 });
		charts.temp = new TimeChart($("chartTemp"), { yFormat: (v) => v.toFixed(1) + " °C" });
		charts.battery = new TimeChart($("chartBattery"), { yFormat: (v) => v.toFixed(0), zeroLine: true });
		charts.grid = new TimeChart($("chartGrid"), { yFormat: (v) => Math.round(v) + " W", zeroLine: true });
	}
	charts.power.setSeries([
		{ key: "inputPower", label: "PV", color: "#4fbfa8", area: true },
		{ key: "activePower", label: "AC", color: "#60a5fa" },
		{ key: "houseLoad", label: "Haus", color: "#f59e0b" },
		{ key: "meterActivePower", label: "Netz", color: "#a78bfa" },
		{ key: "batteryChargeDischargePower", label: "Speicher", color: "#34d399" },
	]);
	charts.power.setData(history);
	$("legendPower").innerHTML = charts.power.opts.series.map(
		(s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`
	).join("");

	charts.soc.setSeries([{ key: "batterySoc", label: "SOC", color: "#34d399", area: true }]);
	charts.soc.setData(history, { min: 0, max: 100 });

	charts.temp.setSeries([{ key: "internalTemp", label: "T", color: "#ef4444" }]);
	charts.temp.setData(history);

	charts.battery.setSeries([
		{ key: "batteryChargeDischargePower", label: "P", color: "#34d399" },
		{ key: "batterySoc", label: "SOC", color: "#60a5fa" },
	]);
	charts.battery.setData(history);

	charts.grid.setSeries([
		{ key: "meterActivePower", label: "Netz", color: "#a78bfa", area: true },
	]);
	charts.grid.setData(history);

	$("liveAge").textContent = `${history.length} Punkte · neuester ${fmt.rel(history[history.length - 1].t)}`;
}
$("liveWindow").addEventListener("change", refreshHistory);
setInterval(() => {
	if ($("liveAuto").checked && document.getElementById("tab-live").classList.contains("active")) {
		refreshHistory();
	}
}, 5000);

// ── Verlauf / Trend (long-term aggregates) ─────────────────────
async function refreshTrend() {
	let agg;
	try {
		agg = await fetch("/api/history/aggregate").then((x) => x.json());
	} catch (e) {
		$("trendHourly").innerHTML = `<p class="muted">Fehler: ${escape(e.message)}</p>`;
		return;
	}
	// Last 24 hourly buckets, energy per hour (Wh → kWh).
	const hourly = (agg.hourly || []).slice(-24);
	renderBars("trendHourly", hourly.map((b) => ({
		label: new Date(b.start).toLocaleTimeString("de-DE", { hour: "2-digit" }) + "h",
		pv: (b.energy?.pvWh || 0) / 1000,
		imp: (b.energy?.importWh || 0) / 1000,
		exp: (b.energy?.exportWh || 0) / 1000,
	})), "Noch keine Stundenwerte – sammelt sich im Lauf des Tages.");

	const daily = (agg.daily || []).slice(-30);
	renderBars("trendDaily", daily.map((d) => ({
		label: new Date(d.day).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" }),
		pv: (d.energy?.pvWh || 0) / 1000,
		imp: (d.energy?.importWh || 0) / 1000,
		exp: (d.energy?.exportWh || 0) / 1000,
	})), "Tageszusammenfassungen entstehen nach 96 h Laufzeit.");
}

// Simple CSS bar list (PV / Bezug / Einspeisung) — no canvas, robust.
function renderBars(elId, rows, emptyMsg) {
	const el = $(elId);
	if (!el) return;
	if (!rows.length) { el.innerHTML = `<p class="muted">${escape(emptyMsg || "Keine Daten")}</p>`; return; }
	const max = Math.max(0.001, ...rows.map((r) => Math.max(r.pv, r.imp, r.exp)));
	el.innerHTML = rows.map((r) => `
		<div class="trendRow">
			<span class="trendLabel mono">${escape(r.label)}</span>
			<span class="trendBars">
				<i class="tb pv" style="width:${(r.pv / max) * 100}%" title="PV ${r.pv.toFixed(2)} kWh"></i>
				<i class="tb imp" style="width:${(r.imp / max) * 100}%" title="Bezug ${r.imp.toFixed(2)} kWh"></i>
				<i class="tb exp" style="width:${(r.exp / max) * 100}%" title="Einspeisung ${r.exp.toFixed(2)} kWh"></i>
			</span>
			<span class="trendVal mono">${r.pv.toFixed(1)}</span>
		</div>
	`).join("");
}

// ── Notification Center ─────────────────────────────────────────
const SEV_ICON = { info: "ℹ️", warning: "⚠️", critical: "🚨" };
const CAT_LABEL = {
	connection: "Verbindung",
	"modbus-error": "Modbus-Fehler",
	hcu: "HCU",
	"battery-soc-low": "Batterie niedrig",
	"battery-soc-full": "Batterie voll",
	"energy-milestone": "Energie-Meilenstein",
	"power-peak": "Leistungsspitze",
	"device-status": "Gerätestatus",
	"inverter-alarm": "Wechselrichter-Alarm",
	"plugin-update": "Update",
};

function renderNotifBadge(count) {
	const b = $("notifBadge");
	if (!b) return;
	b.textContent = count > 99 ? "99+" : String(count);
	b.hidden = !count;
}

async function loadNotifications() {
	let data;
	try {
		data = await fetch("/api/notifications").then((x) => x.json());
	} catch (e) {
		$("notifList").innerHTML = `<p class="muted">Fehler: ${escape(e.message)}</p>`;
		return;
	}
	const groups = data.groups || {};
	const keys = Object.keys(groups);
	$("notifSummary").textContent = data.unread ? `${data.unread} ungelesen` : "Keine ungelesenen Meldungen";
	if (!keys.length) {
		$("notifList").innerHTML = `<p class="muted">Keine ungelesenen Meldungen.</p>`;
		return;
	}
	$("notifList").innerHTML = keys.map((cat) => {
		const items = groups[cat].map((e) => `
			<div class="notif ${e.severity}">
				<span class="notifIcon">${SEV_ICON[e.severity] || ""}</span>
				<span class="notifTime mono">${new Date(e.t).toLocaleString("de-DE")}</span>
				<span class="notifMsg"><strong>${escape(e.title || "")}</strong> ${escape(e.message || "")}</span>
				<button class="ghost notifRead" data-id="${escape(e.id)}">gelesen</button>
			</div>
		`).join("");
		return `<div class="card"><h3>${escape(CAT_LABEL[cat] || cat)} (${groups[cat].length})</h3>${items}</div>`;
	}).join("");
}

async function markNotifRead(id) {
	if (!(await ensureAdmin())) return;
	try {
		await writeJSON("/api/notifications/" + encodeURIComponent(id) + "/read", {});
		loadNotifications();
	} catch (e) {
		alert("Fehler: " + e.message);
	}
}

async function markAllNotifRead() {
	if (!(await ensureAdmin())) return;
	try {
		await writeJSON("/api/notifications/read-all", {});
		loadNotifications();
	} catch (e) {
		alert("Fehler: " + e.message);
	}
}

$("notifMarkAll")?.addEventListener("click", markAllNotifRead);
$("notifList")?.addEventListener("click", (e) => {
	const id = e.target?.dataset?.id;
	if (id) markNotifRead(id);
});
// ── History export + config backup/restore wiring ─────────────
function saveBlob(name, blob) {
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("trendExportCsv")?.addEventListener("click", () => { window.location.href = "/api/history/export.csv"; });
$("trendExportJson")?.addEventListener("click", () => { window.location.href = "/api/history/export.json"; });

$("btnCfgBackup")?.addEventListener("click", async () => {
	if (!(await ensureAdmin())) return;
	try {
		const r = await fetch("/api/config/backup", { headers: authHeaders() });
		if (!r.ok) { $("cfgBackupStatus").textContent = "Fehler: " + r.status; return; }
		saveBlob("hmip-config.json", await r.blob());
		$("cfgBackupStatus").textContent = "Backup heruntergeladen.";
	} catch (e) {
		$("cfgBackupStatus").textContent = "Fehler: " + e.message;
	}
});
$("btnCfgRestore")?.addEventListener("click", () => $("cfgRestoreFile")?.click());
$("cfgRestoreFile")?.addEventListener("change", async (e) => {
	const file = e.target.files && e.target.files[0];
	if (!file) return;
	try {
		const doc = JSON.parse(await file.text());
		if (!confirm("Konfiguration aus Datei wiederherstellen? Aktuelle Einstellungen werden überschrieben.")) return;
		if (!(await ensureAdmin())) return;
		const r = await writeJSON("/api/config/restore", doc);
		if (r && r.error) {
			$("cfgBackupStatus").textContent = "Fehler: " + r.error;
		} else {
			$("cfgBackupStatus").textContent = "Wiederhergestellt.";
			loadConfig();
			refreshAccess();
		}
	} catch (err) {
		$("cfgBackupStatus").textContent = "Fehler: " + err.message;
	} finally {
		e.target.value = "";
	}
});

async function loadRegisters() {
	registerMeta = await fetch("/api/registers").then((r) => r.json());
	renderRegTable();
}

function renderRegTable() {
	const search = $("regSearch").value.toLowerCase();
	const filt = $("regFilter").value;
	const base = $("regBase").value;
	const tbody = document.querySelector("#regTable tbody");
	tbody.innerHTML = "";
	for (const [name, def] of Object.entries(registerMeta)) {
		if (filt === "rw" && def.rw !== "rw") continue;
		if (filt === "r" && def.rw !== "r") continue;
		if (search && !name.toLowerCase().includes(search) && String(def.addr) !== search) continue;
		const tr = document.createElement("tr");
		tr.innerHTML = `
			<td class="mono">${name}</td>
			<td class="mono">${base === "hex" ? "0x" + def.addr.toString(16) : def.addr}</td>
			<td>${def.type}</td>
			<td>${def.unit || ""}</td>
			<td class="mono" id="val-${name}">…</td>
			<td>
				<button class="ghost" data-read="${name}">lesen</button>
				${def.rw === "rw" ? `<button class="ghost" data-write="${name}">schreiben</button>` : ""}
			</td>`;
		tbody.appendChild(tr);
	}
}
["regSearch", "regFilter", "regBase"].forEach((id) => $(id).addEventListener("input", () => registerMeta && renderRegTable()));
document.querySelector("#regTable tbody").addEventListener("click", async (e) => {
	const r = e.target.dataset.read;
	const w = e.target.dataset.write;
	if (r) {
		const out = await fetch("/api/registers/" + r).then((x) => x.json());
		document.getElementById("val-" + r).textContent = out.error ? "ERR " + out.error : String(out.value);
	}
	if (w) {
		const v = prompt(`Wert für ${w}?`);
		if (v === null) return;
		const num = Number(v);
		if (Number.isNaN(num)) return alert("Ungültige Zahl");
		if (!confirm(`Wirklich ${w} auf ${num} setzen?`)) return;
		if (!(await ensureAdmin())) return;
		try {
			const out = await writeJSON("/api/registers/" + w, { value: num });
			alert(out.ok ? "OK" : "Fehler: " + out.error);
		} catch (e) {
			alert("Fehler: " + e.message);
		}
	}
});
$("regReadAll").addEventListener("click", async () => {
	for (const name of Object.keys(registerMeta)) {
		try {
			const out = await fetch("/api/registers/" + name).then((x) => x.json());
			const cell = document.getElementById("val-" + name);
			if (cell) cell.textContent = out.error ? "ERR" : String(out.value);
		} catch {}
	}
});
$("regExport").addEventListener("click", async () => {
	const lines = ["name,addr,type,unit,value"];
	for (const [name, def] of Object.entries(registerMeta)) {
		const cell = document.getElementById("val-" + name);
		const v = cell ? cell.textContent : "";
		lines.push(`${name},${def.addr},${def.type},${def.unit || ""},"${v}"`);
	}
	downloadText("registers.csv", lines.join("\n"));
});

$("rawRead").addEventListener("click", async () => {
	const a = $("rawAddr").value, l = $("rawLen").value || 2;
	if (!a) return;
	const r = await fetch(`/api/raw/${a}/${l}`).then((x) => x.json());
	$("rawResult").textContent = r.error ? "ERR " + r.error : `[${r.words.join(", ")}]  hex=[${r.hex.join(", ")}]`;
});
$("scanRun").addEventListener("click", runScan);
$("scanCsv").addEventListener("click", () => exportScan());
let lastScan = [];
async function runScan() {
	const from = parseInt($("scanFrom").value, 10);
	const to = parseInt($("scanTo").value, 10);
	$("scanOut").textContent = "Scannt …";
	const r = await fetch(`/api/scan/${from}/${to}`).then((x) => x.json());
	if (r.error) { $("scanOut").textContent = "Fehler: " + r.error; return; }
	lastScan = r.items;
	$("scanOut").innerHTML = `<table class="zebra"><thead><tr><th>Addr</th><th>dec</th><th>hex</th></tr></thead><tbody>${
		r.items.map((it) => `<tr><td class="mono">${it.addr}</td><td class="mono">${it.raw ?? "ERR"}</td><td class="mono">${it.hex || ""}</td></tr>`).join("")
	}</tbody></table>`;
}
function exportScan() {
	if (!lastScan.length) return alert("Erst einen Scan ausführen");
	const lines = ["addr,dec,hex"];
	for (const it of lastScan) lines.push(`${it.addr},${it.raw ?? ""},${it.hex || ""}`);
	downloadText("scan.csv", lines.join("\n"));
}

// ── Control tab ───────────────────────────────────────────────
$("ctlSoc").addEventListener("input", (e) => $("ctlSocVal").textContent = e.target.value + " %");
$("ctlLimit").addEventListener("input", (e) => $("ctlLimitVal").textContent = e.target.value + " %");
document.querySelectorAll("[data-ctl]").forEach((btn) => {
	btn.addEventListener("click", async () => {
		const action = btn.dataset.ctl;
		const fromId = btn.dataset.from;
		const value = btn.dataset.val ?? (fromId ? $(fromId).value : null);
		if (!confirm(`${action} = ${value}\n\nWirklich an den Wechselrichter senden?`)) return;
		if (!(await ensureAdmin())) return;
		btn.disabled = true;
		try {
			const r = await writeJSON("/api/control/" + action, { value });
			alert(r.ok ? "OK" : "Fehler: " + (r.error || "unknown"));
		} catch (e) {
			alert("Fehler: " + e.message);
		} finally {
			btn.disabled = false;
		}
	});
});

// ── Logs tab ──────────────────────────────────────────────────
async function refreshLogs() {
	const r = await fetch("/api/logs?n=1000").then((x) => x.json());
	logsRaw = r.lines || [];
	renderLogs();
}
function renderLogs() {
	const lvl = $("logLevel").value;
	const search = $("logSearch").value.toLowerCase();
	const filtered = logsRaw.filter((l) => {
		if (lvl && !l.includes(`[${lvl}]`)) return false;
		if (search && !l.toLowerCase().includes(search)) return false;
		return true;
	});
	$("logBox").textContent = filtered.join("\n");
	$("logBox").scrollTop = $("logBox").scrollHeight;
}
["logLevel", "logSearch"].forEach((id) => $(id).addEventListener("input", renderLogs));
$("logClear").addEventListener("click", () => { logsRaw = []; renderLogs(); });
setInterval(() => { if ($("logAuto").checked && document.getElementById("tab-logs").classList.contains("active")) refreshLogs(); }, 3000);

// ── Config tab ────────────────────────────────────────────────
// Nested-path helpers for dotted config field names (e.g. notifications.telegram.chatId)
function getPath(obj, path) {
	return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function setPath(obj, path, val) {
	const keys = path.split(".");
	let o = obj;
	for (let i = 0; i < keys.length - 1; i += 1) {
		if (!o[keys[i]] || typeof o[keys[i]] !== "object") o[keys[i]] = {};
		o = o[keys[i]];
	}
	o[keys[keys.length - 1]] = val;
}

const NOTIF_CATS = [
	["connection", "Verbindung"],
	["modbus-error", "Modbus-Fehler"],
	["hcu", "HCU"],
	["battery-soc-low", "Batterie niedrig"],
	["battery-soc-full", "Batterie voll"],
	["energy-milestone", "Energie-Meilenstein"],
	["power-peak", "Leistungsspitze"],
	["device-status", "Gerätestatus"],
];

async function loadConfig() {
	const cfg = await fetch("/api/config").then((r) => r.json());
	const fields = [
		["inverterHost", "Sun2000 Host", "text", "z. B. 192.168.1.50"],
		["inverterPort", "Modbus Port", "number"],
		["inverterUnitId", "Modbus Slave-ID", "number"],
		["pollIntervalMs", "Abfrage-Intervall (ms)", "number"],
		["hasBattery", "LUNA2000 vorhanden", "checkbox"],
		["hasMeter", "DTSU666-H vorhanden", "checkbox"],
		["enableBatteryForcedCharge", "Speicher-Schalter freischalten", "checkbox"],
		["dashboardEnabled", "Dashboard aktiv", "checkbox"],
		["dashboardPort", "Dashboard-Port", "number"],
		["cloudEnabled", "Cloud-Fallback", "checkbox"],
		["cloudUser", "FusionSolar User", "text"],
		["cloudPassword", "FusionSolar Passwort", "password"],
		["cloudSubdomain", "Region", "text"],
		["adminPassword", "Admin-Passwort (Schreibzugriff)", "password", "leer = ungeschützt, nur LAN-Schutz aktiv"],
		["lanOnly", "Nur aus lokalem Netz erreichbar", "checkbox"],
		["allowedSubnets", "Erlaubte Subnetze (CIDR, kommagetrennt)", "text", "leer = alle privaten Netze; z. B. 192.168.10.0/24"],
		// ── Benachrichtigungen ──
		["notifications.telegram.enabled", "Telegram aktiv", "checkbox"],
		["notifications.telegram.botToken", "Telegram Bot-Token", "password"],
		["notifications.telegram.chatId", "Telegram Chat-ID", "text"],
		["notifications.groupingWindowSec", "Gruppierungs-Fenster (s)", "number", "verwandte Ereignisse werden gebündelt"],
		["notifications.quietHours.enabled", "Ruhezeiten aktiv", "checkbox"],
		["notifications.quietHours.start", "Ruhezeit Start (HH:MM)", "text"],
		["notifications.quietHours.end", "Ruhezeit Ende (HH:MM)", "text"],
		["notifications.rateLimit.maxPerInterval", "Max. Nachrichten/Intervall", "number"],
		["notifications.rateLimit.intervalSec", "Intervall (s)", "number"],
		["notifications.thresholds.lowSocPct", "Akku niedrig (%)", "number"],
		["notifications.thresholds.fullSocPct", "Akku voll (%)", "number"],
		["notifications.thresholds.milestoneKwh", "Energie-Meilenstein (kWh)", "number"],
		["notifications.thresholds.peakPowerW", "Leistungsspitze (W)", "number"],
	];
	for (const [key, label] of NOTIF_CATS) {
		fields.push([`notifications.categories.${key}.enabled`, `Melden: ${label}`, "checkbox"]);
		fields.push([`notifications.categories.${key}.minSeverity`, `${label} min. Stufe`, "select", null, ["info", "warning", "critical"]]);
	}
	const f = $("configForm");
	f.innerHTML = "";
	for (const [k, label, type, hint, options] of fields) {
		const wrapper = document.createElement("label");
		wrapper.innerHTML = `<span>${label}</span>${hint ? `<span class="desc">${hint}</span>` : ""}`;
		const val = k.includes(".") ? getPath(cfg, k) : cfg[k];
		let input;
		if (type === "select") {
			input = document.createElement("select");
			for (const opt of options) {
				const o = document.createElement("option");
				o.value = opt;
				o.textContent = opt;
				if (opt === val) o.selected = true;
				input.appendChild(o);
			}
		} else {
			input = document.createElement("input");
			input.type = type;
			if (type === "checkbox") input.checked = !!val;
			else input.value = val ?? "";
		}
		input.name = k;
		wrapper.appendChild(input);
		f.appendChild(wrapper);
	}
}
$("saveConfig").addEventListener("click", async () => {
	const f = $("configForm");
	const raw = {};
	[...f.querySelectorAll("input, select")].forEach((i) => {
		if (i.type === "checkbox") raw[i.name] = i.checked;
		else if (i.type === "number") raw[i.name] = i.value === "" ? null : Number(i.value);
		else raw[i.name] = i.value;
	});
	// Drop redaction placeholders so they never overwrite a stored secret.
	if (raw.cloudPassword === "" || raw.cloudPassword === "•••") delete raw.cloudPassword;
	if (raw.adminPassword === "" || raw.adminPassword === "•••") delete raw.adminPassword;
	const tok = raw["notifications.telegram.botToken"];
	if (tok === "" || tok === "•••") delete raw["notifications.telegram.botToken"];
	// Expand dotted keys into nested objects for the API.
	const data = {};
	for (const [k, v] of Object.entries(raw)) {
		if (k.includes(".")) setPath(data, k, v);
		else data[k] = v;
	}
	if (!(await ensureAdmin())) return;
	try {
		await writeJSON("/api/config", data);
		$("saveStatus").textContent = `${t("saved")} ${new Date().toLocaleTimeString()}`;
		refreshAccess();
	} catch (e) {
		$("saveStatus").textContent = "Fehler: " + e.message;
	}
});

$("btnTgTest")?.addEventListener("click", async () => {
	if (!(await ensureAdmin())) return;
	$("tgTestOut").textContent = "Sende…";
	try {
		const r = await writeJSON("/api/notifications/telegram/test", {});
		$("tgTestOut").textContent = r.delivered ? "✓ gesendet" : "✗ " + (r.reason || r.error || "fehlgeschlagen");
	} catch (e) {
		$("tgTestOut").textContent = "Fehler: " + e.message;
	}
});

document.getElementById("btnClearSn")?.addEventListener("click", async () => {
	if (!confirm("Persistierte Seriennummer löschen?\n\nBeim nächsten erfolgreichen Modbus-Read wird eine neue gesetzt. HmIP-Geräte werden mit neuen IDs angemeldet — alte können in der HmIP-App als „nicht erreichbar\" auftauchen und müssen dort entfernt werden.")) return;
	if (!(await ensureAdmin())) return;
	const btn = document.getElementById("btnClearSn");
	btn.disabled = true;
	try {
		const r = await writeJSON("/api/config/clear-sn", {});
		document.getElementById("resetStatus").textContent = r.error
			? "Fehler: " + r.error
			: `Geräte-Identität geleert um ${new Date().toLocaleTimeString()}`;
	} finally {
		btn.disabled = false;
	}
});

document.getElementById("btnFullReset")?.addEventListener("click", async () => {
	const ok1 = confirm("Komplett-Reset?\n\nLöscht ALLE Konfig-Werte (Inverter-IP, Dashboard-Port, FusionSolar-Zugang, Geräte-Identität). Plugin startet sofort neu, /data/config.json wird ersetzt.");
	if (!ok1) return;
	const ok2 = prompt('Zur Bestätigung „RESET" eingeben:') === "RESET";
	if (!ok2) {
		document.getElementById("resetStatus").textContent = "Reset abgebrochen.";
		return;
	}
	if (!(await ensureAdmin())) return;
	const btn = document.getElementById("btnFullReset");
	btn.disabled = true;
	document.getElementById("resetStatus").textContent = "Reset läuft, Plugin startet in 2 s neu …";
	try {
		await writeJSON("/api/config/reset", { confirm: "RESET" });
		// Plugin wird gleich beendet; Stream-Verbindung bricht ab.
		setTimeout(() => location.reload(), 8000);
	} catch (e) {
		document.getElementById("resetStatus").textContent = "Fehler: " + e.message;
		btn.disabled = false;
	}
});

// ── Diagnostics ───────────────────────────────────────────────
async function refreshDiag() {
	// Active inverter alarms (from the live snapshot, no fetch needed).
	const alarms = (state.snapshot && state.snapshot.alarms) || [];
	$("diagAlarms").innerHTML = alarms.length
		? alarms.map((a) => `<div class="check ${a.severity === "critical" ? "bad" : "ok"}"><span class="dot ${a.severity === "critical" ? "bad" : "warn"}"></span><strong>${escape(a.name || "")}</strong><span class="muted mono">${escape(a.code || "")}</span></div>`).join("")
		: `<p class="muted">Keine aktiven Alarme.</p>`;
	const r = await fetch("/api/diagnostics").then((x) => x.json());
	$("diagChecks").innerHTML = r.checks.map((c) => `
		<div class="check ${c.ok ? "ok" : "bad"}">
			<span class="dot ${c.ok ? "good" : "bad"}"></span>
			<strong>${c.label}</strong>
			${c.hint ? `<span class="muted">${escape(c.hint)}</span>` : ""}
		</div>
	`).join("");
	const m = r.modbus || {};
	dl("diagModbus", [
		["Verbunden", m.connected ? "ja" : "nein"],
		["Reads gesamt", m.reads ?? 0],
		["davon erfolgreich", m.readsOk ?? 0],
		["davon Timeout", m.readsTimeout ?? 0],
		["davon Sonstige Fehler", m.readsError ?? 0],
		["Writes", m.writes ?? 0],
		["Letzter Fehler", m.lastError || "–"],
	]);
	dl("diagEnv", [
		["Node", r.environment.node],
		["Plattform", r.environment.platform],
		["Uptime", r.environment.uptimeSec + " s"],
		["RSS Memory", (r.environment.rss / 1024 / 1024).toFixed(1) + " MB"],
	]);
	const stat = state.stats || {};
	dl("diagStats", [
		["History-Punkte", stat.samples ?? "–"],
		["Aufbewahrung", stat.retentionSeconds ? Math.round(stat.retentionSeconds / 60) + " min" : "–"],
		["Eigenverbrauchsanteil", stat.selfSufficiency != null ? (stat.selfSufficiency * 100).toFixed(1) + " %" : "–"],
	]);
}

document.getElementById("btnProbeTcp")?.addEventListener("click", async () => {
	$("probeOut").textContent = "TCP-Test läuft…";
	try {
		const r = await fetch("/api/probe/tcp").then((x) => x.json());
		$("probeOut").textContent = r.ok
			? `✓ TCP ${r.host}:${r.port} erreichbar in ${r.durationMs} ms`
			: `✗ TCP ${r.host}:${r.port} fehlgeschlagen: ${r.error || "unknown"} (${r.durationMs} ms)`;
	} catch (e) {
		$("probeOut").textContent = "Fehler: " + e.message;
	}
});

document.getElementById("btnProbeSlave")?.addEventListener("click", async () => {
	if (!(await ensureAdmin())) return;
	$("probeOut").textContent = "Slave-IDs werden getestet (kann ~30 s dauern)…";
	try {
		const r = await writeJSON("/api/probe/slave", {});
		const lines = r.tested.map((t) =>
			t.ok ? `  ✓ Slave ${t.unitId}: antwortet (Sample ${t.sample})`
			     : `  ✗ Slave ${t.unitId}: ${t.error}`
		);
		const ok = r.tested.filter((t) => t.ok).map((t) => t.unitId);
		$("probeOut").innerHTML = `<pre class="mono">Aktuell konfiguriert: ${r.configured}\n${lines.join("\n")}\n\n${
			ok.length ? "Antwortend: " + ok.join(", ") : "Keine Slave-ID antwortet — Wechselrichter wahrscheinlich im Nachtmodus."
		}</pre>`;
	} catch (e) {
		$("probeOut").textContent = "Fehler: " + e.message;
	}
});

// ── Helpers ───────────────────────────────────────────────────
function dl(id, rows) {
	$(id).innerHTML = rows.map(
		([k, v]) => `<dt>${escape(k)}</dt><dd>${escape(String(v ?? "–"))}</dd>`
	).join("");
}
function downloadText(name, content) {
	const a = document.createElement("a");
	a.href = "data:text/csv;charset=utf-8," + encodeURIComponent(content);
	a.download = name;
	a.click();
}
// Deliberately shadows the deprecated global escape() with an HTML escaper.
// eslint-disable-next-line no-redeclare
function escape(s) {
	return String(s).replace(/[&<>"']/g, (c) => ({
		"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
	}[c]));
}

// ── Boot ──────────────────────────────────────────────────────
document.body.classList.add("loading");
$("adminToggle")?.addEventListener("click", async () => {
	if (accessState.adminAuthenticated) await adminLogout();
	else await ensureAdmin();
});
$("adminLoginBtn")?.addEventListener("click", async () => {
	const pwEl = $("adminPw");
	const res = await adminLogin(pwEl ? pwEl.value : "");
	if (res.ok) {
		if (pwEl) pwEl.value = "";
	} else {
		alert(res.status === 403 ? "Falsches Passwort." : "Login fehlgeschlagen: " + (res.error || res.status || "unbekannt"));
	}
});
$("adminPw")?.addEventListener("keydown", (e) => { if (e.key === "Enter") $("adminLoginBtn")?.click(); });
$("adminLogoutBtn")?.addEventListener("click", () => adminLogout());
buildTabs();
openStream();
refreshAccess();
fetch("/api/snapshot").then((r) => r.json()).then((d) => { state = d; render(); });
refreshVersion();
// Re-check periodically so the badge/menu appear without a reload when the
// backend detects a newer GitHub release while the page is open.
setInterval(refreshVersion, 30 * 60 * 1000);

// Live "vor X s" ticker so the age keeps counting between snapshots.
setInterval(() => {
	const s = state.snapshot;
	if (s && s.lastUpdate) $("lastUpdate").textContent = `· vor ${fmt.rel(s.lastUpdate)}`;
}, 1000);

// Refresh overview sparklines periodically while the tab is visible.
setInterval(() => {
	if (document.getElementById("tab-overview").classList.contains("active")) refreshSparklines();
}, 30000);
