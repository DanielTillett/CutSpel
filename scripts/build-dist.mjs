#!/usr/bin/env node
/**
 * Builds clean store-ready unpacked distributions for Chrome, Firefox, and Safari:
 *   dist/chrome/
 *   dist/firefox/
 *   dist/safari/
 *
 * and the store upload packages:
 *   dist/cutspel-<version>-chrome.zip    (Chrome Web Store)
 *   dist/cutspel-<version>-firefox.zip   (addons.mozilla.org)
 *   dist/cutspel-<version>-source.zip    (AMO source upload; git archive of HEAD, git checkouts only)
 *   dist/build-info.json                 (version, commit, dirty flag and SHA-256 of each zip)
 *
 * The zips are deterministic: entries are sorted and carry a fixed timestamp, so the same
 * source always produces byte-identical packages.
 *
 * Also syncs safari/CutSpel/Shared (Extension)/Resources/ if the Xcode project exists.
 *
 * Usage: node scripts/build-dist.mjs
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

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
			...sf.action,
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

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

// Fixed DOS timestamp (1980-01-01 00:00) so identical inputs give byte-identical zips.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

/**
 * Creates a deterministic zip archive (deflate) from [{ name, data }] entries.
 * Entries are sorted by name; names use forward slashes. Zero dependencies.
 */
export function createZip(entries) {
	const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const { name, data } of sorted) {
		const nameBuf = Buffer.from(name, "utf8");
		const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
		const deflated = zlib.deflateRawSync(raw, { level: 9 });
		const useDeflate = deflated.length < raw.length;
		const body = useDeflate ? deflated : raw;
		const crc = crc32(raw);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4); // version needed
		local.writeUInt16LE(0x0800, 6); // UTF-8 names
		local.writeUInt16LE(useDeflate ? 8 : 0, 8);
		local.writeUInt16LE(DOS_TIME, 10);
		local.writeUInt16LE(DOS_DATE, 12);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(raw.length, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		local.writeUInt16LE(0, 28);
		locals.push(local, nameBuf, body);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(0x0314, 4); // made by: Unix, v2.0
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(useDeflate ? 8 : 0, 10);
		central.writeUInt16LE(DOS_TIME, 12);
		central.writeUInt16LE(DOS_DATE, 14);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(body.length, 20);
		central.writeUInt32LE(raw.length, 24);
		central.writeUInt16LE(nameBuf.length, 28);
		central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBuf);

		offset += local.length + nameBuf.length + body.length;
	}
	const centralBuf = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(sorted.length, 8);
	end.writeUInt16LE(sorted.length, 10);
	end.writeUInt32LE(centralBuf.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, centralBuf, end]);
}

function listFiles(dir, base = dir) {
	const out = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === ".DS_Store") continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) out.push(...listFiles(full, base));
		else out.push(path.relative(base, full).split(path.sep).join("/"));
	}
	return out;
}

/** Zips the contents of dir (paths relative to dir, manifest.json at the root). */
export function zipDirectory(dir) {
	return createZip(listFiles(dir).map((name) => ({ name, data: fs.readFileSync(path.join(dir, name)) })));
}

function git(args) {
	try {
		return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return null;
	}
}

function sha256(buf) {
	return crypto.createHash("sha256").update(buf).digest("hex");
}

function writePackages(version) {
	const packages = {};
	for (const target of ["chrome", "firefox"]) {
		const file = `cutspel-${version}-${target}.zip`;
		const buf = zipDirectory(path.join(DIST, target));
		fs.writeFileSync(path.join(DIST, file), buf);
		packages[target] = { file, bytes: buf.length, sha256: sha256(buf) };
	}

	// Only trust git when ROOT is the repository root (an unpacked source zip may sit inside another repo).
	const top = git(["rev-parse", "--show-toplevel"]);
	const isOwnRepo = top !== null && fs.realpathSync(top) === fs.realpathSync(ROOT);
	const commit = isOwnRepo ? git(["rev-parse", "HEAD"]) : null;
	const dirty = commit ? git(["status", "--porcelain", "--untracked-files=no"]) !== "" : null;
	if (commit) {
		// AMO source upload: what is committed at HEAD, without the Xcode project and store assets.
		const file = `cutspel-${version}-source.zip`;
		const out = path.join(DIST, file);
		fs.rmSync(out, { force: true });
		execFileSync("git", ["archive", "--format=zip", "-o", out, "HEAD", "--", ".", ":!store", ":!safari"], { cwd: ROOT });
		const buf = fs.readFileSync(out);
		packages.source = { file, bytes: buf.length, sha256: sha256(buf) };
	}

	const info = { version, commit, dirty, packages };
	fs.writeFileSync(path.join(DIST, "build-info.json"), JSON.stringify(info, null, 4) + "\n", "utf8");
	return info;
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

	const info = writePackages(chromeManifest.version);
	for (const pkg of Object.values(info.packages)) {
		console.log(`Packaged dist/${pkg.file} (${pkg.bytes} bytes, sha256 ${pkg.sha256.slice(0, 12)})`);
	}
	if (info.commit) {
		console.log(`Built from commit ${info.commit.slice(0, 7)}${info.dirty ? " with UNCOMMITTED changes" : ""} (see dist/build-info.json).`);
		if (info.dirty) {
			console.warn(
				"WARNING: tracked files have uncommitted changes. The chrome/firefox zips include them, but the source zip does not, so commit before uploading to a store."
			);
		}
	} else {
		console.log("Not a git checkout: skipped the source zip (see dist/build-info.json).");
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
