#!/usr/bin/env node
/**
 * Validates cutspel.csv and generates the compact, committed words.js bundle
 * supporting 3 progressive tiers: basic -> intermediate -> advanced.
 *
 * Usage:
 *   node scripts/build-words.mjs          # validate & write words.js
 *   node scripts/build-words.mjs --check  # validate CSV and verify words.js is up to date
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CSV_PATH = path.join(ROOT, "cutspel.csv");
const OUT_PATH = path.join(ROOT, "words.js");

// Explicitly approved single-pass Cut Spelling chains (cut output is also a source key).
// The content script controller enforces single-pass idempotency via WeakMap + append recovery.
export const ALLOWED_CHAINS = new Set([
	"added",
	"alley",
	"dessert",
	"desserts",
	"exciting",
]);

const VALID_MODES = new Set(["basic", "intermediate", "advanced"]);
const WORD_RE = /^[a-z]+(?:'[a-z]+)?$/;

export function parseAndValidateCsv(csvText) {
	if (csvText.includes("\r")) {
		throw new Error("cutspel.csv must use LF (\\n) line endings only.");
	}
	const lines = csvText.split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") {
		lines.pop();
	}
	if (lines.length === 0 || lines[0] !== "traditional,cut,mode") {
		throw new Error(
			`cutspel.csv must start with exact header "traditional,cut,mode" (got ${JSON.stringify(lines[0])}).`
		);
	}

	const basic = new Map();
	const intermediateOnly = new Map();
	const advancedOnly = new Map();
	const all = new Map();
	const contractions = [];
	let minLen = Infinity;
	let maxLen = 0;

	for (let i = 1; i < lines.length; i++) {
		const lineNum = i + 1;
		const line = lines[i];
		if (!line) {
			throw new Error(`cutspel.csv:${lineNum}: unexpected blank line.`);
		}
		const cols = line.split(",");
		if (cols.length !== 3) {
			throw new Error(
				`cutspel.csv:${lineNum}: expected exactly 3 columns, got ${cols.length}: ${JSON.stringify(line)}`
			);
		}
		const [key, cut, mode] = cols;
		if (key !== key.trim() || cut !== cut.trim() || mode !== mode.trim()) {
			throw new Error(
				`cutspel.csv:${lineNum}: stray leading or trailing whitespace: ${JSON.stringify(line)}`
			);
		}
		if (!WORD_RE.test(key)) {
			throw new Error(
				`cutspel.csv:${lineNum}: invalid traditional key ${JSON.stringify(key)}`
			);
		}
		if (!WORD_RE.test(cut)) {
			throw new Error(
				`cutspel.csv:${lineNum}: invalid cut value ${JSON.stringify(cut)} for key ${JSON.stringify(key)}`
			);
		}
		if (key === cut) {
			throw new Error(
				`cutspel.csv:${lineNum}: no-op entry where key === cut (${JSON.stringify(key)})`
			);
		}
		if (!VALID_MODES.has(mode)) {
			throw new Error(
				`cutspel.csv:${lineNum}: invalid mode ${JSON.stringify(mode)} (expected "basic", "intermediate", or "advanced")`
			);
		}
		if (all.has(key)) {
			throw new Error(
				`cutspel.csv:${lineNum}: duplicate key ${JSON.stringify(key)}`
			);
		}

		all.set(key, cut);
		if (mode === "basic") {
			basic.set(key, cut);
		} else if (mode === "intermediate") {
			intermediateOnly.set(key, cut);
		} else {
			advancedOnly.set(key, cut);
		}
		if (key.includes("'")) {
			contractions.push(key);
		}
		if (key.length < minLen) minLen = key.length;
		if (key.length > maxLen) maxLen = key.length;
	}

	const foundChains = [];
	for (const [key, cut] of all) {
		if (all.has(cut)) {
			foundChains.push(key);
			if (!ALLOWED_CHAINS.has(key)) {
				throw new Error(
					`Unexpected chained mapping: ${key} -> ${cut} -> ${all.get(cut)}. Add to ALLOWED_CHAINS or resolve.`
				);
			}
		}
	}
	for (const allowed of ALLOWED_CHAINS) {
		if (!foundChains.includes(allowed)) {
			throw new Error(
				`Allowlisted chain ${JSON.stringify(allowed)} is no longer chained; remove it from ALLOWED_CHAINS.`
			);
		}
	}

	contractions.sort();

	return {
		basic,
		intermediateOnly,
		advancedOnly,
		all,
		contractions,
		meta: {
			basicCount: basic.size,
			intermediateCount: basic.size + intermediateOnly.size,
			advancedOnlyCount: advancedOnly.size,
			totalCount: all.size,
			minLen,
			maxLen,
		},
	};
}

/**
 * Encodes a Map<string, string> using sorted prefix+stem delta compression
 * plus a trailing "+" flag whenever (k + "s" -> v + "s") is also in the same tier.
 */
