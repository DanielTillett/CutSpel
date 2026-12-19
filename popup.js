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

    CutSpel compact toolbar popup (used on iOS/iPadOS Safari).
*/

(function() {
	function createPopupController(doc, chromeApi, hostsLib, wordsBundle, win) {
		const statusPill = doc.getElementById("status-pill");
		const toggleBtn = doc.getElementById("toggle-btn");
		const errorBanner = doc.getElementById("error-banner");
		const modeBtns = Array.from(doc.querySelectorAll(".mode-btn[data-mode]"));
		const excludeBtn = doc.getElementById("exclude-btn");
		const optionsBtn = doc.getElementById("options-btn");

		let currentTabId = undefined;
		let currentTabUrl = "";
		let currentHostname = null;
		let refreshTimer = null;

		function resolveMode(settings) {
			const m = settings && settings.cutspel_mode;
			if (m === "basic" || m === "intermediate" || m === "advanced") return m;
			return settings && settings.cutspel_basic === "-1" ? "advanced" : "basic";
		}

		function showError(msg) {
			if (!errorBanner) return;
			if (msg) {
				errorBanner.textContent = msg;
				errorBanner.hidden = false;
			} else {
				errorBanner.textContent = "";
				errorBanner.hidden = true;
			}
		}

		function renderTierCounts() {
			const meta = wordsBundle && wordsBundle.meta;
			if (!meta) return;
			const counts = {
				basic: meta.basicCount,
				intermediate: meta.intermediateCount,
				advanced: meta.totalCount,
			};
			for (const btn of modeBtns) {
				const el = btn.querySelector("[data-count]");
				const n = counts[btn.dataset.mode];
				if (el && typeof n === "number") {
					el.textContent = n.toLocaleString("en-US");
				}
			}
		}

		function renderMode(mode) {
			for (const btn of modeBtns) {
				const active = btn.dataset.mode === mode;
				btn.setAttribute("aria-checked", String(active));
				btn.setAttribute("tabindex", active ? "0" : "-1");
			}
		}

		function renderStatus(status) {
			if (!status) {
				statusPill.textContent = "Unavailable";
				statusPill.classList.remove("is-cut");
				toggleBtn.textContent = "Cut This Page";
				toggleBtn.disabled = false;
				showError("Could not connect to CutSpel background service.");
				return;
			}

			if (status.tabId !== undefined && status.tabId !== null) {
				currentTabId = status.tabId;
			}
			if (typeof status.url === "string" && status.url) {
				currentTabUrl = status.url;
			}

			if (status.restricted) {
				statusPill.textContent = "Browser page";
				statusPill.classList.remove("is-cut");
				toggleBtn.textContent = "Unavailable on this page";
				toggleBtn.disabled = true;
				showError(status.error || "");
				return;
			}

			toggleBtn.disabled = false;
			if (status.cut) {
				const count = typeof status.count === "number" ? status.count : 0;
				statusPill.textContent =
					count > 0
						? `Cut · ${count.toLocaleString("en-US")} ${count === 1 ? "word" : "words"}`
						: "Cut";
				statusPill.classList.add("is-cut");
				toggleBtn.textContent = "Restore Original";
			} else {
				statusPill.textContent = "Original";
				statusPill.classList.remove("is-cut");
				toggleBtn.textContent = "Cut This Page";
			}

			if (status.ok === false && status.error) {
				showError(status.error);
			} else {
				showError("");
			}
		}

		async function renderExcludeButton() {
			if (!hostsLib || !currentHostname) {
				excludeBtn.hidden = true;
				return;
			}
			try {
				const settings = await chromeApi.storage.local.get("cutspel_excluded_hosts");
				const list = hostsLib.normalizeHostList(settings.cutspel_excluded_hosts);
				const matched = hostsLib.findMatchingPattern(currentHostname, list);
				const target = matched || hostsLib.normalizeHostPattern(currentHostname) || currentHostname;
				excludeBtn.hidden = false;
				excludeBtn.classList.toggle("is-excluded", matched !== null);
				excludeBtn.textContent = matched
					? `✓ Excluded (${target}) — tap to re-enable`
					: `Never cut ${target}`;
			} catch {
				excludeBtn.hidden = true;
			}
		}

		async function queryActiveTab() {
			if (!chromeApi.tabs || typeof chromeApi.tabs.query !== "function") return null;
			try {
				const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
				return tabs && tabs[0] ? tabs[0] : null;
			} catch {
				return null;
			}
		}

		async function refreshStatus() {
			try {
				const status = await chromeApi.runtime.sendMessage({
					action: "cutspel_popup_status",
					tabId: currentTabId,
					url: currentTabUrl,
				});
				renderStatus(status);
				if (status && status.url && hostsLib) {
					const nextHost = hostsLib.extractHostname(status.url);
					if (nextHost !== currentHostname) {
						currentHostname = nextHost;
						await renderExcludeButton();
					}
				}
			} catch {
				renderStatus(null);
			}
		}

		function scheduleRefresh(delayMs) {
			if (refreshTimer !== null) {
				clearTimeout(refreshTimer);
			}
			refreshTimer = setTimeout(() => {
				refreshTimer = null;
				refreshStatus();
			}, delayMs);
		}

		async function selectMode(nextMode) {
			renderMode(nextMode);
			try {
				await chromeApi.storage.local.set({ cutspel_mode: nextMode });
				scheduleRefresh(120);
			} catch {
				showError("Could not save spelling mode.");
			}
		}

		async function init() {
			renderTierCounts();
			try {
				const activeTab = await queryActiveTab();
				if (activeTab) {
					if (activeTab.id !== undefined) currentTabId = activeTab.id;
					if (typeof activeTab.url === "string") currentTabUrl = activeTab.url;
				}
				const [settings, status] = await Promise.all([
					chromeApi.storage.local.get(["cutspel_mode", "cutspel_basic"]),
					chromeApi.runtime
						.sendMessage({
							action: "cutspel_popup_status",
							tabId: currentTabId,
							url: currentTabUrl,
						})
						.catch(() => null),
				]);
				renderMode(resolveMode(settings));
				renderStatus(status);

				const resolvedUrl = (status && status.url) || currentTabUrl;
				if (resolvedUrl && hostsLib) {
					currentHostname = hostsLib.extractHostname(resolvedUrl);
					await renderExcludeButton();
				}
			} catch {
				renderStatus(null);
			}
		}

		toggleBtn.addEventListener("click", async () => {
			toggleBtn.disabled = true;
			showError("");
			try {
				const next = await chromeApi.runtime.sendMessage({
					action: "cutspel_popup_toggle",
					tabId: currentTabId,
					url: currentTabUrl,
				});
				renderStatus(next);
				if (next && next.ok) {
					scheduleRefresh(150);
				}
			} catch {
				toggleBtn.disabled = false;
				showError("Could not toggle CutSpel on this page.");
			}
		});

		for (let i = 0; i < modeBtns.length; i++) {
			const btn = modeBtns[i];
			btn.addEventListener("click", () => {
				selectMode(btn.dataset.mode);
			});
			btn.addEventListener("keydown", (e) => {
				let nextIdx = -1;
				if (e.key === "ArrowRight" || e.key === "ArrowDown") {
					nextIdx = (i + 1) % modeBtns.length;
				} else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
					nextIdx = (i - 1 + modeBtns.length) % modeBtns.length;
				} else if (e.key === "Home") {
					nextIdx = 0;
				} else if (e.key === "End") {
					nextIdx = modeBtns.length - 1;
				}
				if (nextIdx !== -1) {
					e.preventDefault();
					const target = modeBtns[nextIdx];
					if (target.focus) target.focus();
					selectMode(target.dataset.mode);
				}
			});
		}

		excludeBtn.addEventListener("click", async () => {
			if (!hostsLib || !currentHostname) return;
			try {
				const settings = await chromeApi.storage.local.get("cutspel_excluded_hosts");
				const list = hostsLib.normalizeHostList(settings.cutspel_excluded_hosts);
				const matched = hostsLib.findMatchingPattern(currentHostname, list);
				let nextList;
				if (matched) {
					nextList = list.filter((p) => p !== matched);
				} else {
					const norm = hostsLib.normalizeHostPattern(currentHostname);
					if (!norm) return;
					nextList = [...list, norm];
				}
				await chromeApi.storage.local.set({ cutspel_excluded_hosts: nextList });
				await renderExcludeButton();
				scheduleRefresh(120);
			} catch {
				showError("Could not update excluded sites.");
			}
		});

		optionsBtn.addEventListener("click", async () => {
			try {
				await chromeApi.tabs.create({ url: chromeApi.runtime.getURL("options.html") });
			} catch {
				if (chromeApi.runtime && chromeApi.runtime.openOptionsPage) {
					try {
						await chromeApi.runtime.openOptionsPage();
					} catch {
						showError("Could not open Options page.");
						return;
					}
				}
			}
			if (win && typeof win.close === "function") {
				win.close();
			}
		});

		if (chromeApi.storage && chromeApi.storage.onChanged) {
			chromeApi.storage.onChanged.addListener((changes, area) => {
				if (area === "session") {
					if (currentTabId !== undefined && changes[`tab_${currentTabId}`]) {
						scheduleRefresh(40);
					}
					return;
				}
				if (area === "local") {
					if (changes.cutspel_mode) {
						renderMode(resolveMode({ cutspel_mode: changes.cutspel_mode.newValue }));
						scheduleRefresh(100);
					}
					if (changes.cutspel_excluded_hosts) {
						renderExcludeButton();
						scheduleRefresh(100);
					}
				}
			});
		}

		return { init, refreshStatus, renderMode, renderStatus, renderExcludeButton };
	}

	globalThis.__CUTSPEL_CREATE_POPUP = createPopupController;

	if (typeof document !== "undefined" && typeof chrome !== "undefined" && chrome.runtime) {
		const ctrl = createPopupController(
			document,
			chrome,
			globalThis.__CUTSPEL_HOSTS,
			globalThis.__CUTSPEL_WORDS,
			typeof window !== "undefined" ? window : null
		);
		ctrl.init();
	}
})();
