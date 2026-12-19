import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function makeEl(id, { dataset = {}, attrs = {}, child = null } = {}) {
	const listeners = new Map();
	const classes = new Set();
	const attrMap = new Map(Object.entries(attrs));
	const el = {
		id,
		dataset: { ...dataset },
		textContent: "",
		disabled: false,
		hidden: false,
		focused: false,
		classList: {
			add: (c) => classes.add(c),
			remove: (c) => classes.delete(c),
			toggle: (c, force) => {
				if (force === undefined) {
					if (classes.has(c)) classes.delete(c);
					else classes.add(c);
				} else if (force) {
					classes.add(c);
				} else {
					classes.delete(c);
				}
			},
			contains: (c) => classes.has(c),
		},
		setAttribute: (k, v) => attrMap.set(k, String(v)),
		getAttribute: (k) => attrMap.get(k) ?? null,
		querySelector: (sel) => (sel === "[data-count]" ? child : null),
		focus: () => {
			el.focused = true;
		},
		addEventListener: (type, fn) => {
			if (!listeners.has(type)) listeners.set(type, []);
			listeners.get(type).push(fn);
		},
		dispatch: async (type, event = {}) => {
			const e = { preventDefault() {}, ...event };
			for (const fn of listeners.get(type) || []) {
				await fn(e);
			}
		},
	};
	return el;
}

function loadPopupHarness({ activeTab = { id: 10, url: "https://example.com/news" }, initialLocal = {} } = {}) {
	const ctx = { URL, Promise, Date, Map, Set, Object, Array, Number, Boolean, String, Math, setTimeout, clearTimeout };
	vm.createContext(ctx);
	vm.runInContext(fs.readFileSync(path.join(ROOT, "words.js"), "utf8"), ctx);
	vm.runInContext(fs.readFileSync(path.join(ROOT, "lib", "hosts.js"), "utf8"), ctx);
	vm.runInContext(fs.readFileSync(path.join(ROOT, "popup.js"), "utf8"), ctx);

	const statusPill = makeEl("status-pill");
	const toggleBtn = makeEl("toggle-btn");
	const errorBanner = makeEl("error-banner");
	errorBanner.hidden = true;
	const excludeBtn = makeEl("exclude-btn");
	excludeBtn.hidden = true;
	const optionsBtn = makeEl("options-btn");

	const modeCounts = {
		basic: makeEl("count-basic"),
		intermediate: makeEl("count-intermediate"),
		advanced: makeEl("count-advanced"),
	};
	const modeBtns = ["basic", "intermediate", "advanced"].map((m) =>
		makeEl(`mode-${m}`, { dataset: { mode: m }, child: modeCounts[m] })
	);

	const byId = new Map([
		["status-pill", statusPill],
		["toggle-btn", toggleBtn],
		["error-banner", errorBanner],
		["exclude-btn", excludeBtn],
		["options-btn", optionsBtn],
	]);
	const doc = {
		getElementById: (id) => byId.get(id) || null,
		querySelectorAll: (sel) => (sel === ".mode-btn[data-mode]" ? modeBtns : []),
	};

	const local = { cutspel_mode: "basic", cutspel_excluded_hosts: [], ...initialLocal };
	const storageListeners = [];
	const sentMessages = [];
	const createdTabs = [];
	let closed = false;
	let mockStatus = { ok: true, tabId: activeTab.id, cut: false, count: 0, url: activeTab.url, restricted: false };
	let toggleHandler = async (msg) => {
		mockStatus = { ...mockStatus, ok: true, cut: !mockStatus.cut, count: !mockStatus.cut ? 12 : 0 };
		return mockStatus;
	};

	const chromeApi = {
		tabs: {
			query: async () => [activeTab],
			create: async (opts) => {
				createdTabs.push(opts);
				return { id: 99, ...opts };
			},
		},
		storage: {
			local: {
				get: async (keys) => {
					const out = {};
					for (const k of Array.isArray(keys) ? keys : [keys]) {
						if (k in local) out[k] = local[k];
					}
					return out;
				},
				set: async (obj) => {
					const changes = {};
					for (const [k, v] of Object.entries(obj)) {
						changes[k] = { oldValue: local[k], newValue: v };
						local[k] = v;
					}
					for (const fn of storageListeners) fn(changes, "local");
				},
			},
			onChanged: {
				addListener: (fn) => storageListeners.push(fn),
			},
		},
		runtime: {
			getURL: (rel) => `safari-web-extension://cutspel-test/${rel}`,
			sendMessage: async (msg) => {
				sentMessages.push(msg);
				if (msg.action === "cutspel_popup_status") return mockStatus;
				if (msg.action === "cutspel_popup_toggle") return toggleHandler(msg);
				return null;
			},
		},
	};

	const ctrl = ctx.__CUTSPEL_CREATE_POPUP(
		doc,
		chromeApi,
		ctx.__CUTSPEL_HOSTS,
		ctx.__CUTSPEL_WORDS,
		{
			close() {
				closed = true;
			},
		}
	);

	return {
		ctrl,
		statusPill,
		toggleBtn,
		errorBanner,
		excludeBtn,
		optionsBtn,
		modeBtns,
		modeCounts,
		local,
		sentMessages,
		createdTabs,
		isClosed: () => closed,
		setMockStatus: (s) => {
			mockStatus = s;
		},
		setToggleHandler: (fn) => {
			toggleHandler = fn;
		},
		emitSessionChange: (tabId) => {
			for (const fn of storageListeners) fn({ [`tab_${tabId}`]: { newValue: {} } }, "session");
		},
	};
}

