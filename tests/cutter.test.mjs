import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { ALLOWED_CHAINS, parseAndValidateCsv } from "../scripts/build-words.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadCutterEnv() {
	const ctx = {};
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "words.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "lib/cutter.js"), "utf8"), ctx);
	// Second load must be a safe IIFE no-op
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "lib/cutter.js"), "utf8"), ctx);
	return ctx;
}

test("createCutter decodes dictionary lazily only when needed", () => {
	const ctx = loadCutterEnv();
	const basic = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "basic");
	assert.equal(basic.isLoaded(), false);

	// Whitespace, numbers, and non-ASCII bail out before decoding
	assert.deepEqual(structuredClone(basic.cutText("   12345  ")), { text: "   12345  ", count: 0 });
	assert.deepEqual(structuredClone(basic.cutText("日本語テスト")), { text: "日本語テスト", count: 0 });
	assert.equal(basic.isLoaded(), false);

	const res = basic.cutText("people");
	assert.equal(basic.isLoaded(), true);
	assert.deepEqual(structuredClone(res), { text: "peple", count: 1 });
});

test("single-pass dictionary conversion matches every Basic & Advanced entry and flags only the 5 chains", () => {
	const ctx = loadCutterEnv();
	const csvText = fs.readFileSync(path.join(ROOT, "cutspel.csv"), "utf8");
	const { basic, all } = parseAndValidateCsv(csvText);

	const basicCutter = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "basic");
	const advCutter = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced");

	for (const [k, v] of basic) {
		const res = basicCutter.cutText(k);
		assert.equal(res.text, v, `Basic mismatch for ${k}`);
		assert.equal(res.count, 1);
	}

	const chained = [];
	for (const [k, v] of all) {
		const once = advCutter.cutText(k);
		assert.equal(once.text, v, `Advanced mismatch for ${k}`);
		const twice = advCutter.cutText(once.text);
		if (twice.text !== once.text) {
			chained.push(k);
		}
	}
	assert.deepEqual(chained.sort(), Array.from(ALLOWED_CHAINS).sort());
});

test("case preservation, mixed-case skipping, acronyms vs headlines", () => {
	const ctx = loadCutterEnv();
	const basic = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "basic");

	assert.equal(basic.cutText("People are reading.").text, "Peple ar readng.");
	assert.equal(basic.cutText("PEOPLE ARE READING").text, "PEPLE AR READNG");
	assert.equal(basic.cutText("THE WHO ANNOUNCED").text, "TH HO ANNOUNCED");

	// Isolated 2-4 letter ALL-CAPS acronyms stay untouched in prose or standalone
	assert.equal(basic.cutText("The WHO published a report.").text, "Th WHO published a report.");
	assert.equal(basic.cutText("WHO").text, "WHO");
	assert.equal(basic.cutText("WHO's").text, "WHO's");
	assert.equal(basic.cutText("WHO’s").text, "WHO’s");
	assert.equal(basic.cutText("WHO's policy").text, "WHO's policy");
	assert.equal(basic.cutText("WHO’s policy").text, "WHO’s policy");

	// Long standalone ALL-CAPS words still cut
	assert.equal(basic.cutText("PEOPLE").text, "PEPLE");
	assert.equal(basic.cutText("PEOPLE's choice").text, "PEPLE's choice");

	const adv = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced");
	assert.equal(adv.cutText("THE WHAT's HAPPENING").text, "TH WAT's HAPNNG");

	// Mixed-case identifiers are never touched
	assert.equal(basic.cutText("iPhone JavaScript WiLL McDonald").text, "iPhone JavaScript WiLL McDonald");
});

