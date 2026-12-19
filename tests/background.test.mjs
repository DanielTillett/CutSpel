import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createMockChrome({
	initialLocal = {},
	initialSync = null,
	emitStorageEvents = false,
	failSyncWrites = false,
	hasAllSites = false,
	failNextRegister = false,
	restrictedTabs = new Set(),
	extensionOrigin = "chrome-extension://testid/",
	platformOs = "mac",
} = {}) {
	const local = { ...initialLocal };
	const syncStore = initialSync ? { ...initialSync } : null;
	const session = {};
	const registeredScripts = new Map();
	const actionState = new Map();
	const executedScripts = [];
	const menuState = new Map();
	const createdTabs = [];
	const messageListeners = [];
	const storageListeners = [];
	let popupUrl = "";
	let registerShouldFail = failNextRegister;
	let syncShouldFail = failSyncWrites;
	let syncGetShouldFail = false;
	let localWriteCount = 0;
	let syncWriteCount = 0;

	function emitChanges(area, changes) {
		if (!emitStorageEvents || Object.keys(changes).length === 0) return;
		for (const fn of storageListeners) {
			fn(changes, area);
		}
	}

	const chromeApi = {
		runtime: {
			lastError: null,
			getURL: (rel) => `${extensionOrigin}${rel || ""}`,
			getPlatformInfo: async () => ({ os: platformOs }),
			onInstalled: { addListener() {} },
			onStartup: { addListener() {} },
			onMessage: {
				addListener(fn) {
					messageListeners.push(fn);
				},
			},
		},
		permissions: {
			contains: async () => hasAllSites,
			onRemoved: { addListener() {} },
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
					localWriteCount++;
					const changes = {};
					for (const [k, v] of Object.entries(obj)) {
						changes[k] = { oldValue: local[k], newValue: v };
						local[k] = v;
					}
					emitChanges("local", changes);
				},
				remove: async (keys) => {
					for (const k of Array.isArray(keys) ? keys : [keys]) {
						delete local[k];
					}
				},
			},
			...(syncStore
				? {
						sync: {
							get: async (keys) => {
								if (syncGetShouldFail) {
									throw new Error("Transient sync read failure");
								}
								const out = {};
								for (const k of Array.isArray(keys) ? keys : [keys]) {
									if (k in syncStore) out[k] = syncStore[k];
								}
								return out;
							},
							set: async (obj) => {
								syncWriteCount++;
								if (syncShouldFail) {
									throw new Error("QUOTA_BYTES quota exceeded");
								}
								const changes = {};
								for (const [k, v] of Object.entries(obj)) {
									changes[k] = { oldValue: syncStore[k], newValue: v };
									syncStore[k] = v;
								}
								emitChanges("sync", changes);
							},
						},
				  }
				: {}),
			session: {
				get: async (key) => {
					if (key === null || key === undefined) {
						return { ...session };
					}
					return key in session ? { [key]: session[key] } : {};
				},
				set: async (obj) => Object.assign(session, obj),
				remove: async (key) => delete session[key],
			},
			onChanged: {
				addListener(fn) {
					storageListeners.push(fn);
				},
			},
		},
		scripting: {
			getRegisteredContentScripts: async ({ ids }) =>
				ids.map((id) => registeredScripts.get(id)).filter(Boolean),
			registerContentScripts: async (scripts) => {
				if (registerShouldFail) {
					registerShouldFail = false;
					throw new Error("Transient registration failure");
				}
				for (const s of scripts) {
					if (registeredScripts.has(s.id)) {
						throw new Error("Duplicate script ID");
					}
					registeredScripts.set(s.id, structuredClone(s));
				}
			},
			updateContentScripts: async (scripts) => {
				for (const s of scripts) {
					registeredScripts.set(s.id, structuredClone(s));
				}
			},
			unregisterContentScripts: async ({ ids }) => {
				for (const id of ids) registeredScripts.delete(id);
			},
			executeScript: async (injection) => {
				if (restrictedTabs.has(injection.target.tabId)) {
					throw new Error("Cannot access a chrome:// URL");
				}
				executedScripts.push(injection);
				return [];
			},
		},
		action: {
			setIcon: async ({ tabId, path: iconPath }) => {
				const cur = actionState.get(tabId) || {};
				actionState.set(tabId, { ...cur, icon: iconPath });
			},
			setBadgeText: async ({ tabId, text }) => {
				const cur = actionState.get(tabId) || {};
				actionState.set(tabId, { ...cur, badge: text });
			},
			setBadgeBackgroundColor: async ({ tabId, color }) => {
				const cur = actionState.get(tabId) || {};
				actionState.set(tabId, { ...cur, badgeBg: color });
			},
			setBadgeTextColor: async ({ tabId, color }) => {
				const cur = actionState.get(tabId) || {};
				actionState.set(tabId, { ...cur, badgeColor: color });
			},
			setTitle: async ({ tabId, title }) => {
				const cur = actionState.get(tabId) || {};
				actionState.set(tabId, { ...cur, title });
			},
			setPopup: async ({ popup }) => {
				popupUrl = popup;
			},
			onClicked: { addListener() {} },
		},
		tabs: {
			sendMessage: async () => {
				throw new Error("Receiving end does not exist");
			},
			query: async () => [{ id: 1, active: true, url: "https://news.ycombinator.com/" }],
			create: async (opts) => {
				createdTabs.push(opts);
				return { id: 999, ...opts };
			},
			onUpdated: { addListener() {} },
			onRemoved: { addListener() {} },
			onReplaced: { addListener() {} },
			onActivated: { addListener() {} },
		},
		windows: {
			onFocusChanged: { addListener() {} },
		},
		contextMenus: {
			removeAll: (cb) => {
				menuState.clear();
				if (cb) cb();
			},
			create: (props, cb) => {
				menuState.set(props.id, { ...props });
				if (cb) cb();
			},
			update: (id, props, cb) => {
				const cur = menuState.get(id) || {};
				menuState.set(id, { ...cur, ...props });
				if (cb) cb();
			},
			onClicked: { addListener() {} },
		},
	};

	async function sendRuntimeMessage(message, sender = {}) {
		for (const fn of messageListeners) {
			let settled = false;
			let resolveReply;
			const replyPromise = new Promise((resolve) => {
				resolveReply = (val) => {
					if (!settled) {
						settled = true;
						resolve(val);
					}
				};
			});
			const keepOpen = fn(message, sender, resolveReply);
			if (keepOpen === true || settled) {
				return await replyPromise;
			}
		}
		return undefined;
	}

	return {
		chromeApi,
		local,
		syncStore,
		session,
		registeredScripts,
		actionState,
		executedScripts,
		menuState,
		createdTabs,
		sendRuntimeMessage,
		setSyncShouldFail: (v) => {
			syncShouldFail = v;
		},
		setSyncGetShouldFail: (v) => {
			syncGetShouldFail = v;
		},
		getWriteCounts: () => ({ localWriteCount, syncWriteCount }),
		getPopupUrl: () => popupUrl,
	};
}

