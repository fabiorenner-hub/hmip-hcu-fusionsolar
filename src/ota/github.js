"use strict";

// GitHub Releases API access for OTA. Pure parsing (`parseRelease`,
// `findOtaAssets`) is separated from the network calls so it can be tested
// without HTTP. `fetchImpl` defaults to the global fetch (Node 18+).

const { GITHUB_REPO } = require("../plugin-meta");

const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=20`;

function parseRelease(j) {
	if (j === null || typeof j !== "object") return null;
	const o = j;
	const tagName = typeof o.tag_name === "string" ? o.tag_name : null;
	if (tagName === null) return null;
	const htmlUrl = typeof o.html_url === "string" ? o.html_url : `https://github.com/${GITHUB_REPO}/releases`;
	const prerelease = o.prerelease === true;
	const assets = [];
	for (const a of Array.isArray(o.assets) ? o.assets : []) {
		const name = a && typeof a.name === "string" ? a.name : null;
		const url = a && typeof a.browser_download_url === "string" ? a.browser_download_url : null;
		if (name && url && url.startsWith("https://")) assets.push({ name, url });
	}
	return { tagName, htmlUrl, assets, prerelease };
}

async function getJson(fetchImpl, url) {
	const F = fetchImpl || globalThis.fetch;
	try {
		const r = await F(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "hcu-ota" } });
		if (!r.ok) return null;
		return await r.json();
	} catch {
		return null;
	}
}

async function fetchLatestRelease(f) {
	const j = await getJson(f, LATEST_RELEASE_API);
	return j ? parseRelease(j) : null;
}

async function fetchLatestPrerelease(f) {
	const j = await getJson(f, RELEASES_API);
	if (!Array.isArray(j)) return null;
	for (const item of j) {
		const rel = parseRelease(item);
		if (rel && rel.prerelease) return rel;
	}
	return null;
}

// Identify the OTA asset triple in a release: the manifest json, the payload
// bundle json, and an optional detached .sha256.
function findOtaAssets(rel) {
	let manifest = null;
	let bundle = null;
	let sha256 = null;
	for (const a of (rel && rel.assets) || []) {
		const n = a.name.toLowerCase();
		if (/^ota-manifest.*\.json$/.test(n)) manifest = a;
		else if (n.endsWith(".sha256")) sha256 = a;
		else if (/^.*-ota-.*\.json$/.test(n)) bundle = a;
	}
	return { manifest, bundle, sha256 };
}

module.exports = { LATEST_RELEASE_API, RELEASES_API, parseRelease, fetchLatestRelease, fetchLatestPrerelease, findOtaAssets, getJson };