export function encodeTier(map) {
	const keys = Array.from(map.keys()).sort();
	const consumed = new Set();
	let prevKey = "";
	const out = [];

	for (const k of keys) {
		if (consumed.has(k)) continue;
		const v = map.get(k);
		const ks = `${k}s`;
		const hasPlural = map.get(ks) === `${v}s`;
		if (hasPlural) {
			consumed.add(ks);
		}

		let keyPrefix = 0;
		const maxPrev = Math.min(prevKey.length, k.length, 35);
		while (keyPrefix < maxPrev && prevKey.charCodeAt(keyPrefix) === k.charCodeAt(keyPrefix)) {
			keyPrefix++;
		}

		let valPrefix = 0;
		const maxVal = Math.min(k.length, v.length, 35);
		while (valPrefix < maxVal && k.charCodeAt(valPrefix) === v.charCodeAt(valPrefix)) {
			valPrefix++;
		}

		out.push(
			`${keyPrefix.toString(36)}${k.slice(keyPrefix)},${valPrefix.toString(36)}${v.slice(valPrefix)}${hasPlural ? "+" : ""}`
		);
		prevKey = k;
	}

	return out.join("\n");
}

export function decodeTier(encoded, targetMap = new Map()) {
	if (!encoded) return targetMap;
	let prevKey = "";
	let i = 0;
	const len = encoded.length;

	while (i < len) {
		let nl = encoded.indexOf("\n", i);
		if (nl === -1) nl = len;
		const comma = encoded.indexOf(",", i);
		const keyPrefix = parseInt(encoded[i], 36);
		const k = prevKey.slice(0, keyPrefix) + encoded.slice(i + 1, comma);
		const valPrefix = parseInt(encoded[comma + 1], 36);
		if (encoded.charCodeAt(nl - 1) === 43) {
			const v = k.slice(0, valPrefix) + encoded.slice(comma + 2, nl - 1);
			targetMap.set(k, v);
			targetMap.set(`${k}s`, `${v}s`);
		} else {
			const v = k.slice(0, valPrefix) + encoded.slice(comma + 2, nl);
			targetMap.set(k, v);
		}
		prevKey = k;
		i = nl + 1;
	}

	return targetMap;
}

export function generateWordsJs(parsed) {
	const basicRaw = encodeTier(parsed.basic);
	const interRaw = encodeTier(parsed.intermediateOnly);
	const advRaw = encodeTier(parsed.advancedOnly);

	// Self-verify 100% lossless round-trip for every tier before emitting
	for (const [label, sourceMap, encoded] of [
		["basic", parsed.basic, basicRaw],
		["intermediate", parsed.intermediateOnly, interRaw],
		["advanced", parsed.advancedOnly, advRaw],
	]) {
		const decoded = decodeTier(encoded);
		if (decoded.size !== sourceMap.size) {
			throw new Error(`${label} round-trip size mismatch: ${decoded.size} !== ${sourceMap.size}`);
		}
		for (const [k, v] of sourceMap) {
			if (decoded.get(k) !== v) {
				throw new Error(`${label} round-trip mismatch for ${k}: ${decoded.get(k)} !== ${v}`);
			}
		}
	}

	return [
		"// Auto-generated from cutspel.csv by scripts/build-words.mjs — do not edit by hand.",
		"// Regenerate with: node scripts/build-words.mjs",
		"(function() {",
		"\tif (globalThis.__CUTSPEL_WORDS) return;",
		`\tconst basicRaw = ${JSON.stringify(basicRaw)};`,
		`\tconst interRaw = ${JSON.stringify(interRaw)};`,
		`\tconst advRaw = ${JSON.stringify(advRaw)};`,
		`\tconst contractions = Object.freeze(${JSON.stringify(parsed.contractions)});`,
		`\tconst meta = Object.freeze(${JSON.stringify(parsed.meta)});`,
		"\tglobalThis.__CUTSPEL_WORDS = Object.freeze({ basicRaw, interRaw, advRaw, contractions, meta });",
		"})();",
		"",
	].join("\n");
}

function main() {
	const checkOnly = process.argv.includes("--check");
	const csvText = fs.readFileSync(CSV_PATH, "utf8");
	const parsed = parseAndValidateCsv(csvText);
	const output = generateWordsJs(parsed);

	if (checkOnly) {
		if (!fs.existsSync(OUT_PATH)) {
			console.error("ERROR: words.js does not exist. Run: node scripts/build-words.mjs");
			process.exit(1);
		}
		const current = fs.readFileSync(OUT_PATH, "utf8");
		if (current !== output) {
			console.error("ERROR: words.js is out of date with cutspel.csv. Run: node scripts/build-words.mjs");
			process.exit(1);
		}
		console.log(
			`OK: cutspel.csv and words.js are valid and in sync (${parsed.meta.basicCount} basic, ${parsed.meta.intermediateCount} intermediate, ${parsed.meta.totalCount} total, ${Buffer.byteLength(output)} bytes).`
		);
		return;
	}

	fs.writeFileSync(OUT_PATH, output, "utf8");
	console.log(
		`Generated words.js (${parsed.meta.basicCount} basic, ${parsed.meta.intermediateCount} intermediate, ${parsed.meta.totalCount} total, ${Buffer.byteLength(output)} bytes).`
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