function loadSW(opts) {
	const ctx = { URL, Promise, Date, Map, Set, Object, Array, Number, Boolean, String, Math, RegExp };
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "lib/hosts.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "background.js"), "utf8"), ctx);
	const mock = createMockChrome(opts);
	const sw = ctx.__CUTSPEL_CREATE_SW(mock.chromeApi, ctx.__CUTSPEL_HOSTS);
	return { sw, hostsLib: ctx.__CUTSPEL_HOSTS, ...mock };
}

test("lib/hosts.js enforces label-boundary matching and rejects spoofed google domains", () => {
	const { hostsLib } = loadSW();
	const list = ["google.*", "docs.example.com"];

	assert.equal(hostsLib.matchesExcludedHost("google.com", list), true);
	assert.equal(hostsLib.matchesExcludedHost("www.google.com.au", list), true);
	assert.equal(hostsLib.matchesExcludedHost("mail.google.co.uk", list), true);
	assert.equal(hostsLib.matchesExcludedHost("google.de", list), true);
	// Must NEVER match spoofed domains
	assert.equal(hostsLib.matchesExcludedHost("google.evil.example", list), false);
	assert.equal(hostsLib.matchesExcludedHost("notgoogle.com", list), false);

	assert.equal(hostsLib.matchesExcludedHost("docs.example.com", list), true);
	assert.equal(hostsLib.matchesExcludedHost("sub.docs.example.com", list), true);
	assert.equal(hostsLib.matchesExcludedHost("example.com", list), false);
	assert.equal(hostsLib.matchesExcludedHost("fakedocs.example.com", list), false);

	assert.equal(hostsLib.normalizeHostPattern("https://Example.COM/foo?bar=1"), "example.com");
	assert.equal(hostsLib.normalizeHostPattern("http://localhost:3000/app"), "localhost");
	assert.equal(hostsLib.normalizeHostPattern("http://127.0.0.1:8080/"), "127.0.0.1");
	assert.equal(hostsLib.normalizeHostPattern("not a valid host!"), null);

	// localhost and IPv4 must NOT emit invalid wildcard subdomain patterns (*://*.127.0.0.1/*)
	const ipMatches = hostsLib.buildExcludeMatches(["localhost", "127.0.0.1", "example.com"]);
	assert.ok(ipMatches.includes("*://localhost/*"));
	assert.ok(!ipMatches.includes("*://*.localhost/*"));
	assert.ok(ipMatches.includes("*://127.0.0.1/*"));
	assert.ok(!ipMatches.includes("*://*.127.0.0.1/*"));
	assert.ok(ipMatches.includes("*://*.example.com/*"));
});

