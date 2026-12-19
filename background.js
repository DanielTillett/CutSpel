/*
    Copyright (c) 2014 Daniel Tillett & Junling Guo

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in
    all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
    THE SOFTWARE.

    CutSpel MV3 service worker (v1.2).
*/

if (typeof importScripts === "function") {
	importScripts("lib/hosts.js");
}

(function() {
	const ALL_SITES = { origins: ["<all_urls>"] };
	const AUTO_SCRIPT_ID = "cutspel-auto";
	const SAFARI_ROOT_MENU_ID = "cutspel-root";
	const CONTEXT_MENU_ID = "cutspel-exclude-site";
	const OPTIONS_MENU_ID = "cutspel-open-options";
	const MODE_MENU_PARENT_ID = "cutspel-mode-parent";
	const MODE_MENU_IDS = Object.freeze({
		basic: "cutspel-mode-basic",
		intermediate: "cutspel-mode-intermediate",
		advanced: "cutspel-mode-advanced",
	});
	const ICON_ON = Object.freeze({ 16: "ON16.png", 32: "ON32.png" });
	const ICON_OFF = Object.freeze({ 16: "OFF16.png", 32: "OFF32.png" });
	const SHARED_FILES = ["words.js", "lib/hosts.js", "lib/cutter.js", "content-script.js"];
	const AUTO_FILES = [...SHARED_FILES, "auto-entry.js"];
	const SYNCED_KEYS = Object.freeze([
		"cutspel_mode",
		"cutspel_show_badge",
		"cutspel_excluded_hosts",
		"cutspel_ignored_words",
	]);
	const SYNC_TS_KEY = "cutspel_sync_ts";
	const SYNC_DIRTY_KEY = "cutspel_sync_dirty";
	const LOCAL_SYNC_READ_KEYS = Object.freeze([...SYNCED_KEYS, SYNC_TS_KEY, SYNC_DIRTY_KEY]);
	const CLOUD_SYNC_READ_KEYS = Object.freeze([...SYNCED_KEYS, SYNC_TS_KEY]);
	const BADGE_BG_COLOR = "#2e7d32";
	const BADGE_TEXT_COLOR = "#ffffff";

	function resolveMode(settings) {
		const m = settings && settings.cutspel_mode;
		if (m === "basic" || m === "intermediate" || m === "advanced") {
			return m;
		}
		return settings && settings.cutspel_basic === "-1" ? "advanced" : "basic";
	}

	function formatBadge(count) {
		if (!count || count <= 0) return "";
		if (count < 1000) return String(count);
		if (count < 10000) {
			return (count / 1000).toFixed(1).replace(/\.0$/, "") + "k";
		}
		return Math.floor(count / 1000) + "k";
	}

	function formatTooltip(cut, count) {
		if (!cut) {
			return "CutSpel: click to cut this page";
		}
		if (count > 0) {
			const unit = count === 1 ? "word" : "words";
			return `CutSpel: ${count.toLocaleString("en-US")} ${unit} cut — click to restore`;
		}
		return "CutSpel: page cut — click to restore";
	}

	function arraysEqual(a, b) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
			return false;
		}
		for (let i = 0; i < a.length; i++) {
			if (a[i] !== b[i]) return false;
		}
		return true;
	}

	function valuesEqual(a, b) {
		if (a === b) return true;
		if (Array.isArray(a) && Array.isArray(b)) {
			return arraysEqual(a, b);
		}
		return false;
	}

	function isSafariRuntime(chromeApi) {
		try {
			if (chromeApi && chromeApi.runtime && typeof chromeApi.runtime.getURL === "function") {
				return String(chromeApi.runtime.getURL("")).startsWith("safari-web-extension://");
			}
		} catch {
			// ignore
		}
		return false;
	}

	function getPlatformInfoSafe(chromeApi) {
		if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.getPlatformInfo !== "function") {
			return Promise.resolve(null);
		}
		return new Promise((resolve) => {
			try {
				let settled = false;
				const done = (info) => {
					if (!settled) {
						settled = true;
						resolve(info || null);
					}
				};
				const ret = chromeApi.runtime.getPlatformInfo(done);
				if (ret && typeof ret.then === "function") {
					ret.then(done, () => done(null));
				}
			} catch {
				resolve(null);
			}
		});
	}

	function createServiceWorker(chromeApi, hostsLib) {
		const isSafari = isSafariRuntime(chromeApi);
		const tabStates = new Map(); // tabId -> { topDocId, cut, source, frames: { [frameId]: { docId, count, updatedAt } } }
		const tabQueues = new Map(); // tabId -> Promise
		let syncQueue = Promise.resolve();
		let cloudSyncQueue = Promise.resolve();
		let suppressLocalSyncPush = false;
		let cachedShowBadge = null;
		let menuRefreshSeq = 0;

		function enqueueCloudSync(task) {
			const next = cloudSyncQueue.then(task, task);
			cloudSyncQueue = next.then(() => {}, () => {});
			return next;
		}

		function sanitizeSyncedValue(key, value) {
			if (key === "cutspel_mode") {
				return value === "basic" || value === "intermediate" || value === "advanced"
					? value
					: undefined;
			}
			if (key === "cutspel_show_badge") {
				return typeof value === "boolean" ? value : undefined;
			}
			if (key === "cutspel_excluded_hosts") {
				return Array.isArray(value) ? hostsLib.normalizeHostList(value) : undefined;
			}
			if (key === "cutspel_ignored_words") {
				return Array.isArray(value)
					? value.filter((w) => typeof w === "string" && w.trim().length > 0)
					: undefined;
			}
			return undefined;
		}

		function canCloudSync() {
			// Safari's storage.sync is local-only and does not sync across iCloud; keep Safari strictly on storage.local.
			return !isSafari && Boolean(chromeApi.storage && chromeApi.storage.sync);
		}

		function extractSyncedSnapshot(obj) {
			const out = {};
			for (const key of SYNCED_KEYS) {
				const clean = sanitizeSyncedValue(key, obj && obj[key]);
				if (clean !== undefined) out[key] = clean;
			}
			return out;
		}

		function snapshotsEqual(a, b) {
			for (const key of SYNCED_KEYS) {
				if (!valuesEqual(a[key], b[key])) return false;
			}
			return true;
		}

		function hasAnySyncedKey(snap) {
			return Object.keys(snap).length > 0;
		}

		function readTs(obj) {
			return obj && typeof obj[SYNC_TS_KEY] === "number" && Number.isFinite(obj[SYNC_TS_KEY])
				? obj[SYNC_TS_KEY]
				: 0;
		}

		function reconcileCloudSync({ trigger = "reconcile" } = {}) {
			if (!canCloudSync()) {
				return Promise.resolve();
			}
			return enqueueCloudSync(async () => {
				try {
					const localData = await chromeApi.storage.local.get(LOCAL_SYNC_READ_KEYS);
					const localSnap = extractSyncedSnapshot(localData);
					const localTs = readTs(localData);
					const localDirty = Boolean(localData && localData[SYNC_DIRTY_KEY]);
					const hasLocal = hasAnySyncedKey(localSnap);

					let syncData = null;
					let syncReadFailed = false;
					try {
						syncData = await chromeApi.storage.sync.get(CLOUD_SYNC_READ_KEYS);
					} catch {
						syncReadFailed = true;
					}

					// If a local edit occurred while cloud read failed, mark dirty + stamp timestamp BEFORE returning
					// so a later startup never overwrites the user's edit with stale cloud values.
					if (syncReadFailed) {
						if (trigger === "local" && hasLocal) {
							const nextTs = Math.max(Date.now(), localTs + 1);
							await chromeApi.storage.local.set({ [SYNC_TS_KEY]: nextTs, [SYNC_DIRTY_KEY]: true });
						}
						return;
					}

					const syncSnap = extractSyncedSnapshot(syncData);
					const syncTs = readTs(syncData);
					const hasSync = hasAnySyncedKey(syncSnap);

					// Case 1: Local edit occurred (user changed a setting locally)
					if (trigger === "local") {
						if (!hasLocal) return;
						// Already converged with cloud (e.g. local write was triggered by pulling from cloud)
						if (snapshotsEqual(localSnap, syncSnap) && !localDirty) {
							if (localTs < syncTs) {
								await chromeApi.storage.local.set({ [SYNC_TS_KEY]: syncTs, [SYNC_DIRTY_KEY]: false });
							}
							return;
						}
						const nextTs = Math.max(Date.now(), localTs + 1, syncTs + 1);
						// Persist timestamp + dirty flag first so quota/offline failure never loses local edits
						await chromeApi.storage.local.set({ [SYNC_TS_KEY]: nextTs, [SYNC_DIRTY_KEY]: true });
						try {
							await chromeApi.storage.sync.set({ ...localSnap, [SYNC_TS_KEY]: nextTs });
							await chromeApi.storage.local.set({ [SYNC_DIRTY_KEY]: false });
						} catch {
							// Keep SYNC_DIRTY_KEY=true; next startup/reconcile will retry uploading localSnap
						}
						return;
					}

					// Case 2: Remote sync change or startup/install/update reconciliation
					// If an earlier local upload failed (dirty) and cloud hasn't superseded it, retry pushing local
					if (localDirty && hasLocal && localTs >= syncTs) {
						try {
							const pushTs = localTs || Math.max(Date.now(), syncTs + 1);
							await chromeApi.storage.sync.set({ ...localSnap, [SYNC_TS_KEY]: pushTs });
							await chromeApi.storage.local.set({ [SYNC_TS_KEY]: pushTs, [SYNC_DIRTY_KEY]: false });
						} catch {
							// Still offline/over quota: preserve local values intact
						}
						return;
					}

					// Fresh install or cloud has data while local is empty -> pull cloud
					if (hasSync && !hasLocal) {
						const pullTs = syncTs || Date.now();
						await chromeApi.storage.local.set({ ...syncSnap, [SYNC_TS_KEY]: pullTs, [SYNC_DIRTY_KEY]: false });
						return;
					}

					// Local has data while cloud is empty (first device / legacy upgrade) -> seed cloud
					if (hasLocal && !hasSync) {
						const seedTs = localTs || Date.now();
						await chromeApi.storage.local.set({ [SYNC_TS_KEY]: seedTs, [SYNC_DIRTY_KEY]: true });
						try {
							await chromeApi.storage.sync.set({ ...localSnap, [SYNC_TS_KEY]: seedTs });
							await chromeApi.storage.local.set({ [SYNC_DIRTY_KEY]: false });
						} catch {
							// Retry later
						}
						return;
					}

					if (!hasLocal && !hasSync) return;

					// Both have data: deterministic timestamp resolution (sync wins ties so simultaneous edits converge in 1 step)
					if (snapshotsEqual(localSnap, syncSnap)) {
						const convergedTs = Math.max(localTs, syncTs);
						if (localTs !== convergedTs || localDirty) {
							await chromeApi.storage.local.set({ [SYNC_TS_KEY]: convergedTs, [SYNC_DIRTY_KEY]: false });
						}
						return;
					}

					if (syncTs >= localTs || (syncTs === 0 && localTs === 0 && trigger !== "update")) {
						const pullTs = syncTs || Date.now();
						const mergedLocal = { ...localSnap, ...syncSnap };
						await chromeApi.storage.local.set({ ...mergedLocal, [SYNC_TS_KEY]: pullTs, [SYNC_DIRTY_KEY]: false });
					} else {
						// localTs > syncTs: push newer local snapshot to cloud
						await chromeApi.storage.local.set({ [SYNC_DIRTY_KEY]: true });
						try {
							await chromeApi.storage.sync.set({ ...localSnap, [SYNC_TS_KEY]: localTs });
							await chromeApi.storage.local.set({ [SYNC_DIRTY_KEY]: false });
						} catch {
							// Keep dirty=true for retry
						}
					}
				} catch {
					// storage.sync unavailable; local remains authoritative
				}
			});
		}

		function enqueueTab(tabId, task) {
			const prev = tabQueues.get(tabId) || Promise.resolve();
			const next = prev.then(task, task);
			tabQueues.set(tabId, next);
			next.finally(() => {
				if (tabQueues.get(tabId) === next) {
					tabQueues.delete(tabId);
				}
			});
			return next;
		}

		function sessionKey(tabId) {
			return `tab_${tabId}`;
		}

		async function getShowBadge() {
			if (cachedShowBadge !== null) {
				return cachedShowBadge;
			}
			try {
				const res = await chromeApi.storage.local.get("cutspel_show_badge");
				cachedShowBadge = res.cutspel_show_badge !== false;
			} catch {
				cachedShowBadge = true;
			}
			return cachedShowBadge;
		}

		async function loadTabState(tabId) {
			if (tabStates.has(tabId)) {
				return tabStates.get(tabId);
			}
			let state = { topDocId: null, cut: false, source: "manual", frames: {} };
			if (chromeApi.storage && chromeApi.storage.session) {
				try {
					const key = sessionKey(tabId);
					const stored = await chromeApi.storage.session.get(key);
					if (stored && stored[key]) {
						state = stored[key];
					}
				} catch {
					// ignore session read errors
				}
			}
			tabStates.set(tabId, state);
			return state;
		}

		async function saveTabState(tabId, state) {
			tabStates.set(tabId, state);
			if (chromeApi.storage && chromeApi.storage.session) {
				try {
					await chromeApi.storage.session.set({ [sessionKey(tabId)]: state });
				} catch {
					// ignore session write errors
				}
			}
		}

		async function clearTabState(tabId) {
			tabStates.delete(tabId);
			if (chromeApi.storage && chromeApi.storage.session) {
				try {
					await chromeApi.storage.session.remove(sessionKey(tabId));
				} catch {
					// ignore
				}
			}
		}

		function sumFrameCounts(state) {
			if (!state || !state.cut || !state.frames) return 0;
			let total = 0;
			for (const fid of Object.keys(state.frames)) {
				const entry = state.frames[fid];
				if (entry && typeof entry.count === "number" && entry.count > 0) {
					total += entry.count;
				}
			}
			return total;
		}

		async function renderTabAction(tabId, state) {
			const showBadge = await getShowBadge();
			const cut = Boolean(state && state.cut);
			const total = sumFrameCounts(state);
			const badgeText = cut && showBadge ? formatBadge(total) : "";

			const ops = [
				chromeApi.action.setIcon({ tabId, path: cut ? ICON_ON : ICON_OFF }),
				chromeApi.action.setBadgeText({ tabId, text: badgeText }),
				chromeApi.action.setTitle({ tabId, title: formatTooltip(cut, total) }),
			];
			if (badgeText) {
				ops.push(chromeApi.action.setBadgeBackgroundColor({ tabId, color: BADGE_BG_COLOR }));
				if (typeof chromeApi.action.setBadgeTextColor === "function") {
					ops.push(chromeApi.action.setBadgeTextColor({ tabId, color: BADGE_TEXT_COLOR }));
				}
			}
			await Promise.all(ops.map((p) => Promise.resolve(p).catch(() => {})));
		}

		function isRestrictedUrl(url) {
			return (
				typeof url === "string" &&
				url.length > 0 &&
				!url.startsWith("http://") &&
				!url.startsWith("https://")
			);
		}

		function syncAutoScript() {
			const run = async () => {
				try {
					const scripting = chromeApi.scripting;
					const canRegister =
						scripting &&
						typeof scripting.getRegisteredContentScripts === "function" &&
						typeof scripting.registerContentScripts === "function" &&
						typeof scripting.unregisterContentScripts === "function";

					const [settings, hasAllSites] = await Promise.all([
						chromeApi.storage.local.get(["cutspel_auto", "cutspel_excluded_hosts"]),
						chromeApi.permissions.contains(ALL_SITES),
					]);

					const wanted = settings.cutspel_auto === true && hasAllSites;

					if (!canRegister) {
						if (wanted) {
							return {
								ok: false,
								error: "Automatic Mode requires Safari 16.4+ (or a browser supporting dynamic content script registration).",
							};
						}
						return { ok: true };
					}

					const existing = await scripting.getRegisteredContentScripts({ ids: [AUTO_SCRIPT_ID] });
					const registered = existing.length > 0 ? existing[0] : null;

					if (!wanted) {
						if (registered) {
							await scripting.unregisterContentScripts({ ids: [AUTO_SCRIPT_ID] });
						}
						return { ok: true };
					}

					const excludeMatches = hostsLib.buildExcludeMatches(settings.cutspel_excluded_hosts);
					const baseDesired = {
						id: AUTO_SCRIPT_ID,
						matches: ["<all_urls>"],
						excludeMatches,
						js: AUTO_FILES,
						runAt: "document_idle",
						allFrames: true,
					};
					const desired = isSafari
						? baseDesired
						: { ...baseDesired, matchOriginAsFallback: true };

					if (!registered) {
						try {
							await scripting.registerContentScripts([desired]);
						} catch (firstErr) {
							if (!isSafari && desired.matchOriginAsFallback && /matchOriginAsFallback/i.test(String(firstErr))) {
								await scripting.registerContentScripts([baseDesired]);
							} else {
								throw firstErr;
							}
						}
						return { ok: true };
					}

					const matchFallbackDiffers =
						!isSafari &&
						registered.matchOriginAsFallback !== undefined &&
						registered.matchOriginAsFallback !== true;

					const needsUpdate =
						!arraysEqual(registered.js, desired.js) ||
						!arraysEqual(registered.excludeMatches || [], desired.excludeMatches) ||
						registered.allFrames !== true ||
						matchFallbackDiffers ||
						registered.runAt !== desired.runAt;

					if (needsUpdate) {
						try {
							await scripting.updateContentScripts([desired]);
						} catch (firstErr) {
							if (!isSafari && desired.matchOriginAsFallback && /matchOriginAsFallback/i.test(String(firstErr))) {
								await scripting.updateContentScripts([baseDesired]);
							} else {
								throw firstErr;
							}
						}
					}
					return { ok: true };
				} catch (err) {
					// Recover cleanly so syncQueue is never poisoned
					if (typeof console !== "undefined" && console.warn) {
						console.warn("CutSpel syncAutoScript error:", err);
					}
					return {
						ok: false,
						error: err && err.message ? err.message : "Could not register Automatic Mode script.",
					};
				}
			};
			const task = syncQueue.then(run, run);
			syncQueue = task.then(() => {}, () => {});
			return task;
		}

		// Chrome 119 requires callback form for contextMenus.create / update
		function updateContextMenuItem(id, props) {
			return new Promise((resolve) => {
				if (!chromeApi.contextMenus || !chromeApi.contextMenus.update) {
					resolve();
					return;
				}
				try {
					chromeApi.contextMenus.update(id, props, () => {
						void (chromeApi.runtime && chromeApi.runtime.lastError);
						resolve();
					});
				} catch {
					resolve();
				}
			});
		}

		function createMenuItem(props) {
			return new Promise((resolve) => {
				if (!chromeApi.contextMenus || !chromeApi.contextMenus.create) {
					resolve();
					return;
				}
				try {
					chromeApi.contextMenus.create(props, () => {
						void (chromeApi.runtime && chromeApi.runtime.lastError);
						resolve();
					});
				} catch {
					resolve();
				}
			});
		}

		async function configurePlatformAction() {
			if (!chromeApi.action || typeof chromeApi.action.setPopup !== "function") return;
			try {
				const info = await getPlatformInfoSafe(chromeApi);
				const os = info && typeof info.os === "string" ? info.os.toLowerCase() : "";
				// iOS/iPadOS Extension manifest declares default_popup statically; this only acts as a
				// runtime fallback for iOS/iPadOS without ever overriding macOS's 1-click toolbar toggle.
				if (os === "ios" || os === "ipados") {
					await Promise.resolve(chromeApi.action.setPopup({ popup: "popup.html" })).catch(() => {});
				}
			} catch {
				// ignore platform detection errors
			}
		}

		async function openOptionsTab() {
			if (chromeApi.tabs && typeof chromeApi.tabs.create === "function" && chromeApi.runtime && typeof chromeApi.runtime.getURL === "function") {
				try {
					await chromeApi.tabs.create({ url: chromeApi.runtime.getURL("options.html") });
					return;
				} catch {
					// fall through
				}
			}
			if (chromeApi.runtime && typeof chromeApi.runtime.openOptionsPage === "function") {
				try {
					await Promise.resolve(chromeApi.runtime.openOptionsPage());
				} catch {
					// ignore
				}
			}
		}

		async function createContextMenu() {
			if (!chromeApi.contextMenus || !chromeApi.contextMenus.create) return;
			await new Promise((resolve) => {
				try {
					chromeApi.contextMenus.removeAll(() => {
						void (chromeApi.runtime && chromeApi.runtime.lastError);
						resolve();
					});
				} catch {
					resolve();
				}
			});

			const settings = await chromeApi.storage.local.get(["cutspel_mode", "cutspel_basic"]);
			const mode = resolveMode(settings);
			const contexts = isSafari ? ["page", "selection", "link"] : ["action"];

			if (isSafari) {
				await createMenuItem({
					id: SAFARI_ROOT_MENU_ID,
					title: "CutSpel",
					contexts,
				});
			}

			const parentProps = isSafari ? { parentId: SAFARI_ROOT_MENU_ID } : {};

			await createMenuItem({
				...parentProps,
				id: CONTEXT_MENU_ID,
				type: "checkbox",
				title: "Never cut this site",
				checked: false,
				contexts,
			});
			await createMenuItem({
				...parentProps,
				id: MODE_MENU_PARENT_ID,
				title: "Spelling Mode",
				contexts,
			});
			await createMenuItem({
				id: MODE_MENU_IDS.basic,
				parentId: MODE_MENU_PARENT_ID,
				type: "radio",
				title: "Basic",
				checked: mode === "basic",
				contexts,
			});
			await createMenuItem({
				id: MODE_MENU_IDS.intermediate,
				parentId: MODE_MENU_PARENT_ID,
				type: "radio",
				title: "Intermediate",
				checked: mode === "intermediate",
				contexts,
			});
			await createMenuItem({
				id: MODE_MENU_IDS.advanced,
				parentId: MODE_MENU_PARENT_ID,
				type: "radio",
				title: "Advanced",
				checked: mode === "advanced",
				contexts,
			});

			if (isSafari) {
				await createMenuItem({
					parentId: SAFARI_ROOT_MENU_ID,
					id: OPTIONS_MENU_ID,
					title: "Options & Playground…",
					contexts,
				});
			}
		}

		async function refreshModeMenu() {
			const settings = await chromeApi.storage.local.get(["cutspel_mode", "cutspel_basic"]);
			const mode = resolveMode(settings);
			await Promise.all([
				updateContextMenuItem(MODE_MENU_IDS.basic, { checked: mode === "basic" }),
				updateContextMenuItem(MODE_MENU_IDS.intermediate, { checked: mode === "intermediate" }),
				updateContextMenuItem(MODE_MENU_IDS.advanced, { checked: mode === "advanced" }),
			]);
		}

		async function refreshContextMenuForActiveTab() {
			if (!chromeApi.tabs || !chromeApi.tabs.query) return;
			const seq = ++menuRefreshSeq;
			try {
				const tabs = await chromeApi.tabs.query({ active: true, lastFocusedWindow: true });
				if (seq !== menuRefreshSeq) return;
				const activeTab = tabs && tabs[0];
				if (!activeTab) return;

				const hostname = hostsLib.extractHostname(activeTab.url);
				if (!hostname) {
					const isRestricted =
						typeof activeTab.url === "string" &&
						activeTab.url.length > 0 &&
						!activeTab.url.startsWith("http://") &&
						!activeTab.url.startsWith("https://");
					if (seq !== menuRefreshSeq) return;
					await updateContextMenuItem(CONTEXT_MENU_ID, {
						title: "Never cut this site",
						checked: false,
						enabled: !isRestricted,
					});
					return;
				}

				const settings = await chromeApi.storage.local.get("cutspel_excluded_hosts");
				if (seq !== menuRefreshSeq) return;
				const list = hostsLib.normalizeHostList(settings.cutspel_excluded_hosts);
				const matched = hostsLib.findMatchingPattern(hostname, list);
				const displayTarget = matched || hostsLib.normalizeHostPattern(hostname) || hostname;
				await updateContextMenuItem(CONTEXT_MENU_ID, {
					title: `Never cut ${displayTarget}`,
					checked: matched !== null,
					enabled: true,
				});
			} catch {
				// ignore transient window/tab query errors
			}
		}

		async function handleContextMenuClick(info, tab) {
			if (!info) return;

			if (info.menuItemId === OPTIONS_MENU_ID) {
				await openOptionsTab();
				return;
			}

			// Handle Spelling Mode radio items
			for (const [modeKey, menuId] of Object.entries(MODE_MENU_IDS)) {
				if (info.menuItemId === menuId) {
					await chromeApi.storage.local.set({ cutspel_mode: modeKey });
					await refreshModeMenu();
					return;
				}
			}

			if (info.menuItemId !== CONTEXT_MENU_ID) return;
			const url = (tab && tab.url) || info.pageUrl;
			const hostname = hostsLib.extractHostname(url);
			if (!hostname) {
				await refreshContextMenuForActiveTab();
				return;
			}

			const settings = await chromeApi.storage.local.get("cutspel_excluded_hosts");
			const list = hostsLib.normalizeHostList(settings.cutspel_excluded_hosts);
			const matched = hostsLib.findMatchingPattern(hostname, list);

			let nextList;
			if (matched) {
				nextList = list.filter((p) => p !== matched);
			} else {
				const normalized = hostsLib.normalizeHostPattern(hostname);
				if (!normalized) {
					await refreshContextMenuForActiveTab();
					return;
				}
				nextList = [...list, normalized];
			}

			await chromeApi.storage.local.set({ cutspel_excluded_hosts: nextList });
			await refreshContextMenuForActiveTab();
		}

		async function pingFrame0(tabId) {
			try {
				const resp = await chromeApi.tabs.sendMessage(
					tabId,
					{ action: "cutspel_ping" },
					{ frameId: 0 }
				);
				if (resp && typeof resp.cut === "boolean") {
					return resp;
				}
			} catch {
				// No content script in frame 0 yet
			}
			return null;
		}

		function handleActionClick(tab) {
			if (!tab || tab.id === undefined) {
				return Promise.resolve({ ok: false, errorType: "restricted", error: "No active tab found." });
			}
			const tabId = tab.id;

			return enqueueTab(tabId, async () => {
				const state = await loadTabState(tabId);
				const ping = await pingFrame0(tabId);
				const currentCut = ping !== null ? ping.cut : Boolean(state.cut);
				const desired = !currentCut;

				const settings = await chromeApi.storage.local.get([
					"cutspel_mode",
					"cutspel_basic",
					"cutspel_excluded_hosts",
					"cutspel_ignored_words",
				]);
				const mode = resolveMode(settings);
				const excludedHosts = hostsLib.normalizeHostList(settings.cutspel_excluded_hosts);
				const ignoredWords = Array.isArray(settings.cutspel_ignored_words)
					? settings.cutspel_ignored_words
					: [];

				const runInjection = async (allFrames) => {
					const target = allFrames ? { tabId, allFrames: true } : { tabId };
					await chromeApi.scripting.executeScript({
						target,
						files: SHARED_FILES,
					});
					await chromeApi.scripting.executeScript({
						target,
						func: (nextDesired, nextMode, nextExcluded, nextIgnored) => {
							if (globalThis.__cutspelV2) {
								globalThis.__cutspelV2.setEnabled(
									nextDesired,
									"manual",
									nextMode,
									nextExcluded,
									nextIgnored
								);
							}
						},
						args: [desired, mode, excludedHosts, ignoredWords],
					});
				};

				try {
					try {
						await runInjection(true);
					} catch {
						// Fallback to top frame only (e.g. Firefox/Safari activeTab rejecting cross-origin iframes)
						await runInjection(false);
					}

					// Optimistically update frame 0 state in case the page has no text
					const updated = {
						topDocId: state.topDocId,
						cut: desired,
						source: "manual",
						frames: desired ? state.frames : {},
					};
					await saveTabState(tabId, updated);
					await renderTabAction(tabId, updated);
					return { ok: true, cut: desired };
				} catch (err) {
					const restricted = isRestrictedUrl(tab.url);
					const rawMsg = err && err.message ? String(err.message) : "";
					const looksPermission =
						!restricted &&
						(rawMsg === "" ||
							/permission|denied|access|host|forbidden|cannot access|not allowed|must request/i.test(
								rawMsg
							));
					const errorType = restricted
						? "restricted"
						: looksPermission
							? "permission"
							: "runtime";
					const error = restricted
						? "CutSpel cannot run on this browser page."
						: looksPermission
							? isSafari
								? "Allow CutSpel on this site in Safari's extension menu and try again."
								: "CutSpel cannot run on this browser page."
							: `CutSpel could not run on this page: ${rawMsg}`;
					await Promise.resolve(
						chromeApi.action.setTitle({
							tabId,
							title: restricted
								? "CutSpel cannot run on this browser page"
								: looksPermission && isSafari
									? "CutSpel needs website access in Safari"
									: "CutSpel cannot run on this browser page",
						})
					).catch(() => {});
					return { ok: false, errorType, error };
				}
			});
		}

		function handleStateReport(message, sender) {
			if (!sender || !sender.tab || sender.tab.id === undefined) {
				return Promise.resolve();
			}
			// Ignore prerendered or bfcache-inactive documents so they never pollute active tab counts
			if (sender.documentLifecycle && sender.documentLifecycle !== "active") {
				return Promise.resolve();
			}

			const tabId = sender.tab.id;
			const frameId = typeof sender.frameId === "number" ? sender.frameId : 0;
			const docId = sender.documentId || message.docId || null;
			const now = Date.now();

			return enqueueTab(tabId, async () => {
				const state = await loadTabState(tabId);
				const frames = { ...(state.frames || {}) };

				if (frameId === 0) {
					const topChanged =
						Boolean(state.topDocId) && Boolean(docId) && state.topDocId !== docId;
					if (topChanged) {
						// Ignore late pagehide/cut:false from an older top-level document
						if (!message.cut && state.cut && state.topDocId && docId !== state.topDocId) {
							return;
						}
						// New top-level document committed: drop child frames belonging to the old document
						// (recorded before lastTopEndedAt or tagged with the previous topDocId), while
						// keeping fresh child-first reports that arrived after the previous page ended.
						const cutoff = state.lastTopEndedAt || 0;
						for (const fid of Object.keys(frames)) {
							if (fid === "0") continue;
							const f = frames[fid];
							const fromOldTop =
								!f ||
								(f.topDocId && f.topDocId === state.topDocId) ||
								(cutoff > 0 && (f.updatedAt || 0) < cutoff);
							if (fromOldTop) {
								delete frames[fid];
							} else {
								f.topDocId = docId;
							}
						}
					}
					if (message.reason === "pagehide") {
						state.lastTopEndedAt = now;
					}
					if (docId) {
						state.topDocId = docId;
					}
					state.cut = Boolean(message.cut);
					state.source = message.source || state.source || "manual";
					if (!state.cut) {
						// On pagehide, drop frames from the departing top document (preserving any newer child-first reports)
						if (message.reason === "pagehide") {
							for (const fid of Object.keys(frames)) {
								if (fid === "0" || (frames[fid] && frames[fid].topDocId === docId)) {
									delete frames[fid];
								}
							}
							state.frames = frames;
						} else {
							state.frames = {};
						}
					} else {
						frames["0"] = {
							docId,
							topDocId: docId || state.topDocId,
							count: typeof message.count === "number" ? message.count : 0,
							updatedAt: now,
						};
						state.frames = frames;
					}
				} else {
					if (message.cut) {
						frames[String(frameId)] = {
							docId,
							// Tag with current topDocId only when top frame is currently active (not post-pagehide)
							topDocId: state.cut ? state.topDocId : null,
							count: typeof message.count === "number" ? message.count : 0,
							updatedAt: now,
						};
					} else {
						// Only clear this child frame if docId matches (prevent stale pagehide clearing new iframe)
						const existing = frames[String(frameId)];
						if (!existing || !docId || !existing.docId || existing.docId === docId) {
							delete frames[String(frameId)];
						}
					}
					state.frames = frames;
				}

				await saveTabState(tabId, state);
				await renderTabAction(tabId, state);
			});
		}

		function handleTabUpdated(tabId, changeInfo, tab) {
			if (tab && tab.active) {
				refreshContextMenuForActiveTab();
			}
			// Reconcile on "complete" (never "loading", which reaches the previous document)
			if (changeInfo && changeInfo.status === "complete") {
				return enqueueTab(tabId, async () => {
					const state = await loadTabState(tabId);
					const ping = await pingFrame0(tabId);
					if (ping === null) {
						// Only clear stale cut state if the tab was previously marked cut;
						// avoid wiping fresh subframe reports before frame 0's document_idle fires.
						if (state.cut) {
							const reset = { topDocId: null, cut: false, source: "manual", frames: {} };
							await saveTabState(tabId, reset);
							await renderTabAction(tabId, reset);
						}
					} else {
						state.cut = ping.cut;
						state.source = ping.source || state.source;
						if (!ping.cut) {
							state.frames = {};
						} else {
							state.frames = {
								...(state.frames || {}),
								0: {
									docId: state.topDocId,
									count: ping.count || 0,
									updatedAt: Date.now(),
								},
							};
						}
						await saveTabState(tabId, state);
						await renderTabAction(tabId, state);
					}
				});
			}
			return Promise.resolve();
		}

		async function handleInstalled(details) {
			const isFreshInstall = Boolean(details && details.reason === "install");
			suppressLocalSyncPush = true;
			try {
				// Reconcile cloud BEFORE writing migration defaults so default seeding never stamps over newer cloud settings
				await reconcileCloudSync({ trigger: isFreshInstall ? "install" : "update" });

				const [settings, hasAllSites] = await Promise.all([
					chromeApi.storage.local.get([
						"cutspel_mode",
						"cutspel_basic",
						"cutspel_auto",
						"cutspel_runmode",
						"cutspel_show_badge",
						"cutspel_excluded_hosts",
						"cutspel_ignored_words",
					]),
					chromeApi.permissions.contains(ALL_SITES),
				]);

				const updates = {};

				if (
					settings.cutspel_mode !== "basic" &&
					settings.cutspel_mode !== "intermediate" &&
					settings.cutspel_mode !== "advanced"
				) {
					updates.cutspel_mode = settings.cutspel_basic === "-1" ? "advanced" : "basic";
				}

				if (settings.cutspel_auto === undefined) {
					const legacyOff =
						typeof settings.cutspel_runmode === "string" &&
						settings.cutspel_runmode.toUpperCase() === "OFF";
					updates.cutspel_auto =
						Boolean(details && details.reason === "update") && hasAllSites && !legacyOff;
				}

				if (settings.cutspel_show_badge === undefined) {
					updates.cutspel_show_badge = true;
				}

				if (!Array.isArray(settings.cutspel_excluded_hosts)) {
					updates.cutspel_excluded_hosts = Array.from(hostsLib.DEFAULT_EXCLUDED_HOSTS);
				}

				if (!Array.isArray(settings.cutspel_ignored_words)) {
					updates.cutspel_ignored_words = [];
				}

				if (Object.keys(updates).length > 0) {
					await chromeApi.storage.local.set(updates);
				}

				// Remove obsolete v1.0 / v1.1 keys (including 119 KB cutspel_words)
				await chromeApi.storage.local.remove([
					"cutspel_words",
					"cutspel_runmode",
					"cutspel_basic",
				]);

				// Seed cloud if cloud was empty (never overwrites newer cloud settings)
				await reconcileCloudSync({ trigger: isFreshInstall ? "install" : "update" });
			} finally {
				suppressLocalSyncPush = false;
			}

			await configurePlatformAction();
			await createContextMenu();
			await syncAutoScript();
			await refreshContextMenuForActiveTab();
		}

		async function refreshAllBadgesFromSession() {
			const seen = new Set();
			for (const [tabId, state] of tabStates.entries()) {
				seen.add(tabId);
				await renderTabAction(tabId, state);
			}
			// Also reload persisted states from storage.session in case the service worker restarted
			if (chromeApi.storage && chromeApi.storage.session) {
				try {
					const allSession = await chromeApi.storage.session.get(null);
					if (allSession && typeof allSession === "object") {
						for (const [key, state] of Object.entries(allSession)) {
							if (!key.startsWith("tab_")) continue;
							const tabId = Number(key.slice(4));
							if (!Number.isInteger(tabId) || seen.has(tabId)) continue;
							tabStates.set(tabId, state);
							await renderTabAction(tabId, state);
						}
					}
				} catch {
					// ignore session read errors
				}
			}
		}

		function handleStorageChanged(changes, area) {
			if (area === "sync") {
				if (SYNCED_KEYS.some((k) => k in changes) || SYNC_TS_KEY in changes) {
					reconcileCloudSync({ trigger: "sync" });
				}
				return;
			}
			if (area !== "local") return;

			if (changes.cutspel_auto || changes.cutspel_excluded_hosts) {
				syncAutoScript();
			}
			if (changes.cutspel_excluded_hosts) {
				refreshContextMenuForActiveTab();
			}
			if (changes.cutspel_mode) {
				refreshModeMenu();
			}
			if (changes.cutspel_show_badge) {
				cachedShowBadge = changes.cutspel_show_badge.newValue !== false;
				refreshAllBadgesFromSession();
			}
			if (!suppressLocalSyncPush && SYNCED_KEYS.some((k) => k in changes)) {
				reconcileCloudSync({ trigger: "local" });
			}
		}

		function handlePermissionsRemoved() {
			chromeApi.permissions.contains(ALL_SITES).then((granted) => {
				if (!granted) {
					chromeApi.storage.local.set({ cutspel_auto: false });
				}
			});
		}

		async function getPopupStatus(tabId, fallbackUrl) {
			let tab = null;
			if (tabId === undefined && chromeApi.tabs && chromeApi.tabs.query) {
				try {
					const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
					tab = tabs && tabs[0] ? tabs[0] : null;
				} catch {
					tab = null;
				}
			} else if (tabId !== undefined && chromeApi.tabs && typeof chromeApi.tabs.get === "function") {
				try {
					tab = await chromeApi.tabs.get(tabId);
				} catch {
					tab = { id: tabId, url: fallbackUrl || "" };
				}
			}
			const resolvedId = tab && tab.id !== undefined ? tab.id : tabId;
			const url =
				(tab && typeof tab.url === "string" && tab.url) ||
				(typeof fallbackUrl === "string" ? fallbackUrl : "");
			const restricted = isRestrictedUrl(url);

			if (resolvedId === undefined || resolvedId === null) {
				return { ok: false, tabId: null, cut: false, count: 0, url, restricted };
			}
			const state = await loadTabState(resolvedId);
			const ping = await pingFrame0(resolvedId);
			const cut = ping !== null ? ping.cut : Boolean(state.cut);
			const count = cut ? (sumFrameCounts(state) || (ping && ping.count) || 0) : 0;
			return { ok: true, tabId: resolvedId, cut, count, url, restricted };
		}

		function wireListeners() {
			configurePlatformAction();

			chromeApi.runtime.onInstalled.addListener((details) => {
				handleInstalled(details);
			});

			chromeApi.runtime.onStartup.addListener(async () => {
				await reconcileCloudSync({ trigger: "startup" });
				await configurePlatformAction();
				await createContextMenu();
				await syncAutoScript();
				await refreshContextMenuForActiveTab();
				await refreshModeMenu();
			});

			chromeApi.storage.onChanged.addListener(handleStorageChanged);
			if (chromeApi.permissions && chromeApi.permissions.onRemoved) {
				chromeApi.permissions.onRemoved.addListener(handlePermissionsRemoved);
			}

			chromeApi.action.onClicked.addListener((tab) => {
				handleActionClick(tab);
			});

			// Chrome 119 requires sendResponse + return true for async replies;
			// cutspel_state is fire-and-forget.
			chromeApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
				if (!message) return false;
				if (message.action === "cutspel_state") {
					handleStateReport(message, sender);
					return false;
				}
				if (message.action === "cutspel_sync_auto") {
					syncAutoScript().then(sendResponse, (err) =>
						sendResponse({
							ok: false,
							error: err && err.message ? err.message : "Could not register Automatic Mode.",
						})
					);
					return true;
				}
				if (message.action === "cutspel_popup_status") {
					getPopupStatus(message.tabId, message.url).then(sendResponse, () =>
						sendResponse({
							ok: false,
							tabId: message.tabId ?? null,
							cut: false,
							count: 0,
							url: message.url || "",
							restricted: isRestrictedUrl(message.url),
							errorType: "runtime",
							error: "Could not read page state.",
						})
					);
					return true;
				}
				if (message.action === "cutspel_popup_toggle") {
					(async () => {
						const before = await getPopupStatus(message.tabId, message.url);
						if (before.tabId === null) {
							return {
								...before,
								ok: false,
								errorType: "restricted",
								error: "No active webpage found.",
							};
						}
						const toggleRes = await handleActionClick({ id: before.tabId, url: before.url });
						const after = await getPopupStatus(before.tabId, before.url);
						return {
							...after,
							ok: Boolean(toggleRes && toggleRes.ok),
							errorType: toggleRes && !toggleRes.ok ? toggleRes.errorType : null,
							error: toggleRes && !toggleRes.ok ? toggleRes.error : null,
						};
					})().then(sendResponse, () =>
						sendResponse({
							ok: false,
							tabId: message.tabId ?? null,
							cut: false,
							count: 0,
							url: message.url || "",
							restricted: isRestrictedUrl(message.url),
							errorType: "runtime",
							error: "Could not toggle CutSpel on this page.",
						})
					);
					return true;
				}
				return false;
			});

			chromeApi.tabs.onUpdated.addListener(handleTabUpdated);

			chromeApi.tabs.onRemoved.addListener((tabId) => {
				clearTabState(tabId);
			});

			if (chromeApi.tabs.onReplaced) {
				chromeApi.tabs.onReplaced.addListener((_addedTabId, removedTabId) => {
					clearTabState(removedTabId);
				});
			}

			chromeApi.tabs.onActivated.addListener(() => {
				refreshContextMenuForActiveTab();
			});

			if (chromeApi.windows && chromeApi.windows.onFocusChanged) {
				chromeApi.windows.onFocusChanged.addListener(() => {
					refreshContextMenuForActiveTab();
				});
			}

			// Register synchronously at top level so MV3 service worker wakes reliably on clicks
			if (chromeApi.contextMenus && chromeApi.contextMenus.onClicked) {
				chromeApi.contextMenus.onClicked.addListener((info, tab) => {
					handleContextMenuClick(info, tab);
				});
			}
		}

		return {
			wireListeners,
			configurePlatformAction,
			reconcileCloudSync,
			syncAutoScript,
			handleInstalled,
			handleActionClick,
			handleStateReport,
			handleTabUpdated,
			handleStorageChanged,
			handleContextMenuClick,
			refreshContextMenuForActiveTab,
			getPopupStatus,
			clearTabState,
			loadTabState,
			formatBadge,
			formatTooltip,
		};
	}

	globalThis.__CUTSPEL_CREATE_SW = createServiceWorker;
	globalThis.__CUTSPEL_SW_HELPERS = Object.freeze({ formatBadge, formatTooltip });

	if (typeof chrome !== "undefined" && chrome.runtime && globalThis.__CUTSPEL_HOSTS) {
		const sw = createServiceWorker(chrome, globalThis.__CUTSPEL_HOSTS);
		sw.wireListeners();
		globalThis.__cutspelSW = sw;
	}
})();