test("apostrophes, possessives, and non-partial contractions", () => {
	const ctx = loadCutterEnv();
	const basic = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "basic");
	const adv = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced");

	// Curly apostrophes preserved
	assert.equal(adv.cutText("You’re reading about people’s rights.").text, "U’r readng about peple’s ryts.");
	assert.equal(adv.cutText("I’ve seen what’s there.").text, "I’v seen wat’s ther.");

	// Basic mode must NOT partially convert Advanced contractions (who's, you're, there's, wouldn't)
	assert.equal(basic.cutText("You’re sure who's there's wouldn't?").text, "You’re sure who's there's wouldn't?");
	// Possessive 's on non-contraction nouns still cuts stem
	assert.equal(basic.cutText("people's numbers").text, "peple's numbrs");
	assert.equal(basic.cutText("can't don't isn't wasn't").text, "cant dont isnt wasnt");
});

test("protected spans: URLs, emails, bare domains, files, Unicode & invisible joiners", () => {
	const ctx = loadCutterEnv();
	const adv = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced");

	const protectedInputs = [
		"https://the.company/people/reading",
		"https://example.com/people's-page",
		"HTTPS://EXAMPLE.COM/PEOPLE",
		"www.people.com/the/where",
		"people@the.company",
		"O'Neil@example.com",
		"people.com/the/where",
		"people.company",
		"reading.txt",
		"options.html",
		"the_value",
		"v2people",
		"café désign",
		"people\u0301",
		"be\u00ADcause",
	];

	for (const sample of protectedInputs) {
		const res = adv.cutText(sample);
		assert.equal(res.text, sample, `Protected span was modified: ${sample} -> ${res.text}`);
		assert.equal(res.count, 0);
	}
});

test("cutWithSpans produces accurate segments, counts, and characters saved", () => {
	const ctx = loadCutterEnv();
	const basic = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "basic");

	const res = basic.cutWithSpans("The people are reading.");
	assert.equal(res.count, 4);
	assert.equal(res.charsSaved, 4); // The->Th (1), people->peple (1), are->ar (1), reading->readng (1)
	assert.equal(res.spans.map((s) => s.text).join(""), "Th peple ar readng.");
	assert.deepEqual(
		structuredClone(res.spans.filter((s) => s.orig).map((s) => [s.orig, s.text])),
		[
			["The", "Th"],
			["people", "peple"],
			["are", "ar"],
			["reading", "readng"],
		]
	);
});

test("adversarial long punctuation inputs execute in linear time (<25ms)", () => {
	const ctx = loadCutterEnv();
	const adv = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced");

	const adversarial = [
		"a" + "-".repeat(40000),
		"a" + "-".repeat(40000) + "@",
		"a" + ".".repeat(40000) + "@",
		"a.".repeat(20000) + "@",
		"a-".repeat(20000) + "@",
		"a.".repeat(20000),
		"a@a.".repeat(10000),
	];

	for (const input of adversarial) {
		const t0 = performance.now();
		adv.cutText(input);
		const elapsed = performance.now() - t0;
		assert.ok(elapsed < 25, `Adversarial input took too long: ${elapsed.toFixed(2)} ms`);
	}
});

test("3-tier modes (basic -> intermediate -> advanced) and personal ignored words (including possessives)", () => {
	const ctx = loadCutterEnv();
	const basic = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "basic");
	const inter = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "intermediate");
	const adv = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced");

	// "browser" is intermediate-only; "you're" is advanced-only
	assert.equal(basic.cutText("The browser you're using").text, "Th browser you're using");
	assert.equal(inter.cutText("The browser you're using").text, "Th browsr you're using");
	assert.equal(adv.cutText("The browser you're using").text, "Th browsr u'r using");

	// Personal ignored words skip exact case-insensitive matches and possessives (including explicit dict 's entries like three's/what's)
	const withIgnored = ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced", [
		"People",
		"Apple",
		"reading",
		"Three",
		"what",
	]);
	assert.equal(
		withIgnored.cutText("People are reading Apple's numbers about people’s browsers. Three's company, what's up?").text,
		"People ar reading Apple's numbrs about people’s browsrs. Three's compny, what's up?"
	);
});