test("onInstalled migrates legacy cutspel_basic and respects uppercase legacy OFF runmode", async () => {
	const { sw, local } = loadSW({
		initialLocal: {
			cutspel_basic: "-1",
			cutspel_runmode: "OFF",
			cutspel_words: [["the", "th", true]],
		},
		hasAllSites: true,
	});

	await sw.handleInstalled({ reason: "update" });

	assert.equal(local.cutspel_mode, "advanced");
	assert.equal(local.cutspel_auto, false); // respected legacy OFF!
	assert.equal(local.cutspel_show_badge, true);
	assert.deepEqual(local.cutspel_excluded_hosts, ["google.*"]);
	assert.equal("cutspel_words" in local, false);
	assert.equal("cutspel_runmode" in local, false);
	assert.equal("cutspel_basic" in local, false);
});

test("syncAutoScript serializes concurrent calls without Duplicate script ID and recovers from errors", async () => {
	const { sw, registeredScripts } = loadSW({
		initialLocal: { cutspel_auto: true, cutspel_excluded_hosts: ["google.*"] },
		hasAllSites: true,
		failNextRegister: true,
	});

	// First fails transiently; second & third run concurrently and must succeed without poisoning queue
	await Promise.all([sw.syncAutoScript(), sw.syncAutoScript(), sw.syncAutoScript()]);

	const script = registeredScripts.get("cutspel-auto");
	assert.ok(script, "cutspel-auto should be registered after recovery");
	assert.equal(script.allFrames, true);
	assert.equal(script.matchOriginAsFallback, true);
	assert.ok(script.excludeMatches.includes("*://google.com.au/*"));
});

