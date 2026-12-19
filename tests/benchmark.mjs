#!/usr/bin/env node
/**
 * Repeatable cold & warm benchmark for CutSpel v1.2 dictionary + converter.
 * Run: node tests/benchmark.mjs
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const wordsSrc = fs.readFileSync(path.join(ROOT, "words.js"), "utf8");
const cutterSrc = fs.readFileSync(path.join(ROOT, "lib/cutter.js"), "utf8");
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
const corpus = Array.from({ length: 60 }, () => readme).join("\n"); // ~500 KB prose

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
}

function measure(iters, fn) {
	const times = [];
	for (let i = 0; i < iters; i++) {
		const t0 = performance.now();
		fn();
		times.push(performance.now() - t0);
	}
	return median(times);
}

console.log(`words.js size: ${Buffer.byteLength(wordsSrc).toLocaleString("en-US")} bytes`);
console.log(`corpus size:   ${corpus.length.toLocaleString("en-US")} chars\n`);

const parseOnlyMs = measure(25, () => {
	const ctx = {};
	vm.runInNewContext(wordsSrc, ctx);
	vm.runInNewContext(cutterSrc, ctx);
});

const coldBasicMs = measure(25, () => {
	const ctx = {};
	vm.runInNewContext(wordsSrc, ctx);
	vm.runInNewContext(cutterSrc, ctx);
	ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "basic").cutText("The people are reading.");
});

const coldAdvMs = measure(25, () => {
	const ctx = {};
	vm.runInNewContext(wordsSrc, ctx);
	vm.runInNewContext(cutterSrc, ctx);
	ctx.__CUTSPEL_CUTTER.createCutter(ctx.__CUTSPEL_WORDS, "advanced").cutText("The people are reading.");
});

const warmCtx = {};
vm.runInNewContext(wordsSrc, warmCtx);
vm.runInNewContext(cutterSrc, warmCtx);
const basicCutter = warmCtx.__CUTSPEL_CUTTER.createCutter(warmCtx.__CUTSPEL_WORDS, "basic");
const advCutter = warmCtx.__CUTSPEL_CUTTER.createCutter(warmCtx.__CUTSPEL_WORDS, "advanced");
basicCutter.cutText("warmup");
advCutter.cutText("warmup");

const warmBasicMs = measure(10, () => basicCutter.cutText(corpus));
const warmAdvMs = measure(10, () => advCutter.cutText(corpus));
const adversarialMs = measure(10, () => advCutter.cutText("a.".repeat(20000) + "@"));

console.log(`Parse only (empty/ad iframe):  ${parseOnlyMs.toFixed(2)} ms`);
console.log(`Cold Basic build + 1st cut:    ${coldBasicMs.toFixed(2)} ms`);
console.log(`Cold Advanced build + 1st cut: ${coldAdvMs.toFixed(2)} ms`);
console.log(`Warm Basic (~500 KB prose):    ${warmBasicMs.toFixed(2)} ms`);
console.log(`Warm Advanced (~500 KB prose): ${warmAdvMs.toFixed(2)} ms`);
console.log(`Adversarial (40k "a." + "@"):  ${adversarialMs.toFixed(2)} ms`);
