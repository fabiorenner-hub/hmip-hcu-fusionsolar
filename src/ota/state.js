"use strict";

// Persistent OTA state under /data/ota/state.json. Atomic writes, defensive
// reads (a missing/corrupt file yields sane defaults so boot never blocks).

const fs = require("fs");
const path = require("path");

const DEFAULT = { activeVersion: null, bootAttempts: 0, lastGoodAt: null, quarantined: [] };

function stateFile(dataDir) {
	return path.join(dataDir, "ota", "state.json");
}

function readState(dataDir) {
	try {
		const o = JSON.parse(fs.readFileSync(stateFile(dataDir), "utf8"));
		return {
			activeVersion: typeof o.activeVersion === "string" ? o.activeVersion : null,
			bootAttempts: Number.isInteger(o.bootAttempts) && o.bootAttempts >= 0 ? o.bootAttempts : 0,
			lastGoodAt: typeof o.lastGoodAt === "number" ? o.lastGoodAt : null,
			quarantined: Array.isArray(o.quarantined) ? o.quarantined.filter((x) => typeof x === "string") : [],
		};
	} catch {
		return { ...DEFAULT, quarantined: [] };
	}
}

function writeState(dataDir, state) {
	const dir = path.join(dataDir, "ota");
	const file = stateFile(dataDir);
	const tmp = `${file}.tmp`;
	try {
		fs.mkdirSync(dir, { recursive: true });
		const fd = fs.openSync(tmp, "w");
		try {
			fs.writeSync(fd, JSON.stringify(state));
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(tmp, file);
		return true;
	} catch {
		try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
		return false;
	}
}

module.exports = { readState, writeState, stateFile, DEFAULT };