test("multi-frame reports aggregate without races, ignore prerender, and format badges cleanly", async () => {
	const { sw, actionState } = loadSW({
		initialLocal: { cutspel_show_badge: true },
	});

	// Simultaneous reports from frame 0, child frame 5, and a prerendered frame 9
	await Promise.all([
		sw.handleStateReport(
			{ action: "cutspel_state", cut: true, count: 1200, source: "manual" },
			{ tab: { id: 7 }, frameId: 0, documentId: "doc-top", documentLifecycle: "active" }
		),
		sw.handleStateReport(
			{ action: "cutspel_state", cut: true, count: 40, source: "manual" },
			{ tab: { id: 7 }, frameId: 5, documentId: "doc-child", documentLifecycle: "active" }
		),
		sw.handleStateReport(
			{ action: "cutspel_state", cut: true, count: 9999, source: "auto" },
			{ tab: { id: 7 }, frameId: 9, documentId: "doc-pre", documentLifecycle: "prerender" }
		),
	]);

	const ui = actionState.get(7);
	assert.deepEqual(structuredClone(ui.icon), { 16: "ON16.png", 32: "ON32.png" });
	assert.equal(ui.badge, "1.2k"); // 1240 -> 1.2k (prerendered 9999 ignored!)
	assert.equal(ui.title, "CutSpel: 1,240 words cut — click to restore");

	// Disabling badge hides badge text immediately while keeping icon & tooltip
	sw.handleStorageChanged({ cutspel_show_badge: { newValue: false } }, "local");
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(actionState.get(7).badge, "");
	assert.deepEqual(structuredClone(actionState.get(7).icon), { 16: "ON16.png", 32: "ON32.png" });
});

test("manual action click injects without matchOriginAsFallback and handles restricted pages cleanly", async () => {
	const { sw, executedScripts, actionState } = loadSW({
		initialLocal: { cutspel_mode: "advanced" },
		restrictedTabs: new Set([99]),
	});

	await sw.handleActionClick({ id: 42 });
	assert.equal(executedScripts.length, 2);
	assert.deepEqual(structuredClone(executedScripts[0].target), { tabId: 42, allFrames: true });
	assert.equal("matchOriginAsFallback" in executedScripts[0], false);
	assert.deepEqual(structuredClone(executedScripts[1].args.slice(0, 2)), [true, "advanced"]);

	// Second click sets explicit desired=false
	await sw.handleActionClick({ id: 42 });
	assert.deepEqual(structuredClone(executedScripts[3].args.slice(0, 2)), [false, "advanced"]);

	// Restricted chrome:// page sets helpful tooltip without throwing
	await sw.handleActionClick({ id: 99 });
	assert.equal(actionState.get(99).title, "CutSpel cannot run on this browser page");
});

test("context menu toggles exact hostname and removes matching wildcard google.*", async () => {
	const { sw, local } = loadSW({
		initialLocal: { cutspel_excluded_hosts: ["google.*"] },
	});

	// Clicking on a Google AU page removes matching google.* pattern
	await sw.handleContextMenuClick(
		{ menuItemId: "cutspel-exclude-site" },
		{ id: 1, url: "https://www.google.com.au/search?q=cutspel" }
	);
	assert.deepEqual(structuredClone(local.cutspel_excluded_hosts), []);

	// Clicking on example.com adds example.com
	await sw.handleContextMenuClick(
		{ menuItemId: "cutspel-exclude-site" },
		{ id: 1, url: "https://example.com/article" }
	);
	assert.deepEqual(structuredClone(local.cutspel_excluded_hosts), ["example.com"]);
});

test("navigation resets previous-document child counts, ignores stale pagehide, and badge toggle survives SW restart", async () => {
	const { sw, session, actionState } = loadSW({
		initialLocal: { cutspel_show_badge: true },
	});

	// Document 1 has frame 0 (2 words) + child frame 3 (5 words) = 7 words
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 2, source: "auto" },
		{ tab: { id: 11 }, frameId: 0, documentId: "doc-1", documentLifecycle: "active" }
	);
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 5, source: "auto" },
		{ tab: { id: 11 }, frameId: 3, documentId: "doc-1-child", documentLifecycle: "active" }
	);
	assert.equal(actionState.get(11).badge, "7");

	// Document 2 commits immediately with 1 word: must NOT keep doc-1's child count of 5!
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 1, source: "auto" },
		{ tab: { id: 11 }, frameId: 0, documentId: "doc-2", documentLifecycle: "active" }
	);
	assert.equal(actionState.get(11).badge, "1");

	// Late pagehide from doc-1 must NOT clear doc-2!
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: false, count: 0, source: "auto" },
		{ tab: { id: 11 }, frameId: 0, documentId: "doc-1", documentLifecycle: "active" }
	);
	assert.deepEqual(structuredClone(actionState.get(11).icon), { 16: "ON16.png", 32: "ON32.png" });
	assert.equal(actionState.get(11).badge, "1");

	// Simulate SW restart: preload persisted session entry for tab 22 not in memory
	session.tab_22 = {
		topDocId: "doc-22",
		cut: true,
		source: "manual",
		frames: { 0: { docId: "doc-22", count: 88, updatedAt: Date.now() } },
	};
	sw.handleStorageChanged({ cutspel_show_badge: { newValue: false } }, "local");
	await new Promise((r) => setTimeout(r, 15));
	assert.equal(actionState.get(22).badge, "");
	assert.deepEqual(structuredClone(actionState.get(22).icon), { 16: "ON16.png", 32: "ON32.png" });
});

