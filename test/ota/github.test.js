"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { parseRelease, findOtaAssets, fetchLatestRelease, fetchLatestPrerelease } = require("../../src/ota/github");

const rel = (tag, prerelease, assetNames) => ({
	tag_name: tag,
	html_url: `https://github.com/x/y/releases/tag/${tag}`,
	prerelease,
	assets: assetNames.map((n) => ({ name: n, browser_download_url: `https://example/${n}` })),
});

function fakeFetch(map) {
	return async (url) => {
		const body = map[url];
		if (body === undefined) return { ok: false, status: 404, json: async () => null };
		return { ok: true, status: 200, json: async () => body };
	};
}

test("parseRelease extracts tag, prerelease flag, https assets only", () => {
	const r = parseRelease({
		tag_name: "v1.2.3",
		html_url: "https://github.com/x/y/releases/tag/v1.2.3",
		prerelease: true,
		assets: [
			{ name: "a.json", browser_download_url: "https://example/a.json" },
			{ name: "insecure.json", browser_download_url: "http://example/insecure.json" },
		],
	});
	assert.strictEqual(r.tagName, "v1.2.3");
	assert.strictEqual(r.prerelease, true);
	assert.deepStrictEqual(r.assets.map((a) => a.name), ["a.json"]);
});

test("parseRelease returns null for junk", () => {
	assert.strictEqual(parseRelease(null), null);
	assert.strictEqual(parseRelease({}), null);
	assert.strictEqual(parseRelease("x"), null);
});

test("findOtaAssets classifies manifest / bundle / sha256", () => {
	const set = findOtaAssets(rel("v1.0.0", false, ["ota-manifest.json", "hmip-hcu-fusionsolar-ota-1.0.0.json", "bundle.sha256"]));
	assert.strictEqual(set.manifest.name, "ota-manifest.json");
	assert.strictEqual(set.bundle.name, "hmip-hcu-fusionsolar-ota-1.0.0.json");
	assert.strictEqual(set.sha256.name, "bundle.sha256");
});

test("fetchLatestPrerelease returns the first prerelease in the list", async () => {
	const { RELEASES_API } = require("../../src/ota/github");
	const list = [rel("v1.1.0", false, []), rel("experimental", true, ["ota-manifest-exp.json"]), rel("v1.0.0", false, [])];
	const f = fakeFetch({ [RELEASES_API]: list });
	const pre = await fetchLatestPrerelease(f);
	assert.strictEqual(pre.tagName, "experimental");
	assert.strictEqual(pre.prerelease, true);
});

test("fetchLatestRelease returns null on HTTP error", async () => {
	const f = async () => ({ ok: false, status: 500, json: async () => null });
	assert.strictEqual(await fetchLatestRelease(f), null);
});
