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

export const SAFARI_FILES = [...RUNTIME_FILES, ...SAFARI_EXTRA_FILES];

export function buildSafariManifest(chromeManifest, { platform = "macos" } = {}) {
	const sf = structuredClone(chromeManifest);
	delete sf.minimum_chrome_version;
	sf.browser_specific_settings = {
		safari: {
			strict_min_version: "16.4",
		},
	};
	if (sf.options_page) {
		sf.options_ui = {
			page: sf.options_page,
		};
		delete sf.options_page;
	}
	if (platform === "ios") {
		sf.action = {
			...(sf.action || {}),
			default_popup: "popup.html",
		};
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
	const safariMacManifest = buildSafariManifest(chromeManifest, { platform: "macos" });
	const safariIosManifest = buildSafariManifest(chromeManifest, { platform: "ios" });

	const chromeDir = path.join(DIST, "chrome");
	const firefoxDir = path.join(DIST, "firefox");
	const safariDir = path.join(DIST, "safari");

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

	copyFiles(safariDir, SAFARI_FILES);
	fs.writeFileSync(
		path.join(safariDir, "manifest.json"),
		JSON.stringify(safariMacManifest, null, 4) + "\n",
		"utf8"
	);

	const safariRoot = path.join(ROOT, "safari", "CutSpel");
	const xcodeResourcesDir = path.join(safariRoot, "Shared (Extension)", "Resources");
	if (fs.existsSync(path.dirname(xcodeResourcesDir))) {
		copyFiles(xcodeResourcesDir, SAFARI_FILES);
		// Platform-specific manifests: macOS uses 1-click action toggle; iOS declares static default_popup
		const macExtRes = path.join(safariRoot, "macOS (Extension)", "Resources");
		const iosExtRes = path.join(safariRoot, "iOS (Extension)", "Resources");
		fs.mkdirSync(macExtRes, { recursive: true });
		fs.mkdirSync(iosExtRes, { recursive: true });
		fs.writeFileSync(
			path.join(macExtRes, "manifest.json"),
			JSON.stringify(safariMacManifest, null, 4) + "\n",
			"utf8"
		);
		fs.writeFileSync(
			path.join(iosExtRes, "manifest.json"),
			JSON.stringify(safariIosManifest, null, 4) + "\n",
			"utf8"
		);

		// Sync zero-dependency dictionary & cutter into companion app for the built-in Playground
		const appResDir = path.join(safariRoot, "Shared (App)", "Resources");
		if (fs.existsSync(appResDir)) {
			fs.copyFileSync(path.join(ROOT, "words.js"), path.join(appResDir, "words.js"));
			fs.copyFileSync(path.join(ROOT, "lib", "cutter.js"), path.join(appResDir, "cutter.js"));
		}
	}

	console.log(
		`Built dist/chrome (${RUNTIME_FILES.length + 1} files), dist/firefox (${RUNTIME_FILES.length + 1} files), and dist/safari (${SAFARI_FILES.length + 1} files).`
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