test("child-first navigation report after pagehide is preserved when new top frame reports, and menu labels matching wildcard", async () => {
	const { sw, actionState, menuState, chromeApi } = loadSW({
		initialLocal: { cutspel_show_badge: true, cutspel_excluded_hosts: ["google.*"] },
	});

	// Old page (doc-1) had top + child, then fires pagehide
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 10, source: "auto" },
		{ tab: { id: 33 }, frameId: 0, documentId: "doc-1", documentLifecycle: "active" }
	);
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 5, source: "auto" },
		{ tab: { id: 33 }, frameId: 2, documentId: "doc-1-child", documentLifecycle: "active" }
	);
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: false, count: 0, source: "auto", reason: "pagehide" },
		{ tab: { id: 33 }, frameId: 0, documentId: "doc-1", documentLifecycle: "active" }
	);

	// New page (doc-2): child iframe reports 40 words BEFORE frame 0 reports 3 words (even in same ms!)
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 40, source: "auto" },
		{ tab: { id: 33 }, frameId: 4, documentId: "doc-2-child", documentLifecycle: "active" }
	);
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 3, source: "auto" },
		{ tab: { id: 33 }, frameId: 0, documentId: "doc-2", documentLifecycle: "active" }
	);
	assert.equal(actionState.get(33).badge, "43");

	// Context menu clearly communicates matching wildcard pattern and supports right-click mode switch
	chromeApi.tabs.query = async () => [{ id: 1, active: true, url: "https://mail.google.com.au/" }];
	await sw.handleInstalled({ reason: "install" });
	assert.equal(menuState.get("cutspel-exclude-site").title, "Never cut google.*");
	assert.equal(menuState.get("cutspel-exclude-site").checked, true);

	await sw.handleContextMenuClick({ menuItemId: "cutspel-mode-intermediate" }, { id: 1 });
	assert.equal(menuState.get("cutspel-mode-intermediate").checked, true);
	assert.equal(menuState.get("cutspel-mode-basic").checked, false);
});

test("buildFirefoxManifest emits valid Gecko MV3 manifest with background scripts, 140.0/142.0 mins, data_collection_permissions, and options_ui", async () => {
	const { buildFirefoxManifest } = await import("../scripts/build-dist.mjs");
	const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
	const ff = buildFirefoxManifest(chromeManifest);

	assert.equal("minimum_chrome_version" in ff, false);
	assert.equal(ff.browser_specific_settings.gecko.id, "cutspel@cutspel.com");
	assert.equal(ff.browser_specific_settings.gecko.strict_min_version, "140.0");
	assert.equal(ff.browser_specific_settings.gecko_android.strict_min_version, "142.0");
	assert.deepEqual(ff.browser_specific_settings.gecko.data_collection_permissions, {
		required: ["none"],
	});
	assert.deepEqual(ff.background, { scripts: ["lib/hosts.js", "background.js"] });
	assert.deepEqual(ff.options_ui, { page: "options.html", open_in_tab: true });
	assert.equal("options_page" in ff, false);
	assert.equal(ff.commands._execute_action.suggested_key.default, "Alt+Shift+C");
});

