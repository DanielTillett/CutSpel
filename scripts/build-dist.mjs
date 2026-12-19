#!/usr/bin/env node
/**
 * Builds clean store-ready unpacked distributions for Chrome and Firefox:
 *   dist/chrome/
 *   dist/firefox/
 *
 * Usage: node scripts/build-dist.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const RUNTIME_FILES = [
	"background.js",
	"content-script.js",
	"auto-entry.js",
	"words.js",
	"lib/cutter.js",
	"lib/hosts.js",
	"options.html",
	"options.css",
	"options.js",
	"icon16.png",
	"icon32.png",
	"icon48.png",
	"icon128.png",
	"ON16.png",
	"ON32.png",
	"OFF16.png",
	"OFF32.png",
];

export function buildFirefoxManifest(chromeManifest) {
	const ff = structuredClone(chromeManifest);
	delete ff.minimum_chrome_version;
	ff.browser_specific_settings = {
		gecko: {
			id: "cutspel@cutspel.com",
			strict_min_version: "140.0",
			data_collection_permissions: {
				required: ["none"],
			},
		},
		gecko_android: {
			strict_min_version: "142.0",
		},
	};
	ff.background = {
		scripts: ["lib/hosts.js", "background.js"],
	};
	if (ff.options_page) {
		ff.options_ui = {
			page: ff.options_page,
			open_in_tab: true,
		};
		delete ff.options_page;
	}
	return ff;
}

function copyRuntimeFiles(targetDir) {
	fs.rmSync(targetDir, { recursive: true, force: true });
	fs.mkdirSync(targetDir, { recursive: true });
	for (const rel of RUNTIME_FILES) {
		const src = path.join(ROOT, rel);
		if (!fs.existsSync(src)) {
			throw new Error(`Missing runtime file: ${rel}`);
		}
		const dst = path.join(targetDir, rel);
		fs.mkdirSync(path.dirname(dst), { recursive: true });
		fs.copyFileSync(src, dst);
	}
}

function main() {
	const manifestPath = path.join(ROOT, "manifest.json");
	const chromeManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
	const firefoxManifest = buildFirefoxManifest(chromeManifest);

	const chromeDir = path.join(DIST, "chrome");
	const firefoxDir = path.join(DIST, "firefox");

	copyRuntimeFiles(chromeDir);
	fs.writeFileSync(
		path.join(chromeDir, "manifest.json"),
		JSON.stringify(chromeManifest, null, 4) + "\n",
		"utf8"
	);

	copyRuntimeFiles(firefoxDir);
	fs.writeFileSync(
		path.join(firefoxDir, "manifest.json"),
		JSON.stringify(firefoxManifest, null, 4) + "\n",
		"utf8"
	);

	console.log(`Built dist/chrome (${RUNTIME_FILES.length + 1} files) and dist/firefox (${RUNTIME_FILES.length + 1} files).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
