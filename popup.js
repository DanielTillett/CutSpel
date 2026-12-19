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
	const hostsLib = globalThis.__CUTSPEL_HOSTS;
	const statusPill = document.getElementById("status-pill");
	const toggleBtn = document.getElementById("toggle-btn");
	const modeBtns = Array.from(document.querySelectorAll(".mode-btn[data-mode]"));
	const excludeBtn = document.getElementById("exclude-btn");
	const optionsBtn = document.getElementById("options-btn");

	let currentTabId = undefined;
	let currentHostname = null;

	function resolveMode(settings) {
		const m = settings && settings.cutspel_mode;
		if (m === "basic" || m === "intermediate" || m === "advanced") return m;
		return settings && settings.cutspel_basic === "-1" ? "advanced" : "basic";
	}

	function renderMode(mode) {
		for (const btn of modeBtns) {
			btn.setAttribute("aria-checked", String(btn.dataset.mode === mode));
		}
	}

	function renderStatus(status) {
		if (!status || status.restricted) {
			statusPill.textContent = "Browser page";
			statusPill.classList.remove("is-cut");
			toggleBtn.textContent = "Unavailable on this page";
			toggleBtn.disabled = true;
			return;
		}
		currentTabId = status.tabId;
		toggleBtn.disabled = false;
		if (status.cut) {
			const count = typeof status.count === "number" ? status.count : 0;
			statusPill.textContent = count > 0
				? `Cut · ${count.toLocaleString("en-US")} ${count === 1 ? "word" : "words"}`
				: "Cut";
			statusPill.classList.add("is-cut");
			toggleBtn.textContent = "Restore Original";
		} else {
			statusPill.textContent = "Original";
			statusPill.classList.remove("is-cut");
			toggleBtn.textContent = "Cut This Page";
		}
	}

	async function renderExcludeButton() {
		if (!hostsLib || !currentHostname) {
			excludeBtn.hidden = true;
			return;
		}
		const settings = await chrome.storage.local.get("cutspel_excluded_hosts");
		const list = hostsLib.normalizeHostList(settings.cutspel_excluded_hosts);
		const matched = hostsLib.findMatchingPattern(currentHostname, list);
		const target = matched || hostsLib.normalizeHostPattern(currentHostname) || currentHostname;
		excludeBtn.hidden = false;
		excludeBtn.classList.toggle("is-excluded", matched !== null);
		excludeBtn.textContent = matched
			? `✓ Excluded (${target}) — tap to re-enable`
			: `Never cut ${target}`;
	}

	async function init() {
		const [settings, status] = await Promise.all([
			chrome.storage.local.get(["cutspel_mode", "cutspel_basic"]),
			chrome.runtime.sendMessage({ action: "cutspel_popup_status" }).catch(() => null),
		]);
		renderMode(resolveMode(settings));
		renderStatus(status);

		if (status && status.url && hostsLib) {
			currentHostname = hostsLib.extractHostname(status.url);
			await renderExcludeButton();
		}
	}

	toggleBtn.addEventListener("click", async () => {
		toggleBtn.disabled = true;
		try {
			const next = await chrome.runtime.sendMessage({
				action: "cutspel_popup_toggle",
				tabId: currentTabId,
			});
			renderStatus(next);
		} catch {
			toggleBtn.disabled = false;
		}
	});

	for (const btn of modeBtns) {
		btn.addEventListener("click", async () => {
			const nextMode = btn.dataset.mode;
			renderMode(nextMode);
			await chrome.storage.local.set({ cutspel_mode: nextMode });
		});
	}

	excludeBtn.addEventListener("click", async () => {
		if (!hostsLib || !currentHostname) return;
		const settings = await chrome.storage.local.get("cutspel_excluded_hosts");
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
		await chrome.storage.local.set({ cutspel_excluded_hosts: nextList });
		await renderExcludeButton();
	});

	optionsBtn.addEventListener("click", async () => {
		try {
			await chrome.tabs.create({ url: chrome.runtime.getURL("options.html") });
		} catch {
			if (chrome.runtime.openOptionsPage) {
				await chrome.runtime.openOptionsPage();
			}
		}
		window.close();
	});

	init();
})();