test("Firefox fallback message.docId isolates navigations and late pagehide even without sender.documentId", async () => {
	const { sw, actionState } = loadSW({ initialLocal: { cutspel_show_badge: true } });

	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 4, source: "auto", docId: "ff-doc-1" },
		{ tab: { id: 55 }, frameId: 0 }
	);
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 9, source: "auto", docId: "ff-doc-1-child" },
		{ tab: { id: 55 }, frameId: 2 }
	);
	assert.equal(actionState.get(55).badge, "13");

	await sw.handleStateReport(
		{ action: "cutspel_state", cut: true, count: 2, source: "auto", docId: "ff-doc-2" },
		{ tab: { id: 55 }, frameId: 0 }
	);
	assert.equal(actionState.get(55).badge, "2");

	// Late pagehide from ff-doc-1 must NOT clear ff-doc-2
	await sw.handleStateReport(
		{ action: "cutspel_state", cut: false, count: 0, source: "auto", reason: "pagehide", docId: "ff-doc-1" },
		{ tab: { id: 55 }, frameId: 0 }
	);
	assert.equal(actionState.get(55).badge, "2");
	assert.deepEqual(structuredClone(actionState.get(55).icon), { 16: "ON16.png", 32: "ON32.png" });
});

test("buildSafariManifest emits Safari MV3 manifests (macOS 1-click and iOS static default_popup) with strict_min_version 16.4", async () => {
	const { buildSafariManifest } = await import("../scripts/build-dist.mjs");
	const chromeManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
	const sfMac = buildSafariManifest(chromeManifest, { platform: "macos" });
	const sfIos = buildSafariManifest(chromeManifest, { platform: "ios" });

	assert.equal("minimum_chrome_version" in sfMac, false);
	assert.equal("options_page" in sfMac, false);
	assert.deepEqual(sfMac.options_ui, { page: "options.html" });
	assert.deepEqual(sfMac.background, { service_worker: "background.js" });
	assert.equal(sfMac.browser_specific_settings.safari.strict_min_version, "16.4");
	assert.equal("default_popup" in sfMac.action, false);
	assert.equal(sfIos.action.default_popup, "popup.html");
});

