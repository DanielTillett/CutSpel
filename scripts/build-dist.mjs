#!/usr/bin/env node
/**
 * Builds clean store-ready unpacked distributions for Chrome, Firefox, and Safari:
 *   dist/chrome/
 *   dist/firefox/
 *   dist/safari/
 *
 * Also syncs safari/CutSpel/Shared (Extension)/Resources/ if the Xcode project exists.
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

const SAFARI_EXTRA_FILES = [
	"popup.html",
	"popup.css",
	"popup.js",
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

export function buildSafariManifest(chromeManifest) {
	const sf = structuredClone(chromeManifest);
	delete sf.minimum_chrome_version;
	if (sf.options_page) {
		sf.options_ui = {
			page: sf.options_page,
		};
		delete sf.options_page;
	}
	return sf;
}

function copyFiles(targetDir, files) {
	fs.rmSync(targetDir, { recursive: true, force: true });
	fs.mkdirSync(targetDir, { recursive: true });
	for (const rel of files) {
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
	const safariManifest = buildSafariManifest(chromeManifest);

	const chromeDir = path.join(DIST, "chrome");
	const firefoxDir = path.join(DIST, "firefox");
	const safariDir = path.join(DIST, "safari");
	const safariFiles = [...RUNTIME_FILES, ...SAFARI_EXTRA_FILES];

	copyFiles(chromeDir, RUNTIME_FILES);
	fs.writeFileSync(
		path.join(chromeDir, "manifest.json"),
		JSON.stringify(chromeManifest, null, 4) + "\n",
		"utf8"
	);

	copyFiles(firefoxDir, RUNTIME_FILES);
	fs.writeFileSync(
		path.join(firefoxDir, "manifest.json"),
		JSON.stringify(firefoxManifest, null, 4) + "\n",
		"utf8"
	);

	copyFiles(safariDir, safariFiles);
	fs.writeFileSync(
		path.join(safariDir, "manifest.json"),
		JSON.stringify(safariManifest, null, 4) + "\n",
		"utf8"
	);

	const xcodeResourcesDir = path.join(ROOT, "safari", "CutSpel", "Shared (Extension)", "Resources");
	if (fs.existsSync(xcodeResourcesDir)) {
		for (const rel of safariFiles) {
			const src = path.join(safariDir, rel);
			const dst = path.join(xcodeResourcesDir, rel);
			fs.mkdirSync(path.dirname(dst), { recursive: true });
			fs.copyFileSync(src, dst);
		}
		fs.copyFileSync(path.join(safariDir, "manifest.json"), path.join(xcodeResourcesDir, "manifest.json"));
	}

	console.log(
		`Built dist/chrome (${RUNTIME_FILES.length + 1} files), dist/firefox (${RUNTIME_FILES.length + 1} files), and dist/safari (${safariFiles.length + 1} files).`
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