test("popup.js populates dynamic tier counts, queries active tab, updates live on session changes, shows permission errors, and supports arrow-key radio navigation", async () => {
	const h = loadPopupHarness();
	await h.ctrl.init();

	// Dynamic tier counts from words.js (no hardcoded drift)
	assert.equal(h.modeCounts.basic.textContent, "859");
	assert.equal(h.modeCounts.intermediate.textContent, "2,949");
	assert.equal(h.modeCounts.advanced.textContent, "4,290");

	// Active tab queried from popup and passed explicitly to background
	assert.equal(h.sentMessages[0].action, "cutspel_popup_status");
	assert.equal(h.sentMessages[0].tabId, 10);
	assert.equal(h.sentMessages[0].url, "https://example.com/news");
	assert.equal(h.toggleBtn.textContent, "Cut This Page");
	assert.equal(h.excludeBtn.hidden, false);
	assert.equal(h.excludeBtn.textContent, "Never cut example.com");

	// Roving tabindex + ArrowRight switches Basic -> Intermediate
	assert.equal(h.modeBtns[0].getAttribute("tabindex"), "0");
	assert.equal(h.modeBtns[1].getAttribute("tabindex"), "-1");
	await h.modeBtns[0].dispatch("keydown", { key: "ArrowRight" });
	assert.equal(h.local.cutspel_mode, "intermediate");
	assert.equal(h.modeBtns[1].getAttribute("aria-checked"), "true");
	assert.equal(h.modeBtns[1].getAttribute("tabindex"), "0");
	assert.equal(h.modeBtns[1].focused, true);

	// Toggle cuts page, then live session update refreshes exact word count
	await h.toggleBtn.dispatch("click");
	assert.equal(h.toggleBtn.textContent, "Restore Original");
	assert.equal(h.statusPill.textContent, "Cut · 12 words");
	assert.equal(h.errorBanner.hidden, true);

	h.setMockStatus({ ok: true, tabId: 10, cut: true, count: 47, url: "https://example.com/news", restricted: false });
	h.emitSessionChange(10);
	await new Promise((r) => setTimeout(r, 80));
	assert.equal(h.statusPill.textContent, "Cut · 47 words");

	// Excluding site updates button and refreshes status when content script restores page
	h.setMockStatus({ ok: true, tabId: 10, cut: false, count: 0, url: "https://example.com/news", restricted: false });
	await h.excludeBtn.dispatch("click");
	assert.deepEqual(Array.from(h.local.cutspel_excluded_hosts), ["example.com"]);
	assert.match(h.excludeBtn.textContent, /Excluded \(example\.com\)/);
	await new Promise((r) => setTimeout(r, 150));
	assert.equal(h.statusPill.textContent, "Original");
	assert.equal(h.toggleBtn.textContent, "Cut This Page");

	// Permission failure surfaces actionable alert instead of silent no-op
	h.setToggleHandler(async () => ({
		ok: false,
		tabId: 10,
		cut: false,
		count: 0,
		url: "https://example.com/news",
		restricted: false,
		errorType: "permission",
		error: "Allow CutSpel on this site in Safari's extension menu and try again.",
	}));
	await h.toggleBtn.dispatch("click");
	assert.equal(h.errorBanner.hidden, false);
	assert.match(h.errorBanner.textContent, /Safari's extension menu/);

	// Options button opens options.html and closes popup
	await h.optionsBtn.dispatch("click");
	assert.equal(h.createdTabs.length, 1);
	assert.equal(h.createdTabs[0].url, "safari-web-extension://cutspel-test/options.html");
	assert.equal(h.isClosed(), true);
});

test("Safari Xcode project resources, platform manifests, playground assets, privacy manifest, versions, targets, and iOS icons meet App Store requirements", async () => {
	const { SAFARI_FILES, buildSafariManifest } = await import("../scripts/build-dist.mjs");
	const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
	const expectedMacManifest =
		JSON.stringify(buildSafariManifest(chromeManifest, { platform: "macos" }), null, 4) + "\n";
	const expectedIosManifest =
		JSON.stringify(buildSafariManifest(chromeManifest, { platform: "ios" }), null, 4) + "\n";

	const safariRoot = path.join(ROOT, "safari", "CutSpel");
	const xcodeResourcesDir = path.join(safariRoot, "Shared (Extension)", "Resources");
	const projectPath = path.join(safariRoot, "CutSpel.xcodeproj", "project.xcproj");
	const projectRaw = fs.readFileSync(projectPath, "utf8");

	// Every shared Safari runtime file exists in Shared (Extension)/Resources and is in BOTH iOS & macOS extension targets
	const expectedSharedSet = new Set(SAFARI_FILES);
	for (const rel of SAFARI_FILES) {
		const srcBuf = fs.readFileSync(path.join(ROOT, rel));
		const dstBuf = fs.readFileSync(path.join(xcodeResourcesDir, rel));
		assert.deepEqual(dstBuf, srcBuf, `Xcode resource out of sync: ${rel}`);
		const topEntry = `Resources/${rel.split("/")[0]}`;
		const escaped = topEntry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const entryRe = new RegExp(
			`"path":\\s*"${escaped}"[\\s\\S]*?"target-membership":\\s*\\[([\\s\\S]*?)\\]`
		);
		const match = projectRaw.match(entryRe);
		assert.ok(match, `File or folder reference missing from project.xcproj: ${topEntry} (for ${rel})`);
		assert.equal(
			match[1].includes("CutSpel Extension (iOS)/resources"),
			true,
			`${topEntry} missing CutSpel Extension (iOS) target membership`
		);
		assert.equal(
			match[1].includes("CutSpel Extension (macOS)/resources"),
			true,
			`${topEntry} missing CutSpel Extension (macOS) target membership`
		);
	}

	// Platform-specific manifests (macOS 1-click toggle vs iOS static default_popup)
	assert.equal(
		fs.readFileSync(path.join(safariRoot, "macOS (Extension)", "Resources", "manifest.json"), "utf8"),
		expectedMacManifest,
		"macOS Extension manifest.json out of sync"
	);
	assert.equal(
		fs.readFileSync(path.join(safariRoot, "iOS (Extension)", "Resources", "manifest.json"), "utf8"),
		expectedIosManifest,
		"iOS Extension manifest.json out of sync"
	);

	// Companion App built-in Playground assets in sync
	assert.deepEqual(
		fs.readFileSync(path.join(safariRoot, "Shared (App)", "Resources", "words.js")),
		fs.readFileSync(path.join(ROOT, "words.js"))
	);
	assert.deepEqual(
		fs.readFileSync(path.join(safariRoot, "Shared (App)", "Resources", "cutter.js")),
		fs.readFileSync(path.join(ROOT, "lib", "cutter.js"))
	);

	// Apple Privacy Manifest + ITSAppUsesNonExemptEncryption=false on both apps
	const privacyRaw = fs.readFileSync(path.join(safariRoot, "Shared (App)", "PrivacyInfo.xcprivacy"), "utf8");
	assert.match(privacyRaw, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
	const privacyMatch = projectRaw.match(/"path":\s*"PrivacyInfo\.xcprivacy"[\s\S]*?"target-membership":\s*\[([\s\S]*?)\]/);
	assert.ok(privacyMatch, "PrivacyInfo.xcprivacy missing from project.xcproj");
	for (const target of [
		"CutSpel (iOS)/resources",
		"CutSpel (macOS)/resources",
		"CutSpel Extension (iOS)/resources",
		"CutSpel Extension (macOS)/resources",
	]) {
		assert.equal(privacyMatch[1].includes(target), true, `PrivacyInfo.xcprivacy missing ${target}`);
	}
	for (const appDir of ["macOS (App)", "iOS (App)"]) {
		const plist = fs.readFileSync(path.join(safariRoot, appDir, "Info.plist"), "utf8");
		assert.match(plist, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
	}

	// No stale/unmanaged files inside Shared (Extension)/Resources
	function walkRel(dir, base = "") {
		const out = [];
		for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
			const rel = base ? `${base}/${ent.name}` : ent.name;
			if (ent.isDirectory()) out.push(...walkRel(path.join(dir, ent.name), rel));
			else out.push(rel);
		}
		return out;
	}
	const actualFiles = walkRel(xcodeResourcesDir);
	assert.deepEqual(actualFiles.sort(), Array.from(expectedSharedSet).sort());

	// Version alignment, deployment targets, and minimal macOS sandbox entitlements
	const versions = [...projectRaw.matchAll(/"MARKETING_VERSION":\s*"([^"]+)"/g)].map((m) => m[1]);
	assert.equal(versions.length, 4);
	for (const v of versions) {
		assert.equal(v, chromeManifest.version);
	}
	const macTargets = [...projectRaw.matchAll(/"MACOSX_DEPLOYMENT_TARGET":\s*"([^"]+)"/g)].map((m) => m[1]);
	assert.deepEqual(macTargets, ["13.3", "13.3"]);
	const iosTargets = [...projectRaw.matchAll(/"IPHONEOS_DEPLOYMENT_TARGET":\s*"([^"]+)"/g)].map((m) => m[1]);
	assert.deepEqual(iosTargets, ["17.0", "17.0"]);
	assert.equal(projectRaw.includes("ENABLE_OUTGOING_NETWORK_CONNECTIONS"), false);
	assert.equal(projectRaw.includes("ENABLE_USER_SELECTED_FILES"), false);

	// All three iOS 1024x1024 AppIcons (Light, Dark, Tinted) must be 24-bit RGB (colorType === 2, NO alpha)
	const iconDir = path.join(safariRoot, "Shared (App)", "Assets.xcassets", "AppIcon.appiconset");
	for (const name of [
		"universal-icon-1024@1x.png",
		"universal-icon-dark-1024@1x.png",
		"universal-icon-tinted-1024@1x.png",
	]) {
		const iconBuf = fs.readFileSync(path.join(iconDir, name));
		assert.equal(iconBuf.readUInt32BE(16), 1024, `${name} width`);
		assert.equal(iconBuf.readUInt32BE(20), 1024, `${name} height`);
		assert.equal(iconBuf[25], 2, `${name} must have colorType 2 (RGB, no alpha)`);
	}
});

test("Safari Companion App Script.js live playground renders cut text, switches tiers, handles custom input, and resets cleanly", async () => {
	const appResDir = path.join(ROOT, "safari", "CutSpel", "Shared (App)", "Resources");

	function makeDomNode(tag, id = "", dataset = {}, child = null) {
		const listeners = new Map();
		const attrs = new Map();
		const node = {
			tagName: tag.toUpperCase(),
			id,
			dataset: { ...dataset },
			value: "",
			title: "",
			children: [],
			_text: "",
			get textContent() {
				return this.children.length > 0
					? this.children.map((c) => c.textContent).join("")
					: this._text;
			},
			set textContent(v) {
				this.children = [];
				this._text = String(v);
			},
			appendChild(c) {
				if (c && c.isFrag) this.children.push(...c.children);
				else this.children.push(c);
				return c;
			},
			setAttribute: (k, v) => attrs.set(k, String(v)),
			getAttribute: (k) => attrs.get(k) ?? null,
			querySelector: (sel) => (sel === "[data-count]" ? child : null),
			focus() {},
			addEventListener: (type, fn) => {
				if (!listeners.has(type)) listeners.set(type, []);
				listeners.get(type).push(fn);
			},
			dispatch: (type, ev = {}) => {
				const e = { preventDefault() {}, ...ev };
				for (const fn of listeners.get(type) || []) fn(e);
			},
		};
		return node;
	}

	const inputEl = makeDomNode("textarea", "pg-input");
	const outputEl = makeDomNode("output", "pg-output");
	const statsEl = makeDomNode("span", "pg-stats");
	const resetBtn = makeDomNode("button", "pg-reset");
	const countEls = {
		basic: makeDomNode("small"),
		intermediate: makeDomNode("small"),
		advanced: makeDomNode("small"),
	};
	const tierBtns = ["basic", "intermediate", "advanced"].map((m) =>
		makeDomNode("button", `tier-${m}`, { mode: m }, countEls[m])
	);
	const byId = new Map([
		["pg-input", inputEl],
		["pg-output", outputEl],
		["pg-stats", statsEl],
		["pg-reset", resetBtn],
	]);

	const document = {
		body: { classList: { add() {}, toggle() {}, remove() {} } },
		getElementById: (id) => byId.get(id) || null,
		querySelector: () => null,
		querySelectorAll: (sel) => (sel === ".tier-btn[data-mode]" ? tierBtns : []),
		createDocumentFragment: () => ({ isFrag: true, children: [], appendChild(c) { this.children.push(c); } }),
		createElement: (tag) => makeDomNode(tag),
		createTextNode: (txt) => ({ textContent: String(txt) }),
	};

	const ctx = {
		document,
		window: {},
		URL,
		Map,
		Set,
		Object,
		Array,
		Number,
		Boolean,
		String,
		Math,
		RegExp,
	};
	vm.createContext(ctx);
	vm.runInContext(fs.readFileSync(path.join(appResDir, "words.js"), "utf8"), ctx);
	vm.runInContext(fs.readFileSync(path.join(appResDir, "cutter.js"), "utf8"), ctx);
	vm.runInContext(fs.readFileSync(path.join(appResDir, "Script.js"), "utf8"), ctx);

	// Tier counts populated dynamically
	assert.equal(countEls.basic.textContent, "859");
	assert.equal(countEls.intermediate.textContent, "2,949");
	assert.equal(countEls.advanced.textContent, "4,290");

	// Initial Basic sample renders real <mark> cuts and preserves protected tokens
	const basicMarks = outputEl.children.filter((c) => c.tagName === "MARK");
	assert.ok(basicMarks.length > 0, "Companion playground must render <mark> elements");
	assert.ok(outputEl.textContent.includes("Peple"), "Sample 'People' should cut to 'Peple'");
	assert.ok(outputEl.textContent.includes("JavaScript"), "Mixed-case JavaScript stays untouched");
	assert.ok(outputEl.textContent.includes("https://www.cutspel.com"), "URL stays untouched");
	assert.ok(outputEl.textContent.includes("WHO"), "Short acronym WHO stays untouched");
	assert.match(statsEl.textContent, /^\d+ words? cut · \d+ letters? saved$/);
	const basicCutCount = Number(statsEl.textContent.match(/^(\d+)/)[1]);

	// Switching to Advanced increases cut count
	tierBtns[2].dispatch("click");
	assert.equal(tierBtns[2].getAttribute("aria-checked"), "true");
	const advCutCount = Number(statsEl.textContent.match(/^(\d+)/)[1]);
	assert.ok(advCutCount > basicCutCount, `Advanced (${advCutCount}) should cut more than Basic (${basicCutCount})`);

	// Typing custom input updates live, and Reset restores sample
	inputEl.value = "People read through tough books.";
	inputEl.dispatch("input");
	assert.ok(outputEl.textContent.includes("Peple"));
	assert.ok(outputEl.textContent.includes("thru"));
	resetBtn.dispatch("click");
	assert.ok(inputEl.value.includes("https://www.cutspel.com"));
});
