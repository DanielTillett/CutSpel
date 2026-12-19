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

test("Safari Xcode project resources, versions, deployment targets, entitlements, and iOS icon meet App Store requirements", async () => {
	const { SAFARI_FILES, buildSafariManifest } = await import("../scripts/build-dist.mjs");
	const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
	const expectedSafariManifest = JSON.stringify(buildSafariManifest(chromeManifest), null, 4) + "\n";

	const xcodeResourcesDir = path.join(ROOT, "safari", "CutSpel", "Shared (Extension)", "Resources");
	const projectPath = path.join(ROOT, "safari", "CutSpel", "CutSpel.xcodeproj", "project.xcproj");
	const projectRaw = fs.readFileSync(projectPath, "utf8");

	// Every Safari runtime file + manifest exists in Xcode Resources and matches source byte-for-byte
	const expectedSet = new Set([...SAFARI_FILES, "manifest.json"]);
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
	assert.equal(
		fs.readFileSync(path.join(xcodeResourcesDir, "manifest.json"), "utf8"),
		expectedSafariManifest,
		"Xcode manifest.json out of sync with buildSafariManifest()"
	);

	// No stale/unmanaged files inside Xcode Resources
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
	assert.deepEqual(actualFiles.sort(), Array.from(expectedSet).sort());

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

	// iOS 1024x1024 AppIcon must be RGB (colorType === 2, NO alpha channel — ITMS-90717)
	const iconBuf = fs.readFileSync(
		path.join(
			ROOT,
			"safari",
			"CutSpel",
			"Shared (App)",
			"Assets.xcassets",
			"AppIcon.appiconset",
			"universal-icon-1024@1x.png"
		)
	);
	assert.equal(iconBuf.readUInt32BE(16), 1024);
	assert.equal(iconBuf.readUInt32BE(20), 1024);
	assert.equal(iconBuf[25], 2, "iOS 1024px AppIcon PNG must have colorType 2 (RGB, no alpha)");
});