test("storage.sync converges without loops under conflicting edits, survives quota failures, preserves newer cloud settings on update, and is skipped on Safari", async () => {
	// 1. Fresh install pulls synced preferences and keeps cutspel_auto device-local
	const dev2 = loadSW({
		initialSync: {
			cutspel_mode: "intermediate",
			cutspel_show_badge: false,
			cutspel_excluded_hosts: ["google.*", "docs.example.com"],
			cutspel_ignored_words: ["apple", "reading"],
			cutspel_auto: true,
			cutspel_sync_ts: 1000,
		},
		emitStorageEvents: true,
	});
	dev2.sw.wireListeners();
	await dev2.sw.handleInstalled({ reason: "install" });
	assert.equal(dev2.local.cutspel_mode, "intermediate");
	assert.equal(dev2.local.cutspel_show_badge, false);
	assert.deepEqual(Array.from(dev2.local.cutspel_excluded_hosts), ["google.*", "docs.example.com"]);
	assert.deepEqual(Array.from(dev2.local.cutspel_ignored_words), ["apple", "reading"]);
	assert.equal(dev2.local.cutspel_auto, false);

	// 2. Simultaneous conflicting edits on local & sync converge cleanly with bounded writes (ZERO endless loop)
	const beforeCounts = dev2.getWriteCounts();
	await Promise.all([
		dev2.chromeApi.storage.local.set({ cutspel_mode: "advanced" }),
		dev2.chromeApi.storage.sync.set({ cutspel_mode: "basic", cutspel_sync_ts: 1001 }),
	]);
	await new Promise((r) => setTimeout(r, 40));
	assert.equal(dev2.local.cutspel_mode, dev2.syncStore.cutspel_mode);
	const afterCounts = dev2.getWriteCounts();
	assert.ok(afterCounts.localWriteCount - beforeCounts.localWriteCount < 8, "Local writes must stay bounded");
	assert.ok(afterCounts.syncWriteCount - beforeCounts.syncWriteCount < 6, "Sync writes must stay bounded");

	// 3. Quota failure preserves local preferences across startup and retries upload once quota clears
	dev2.setSyncShouldFail(true);
	await dev2.chromeApi.storage.local.set({ cutspel_excluded_hosts: ["google.*", "newsite.org"] });
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(dev2.local.cutspel_sync_dirty, true);
	// Simulate restart reconciliation while quota still failing -> must NOT revert local to stale cloud list
	await dev2.sw.reconcileCloudSync({ trigger: "startup" });
	assert.deepEqual(Array.from(dev2.local.cutspel_excluded_hosts), ["google.*", "newsite.org"]);
	// Quota clears -> startup reconcile retries pushing local to cloud
	dev2.setSyncShouldFail(false);
	await dev2.sw.reconcileCloudSync({ trigger: "startup" });
	assert.deepEqual(Array.from(dev2.syncStore.cutspel_excluded_hosts), ["google.*", "newsite.org"]);
	assert.equal(dev2.local.cutspel_sync_dirty, false);

	// 4. Legacy update missing cutspel_ignored_words must NOT let default seeding overwrite newer cloud settings
	const updater = loadSW({
		initialLocal: {
			cutspel_mode: "basic",
			cutspel_show_badge: true,
			cutspel_excluded_hosts: ["google.*"],
			// intentionally missing cutspel_ignored_words and cutspel_sync_ts (legacy v1.1 profile)
		},
		initialSync: {
			cutspel_mode: "advanced",
			cutspel_show_badge: false,
			cutspel_excluded_hosts: ["google.*", "work.example.com"],
			cutspel_ignored_words: ["swift"],
			cutspel_sync_ts: 9999,
		},
		emitStorageEvents: true,
	});
	updater.sw.wireListeners();
	await updater.sw.handleInstalled({ reason: "update" });
	assert.equal(updater.local.cutspel_mode, "advanced");
	assert.equal(updater.syncStore.cutspel_mode, "advanced");
	assert.deepEqual(Array.from(updater.local.cutspel_ignored_words), ["swift"]);
	assert.deepEqual(Array.from(updater.syncStore.cutspel_ignored_words), ["swift"]);

	// 5. Failed sync.get() during local edit still marks dirty & preserves local edit across startup
	dev2.setSyncGetShouldFail(true);
	await dev2.chromeApi.storage.local.set({ cutspel_ignored_words: ["apple", "keepme"] });
	await new Promise((r) => setTimeout(r, 25));
	assert.equal(dev2.local.cutspel_sync_dirty, true);
	dev2.setSyncGetShouldFail(false);
	await dev2.sw.reconcileCloudSync({ trigger: "startup" });
	assert.deepEqual(Array.from(dev2.local.cutspel_ignored_words), ["apple", "keepme"]);
	assert.deepEqual(Array.from(dev2.syncStore.cutspel_ignored_words), ["apple", "keepme"]);
	assert.equal(dev2.local.cutspel_sync_dirty, false);

	// 6. Safari runtime skips storage.sync completely (Apple does not sync storage.sync across iCloud)
	const safari = loadSW({
		initialLocal: { cutspel_mode: "basic" },
		initialSync: { cutspel_mode: "advanced", cutspel_sync_ts: 99999 },
		extensionOrigin: "safari-web-extension://test-safari-nosync/",
		platformOs: "mac",
		emitStorageEvents: true,
	});
	safari.sw.wireListeners();
	await safari.sw.handleInstalled({ reason: "install" });
	assert.equal(safari.local.cutspel_mode, "basic");
	assert.equal(safari.getWriteCounts().syncWriteCount, 0);
});

