"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fc = require("fast-check");
const { compareSemver, isNewer, isAtLeast, isNewerWithBuild, buildTail, parseSemver } = require("../../src/ota/semver");

const ver = fc.tuple(fc.nat(30), fc.nat(30), fc.nat(30));
const s = ([a, b, c]) => `${a}.${b}.${c}`;
function cmp(a, b) {
	for (let i = 0; i < 3; i += 1) {
		if (a[i] > b[i]) return 1;
		if (a[i] < b[i]) return -1;
	}
	return 0;
}

test("parseSemver tolerates leading v and pre/build tails", () => {
	assert.deepStrictEqual(parseSemver("v1.2.3"), [1, 2, 3]);
	assert.deepStrictEqual(parseSemver("1.2.3-rc1"), [1, 2, 3]);
	assert.deepStrictEqual(parseSemver("0.7.0+exp.20260101"), [0, 7, 0]);
	assert.deepStrictEqual(parseSemver("garbage"), [0, 0, 0]);
});

test("Property: compareSemver matches numeric tuple ordering", () => {
	fc.assert(
		fc.property(ver, ver, fc.boolean(), (a, b, vprefix) => {
			const A = (vprefix ? "v" : "") + s(a);
			assert.strictEqual(compareSemver(A, s(b)), cmp(a, b));
			assert.strictEqual(isNewer(A, s(b)), cmp(a, b) === 1);
			assert.strictEqual(isAtLeast(A, s(b)), cmp(a, b) >= 0);
		}),
		{ numRuns: 200 }
	);
});

test("Property: isNewerWithBuild — same X.Y.Z compares build tail; tail beats no-tail", () => {
	fc.assert(
		fc.property(ver, fc.string(), fc.string(), (base, ta, tb) => {
			const A = ta ? `${s(base)}+${ta}` : s(base);
			const B = tb ? `${s(base)}+${tb}` : s(base);
			const expected = buildTail(A) === buildTail(B) ? false : buildTail(A) > buildTail(B);
			assert.strictEqual(isNewerWithBuild(A, B), expected);
		}),
		{ numRuns: 200 }
	);
});

test("isNewerWithBuild: experimental build is newer than the plain core version", () => {
	assert.strictEqual(isNewerWithBuild("0.7.0+exp.20260626T10", "0.7.0"), true);
	assert.strictEqual(isNewerWithBuild("0.7.0", "0.7.0+exp.20260626T10"), false);
	assert.strictEqual(isNewerWithBuild("0.8.0", "0.7.0+exp.x"), true);
	assert.strictEqual(isNewerWithBuild("0.7.0+exp.a", "0.7.0+exp.b"), false);
});
