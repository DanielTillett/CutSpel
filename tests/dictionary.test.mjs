import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import {
	ALLOWED_CHAINS,
	parseAndValidateCsv,
	generateWordsJs,
	decodeTier,
} from "../scripts/build-words.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("cutspel.csv passes full schema, uniqueness, and chain validation", () => {
	const csvText = fs.readFileSync(path.join(ROOT, "cutspel.csv"), "utf8");
	const parsed = parseAndValidateCsv(csvText);

	assert.equal(parsed.meta.basicCount, 859);
	assert.equal(parsed.meta.intermediateCount, 2949);
	assert.equal(parsed.meta.totalCount, 4290);
	assert.equal(
		parsed.meta.intermediateCount + parsed.meta.advancedOnlyCount,
		parsed.meta.totalCount
	);
	assert.ok(parsed.meta.minLen >= 2);
	assert.ok(parsed.meta.maxLen <= 20);
	assert.equal(ALLOWED_CHAINS.size, 5);
});

test("committed words.js is byte-for-byte in sync with cutspel.csv and losslessly decodes", () => {
	const csvText = fs.readFileSync(path.join(ROOT, "cutspel.csv"), "utf8");
	const parsed = parseAndValidateCsv(csvText);
	const expected = generateWordsJs(parsed);
	const actual = fs.readFileSync(path.join(ROOT, "words.js"), "utf8");

	assert.equal(actual, expected, "words.js is out of sync; run node scripts/build-words.mjs");

	const ctx = {};
	vm.runInNewContext(actual, ctx);
	assert.ok(ctx.__CUTSPEL_WORDS, "globalThis.__CUTSPEL_WORDS must be set");

	// Guard check: second execution must be a safe no-op
	vm.runInNewContext(actual, ctx);

	const basicMap = decodeTier(ctx.__CUTSPEL_WORDS.basicRaw);
	const interMap = decodeTier(ctx.__CUTSPEL_WORDS.interRaw, new Map(basicMap));
	const fullMap = decodeTier(ctx.__CUTSPEL_WORDS.advRaw, new Map(interMap));

	assert.equal(basicMap.size, parsed.basic.size);
	assert.equal(interMap.size, parsed.meta.intermediateCount);
	assert.equal(fullMap.size, parsed.all.size);

	for (const [k, v] of parsed.all) {
		assert.equal(fullMap.get(k), v, `round-trip mismatch for ${k}`);
	}
});

test("approved editorial fixes, UK/AU additions, and README examples are present", () => {
	const csvText = fs.readFileSync(path.join(ROOT, "cutspel.csv"), "utf8");
	const { basic, all } = parseAndValidateCsv(csvText);

	// 4 Basic conflicts resolved
	assert.equal(basic.get("leading"), "leadng");
	assert.equal(basic.get("leaves"), "leavs");
	assert.equal(basic.get("number"), "numbr");
	assert.equal(basic.get("reading"), "readng");

	// Repaired typos & blank entries
	assert.equal(all.get("muscle"), "musl");
	assert.equal(all.get("deadlines"), "dedlines");
	assert.equal(all.get("afterwards"), "aftrwrds");

	// Approved Advanced heteronym primary choices
	assert.equal(all.get("lower"), "loer");
	assert.equal(all.get("lowering"), "loerng");
	assert.equal(all.get("lowers"), "loers");
	assert.equal(all.get("rowing"), "roing");
	assert.equal(all.get("bowing"), "bowng");
	assert.equal(all.get("associate"), "asociate");
	assert.equal(all.get("associates"), "asociates");
	assert.equal(all.get("estimate"), "estmate");
	assert.equal(all.get("estimates"), "estmates");
	assert.equal(all.get("moderate"), "modrate");
	assert.equal(all.get("moderates"), "modrates");
	assert.equal(all.get("separate"), "seprate");
	assert.equal(all.get("separates"), "seprates");

	// Curated UK/AU & README examples & missing plurals
	assert.equal(basic.get("behaviour"), "behavir");
	assert.equal(basic.get("centre"), "centr");
	assert.equal(basic.get("organisation"), "orgnisation");
	assert.equal(all.get("favourite"), "favorit");
	assert.equal(all.get("sulphur"), "sulfr");
	assert.equal(all.get("draught"), "draft");
	assert.equal(all.get("churches"), "churchs");
	assert.equal(all.get("edible"), "edbl");
	assert.equal(all.get("innate"), "inate");
	assert.equal(all.get("rouge"), "ruje");
	assert.equal(all.get("computers"), "computrs");

	// Aligned Basic families & modern web words
	assert.equal(basic.get("change"), "chanje");
	assert.equal(basic.get("changed"), "chanjed");
	assert.equal(basic.get("added"), "add");
	assert.equal(basic.get("actual"), "actul");
	assert.equal(all.get("browser"), "browsr");
	assert.equal(all.get("server"), "servr");
	assert.equal(all.get("keyboard"), "keybord");
	assert.equal(all.get("offline"), "ofline");
});