test("Safari runtime omits matchOriginAsFallback, exposes page/selection/link menu, handles iPadOS/missing APIs, and returns structured popup toggle errors", async () => {
	// macOS Safari: no popup, page/selection/link context menu with Options item, no matchOriginAsFallback
	const mac = loadSW({
		initialLocal: { cutspel_auto: true },
		hasAllSites: true,
		extensionOrigin: "safari-web-extension://test-safari-id/",
		platformOs: "mac",
	});
	mac.sw.wireListeners();
	await mac.sw.handleInstalled({ reason: "install" });
	assert.equal(mac.getPopupUrl(), "");
	assert.equal(mac.registeredScripts.has("cutspel-auto"), true);
	assert.equal("matchOriginAsFallback" in mac.registeredScripts.get("cutspel-auto"), false);
	assert.deepEqual(Array.from(mac.menuState.get("cutspel-root").contexts), ["page", "selection", "link"]);
	assert.equal(mac.menuState.get("cutspel-open-options").title, "Options & Playground…");

	await mac.sw.handleContextMenuClick({ menuItemId: "cutspel-open-options" }, { id: 1 });
	assert.equal(mac.createdTabs.length, 1);
	assert.equal(mac.createdTabs[0].url, "safari-web-extension://test-safari-id/options.html");

	// macOS Safari never overrides its static 1-click toggle even if contextMenus is absent or platformInfo is empty
	const macNoMenu = loadSW({
		extensionOrigin: "safari-web-extension://test-mac-nomenu/",
		platformOs: "",
	});
	macNoMenu.chromeApi.contextMenus = undefined;
	await macNoMenu.sw.configurePlatformAction();
	assert.equal(macNoMenu.getPopupUrl(), "");

	// iPadOS runtime fallback still enables popup.html
	const ipad = loadSW({
		extensionOrigin: "safari-web-extension://test-ipad-id/",
		platformOs: "ipados",
	});
	await ipad.sw.configurePlatformAction();
	assert.equal(ipad.getPopupUrl(), "popup.html");

	// iOS Safari: full onMessage round-trip for cutspel_popup_status & cutspel_popup_toggle (success & permission failure)
	const ios = loadSW({
		extensionOrigin: "safari-web-extension://test-ios-id/",
		platformOs: "ios",
		restrictedTabs: new Set([77]),
	});
	ios.sw.wireListeners();
	await ios.sw.handleInstalled({ reason: "install" });
	assert.equal(ios.getPopupUrl(), "popup.html");

	const st1 = await ios.sendRuntimeMessage({
		action: "cutspel_popup_status",
		tabId: 1,
		url: "https://example.com/article",
	});
	assert.equal(st1.ok, true);
	assert.equal(st1.cut, false);
	assert.equal(st1.restricted, false);

	const tog1 = await ios.sendRuntimeMessage({
		action: "cutspel_popup_toggle",
		tabId: 1,
		url: "https://example.com/article",
	});
	assert.equal(tog1.ok, true);
	assert.equal(tog1.cut, true);

	// Permission-denied injection on an https URL returns actionable Safari error (not "restricted")
	const denied = await ios.sendRuntimeMessage({
		action: "cutspel_popup_toggle",
		tabId: 77,
		url: "https://blocked.example.com/",
	});
	assert.equal(denied.ok, false);
	assert.equal(denied.errorType, "permission");
	assert.match(denied.error, /Safari/i);
	assert.equal(denied.restricted, false);

	// Older Safari without scripting.registerContentScripts returns structured error via cutspel_sync_auto
	const legacySafari = loadSW({
		initialLocal: { cutspel_auto: true },
		hasAllSites: true,
		extensionOrigin: "safari-web-extension://test-old-safari/",
		platformOs: "mac",
	});
	legacySafari.chromeApi.scripting.registerContentScripts = undefined;
	legacySafari.sw.wireListeners();
	const syncRes = await legacySafari.sendRuntimeMessage({ action: "cutspel_sync_auto" });
	assert.equal(syncRes.ok, false);
	assert.match(syncRes.error, /16\.4/);
});
