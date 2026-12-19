/*
    Copyright (c) 2016 Daniel Tillett & Junling Guo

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

    CutSpel Options & Live Playground controller (v1.2).
*/

document.addEventListener("DOMContentLoaded", () => {
	const ALL_SITES = { origins: ["<all_urls>"] };
	const DEFAULT_SAMPLE =
		"People are reading numbers and learning how Cut Spelling removes redundant letters from English. " +
		"You’re probably wondering whether your favourite behaviour at the centre of town would change! " +
		"Meanwhile, the WHO published https://www.cutspel.com and info@example.com — plus technical names like JavaScript stay intact.";

	const hostsLib = globalThis.__CUTSPEL_HOSTS;
	const wordsBundle = globalThis.__CUTSPEL_WORDS;
	const cutterLib = globalThis.__CUTSPEL_CUTTER;

	const radios = Array.from(document.querySelectorAll("input[name='mode']"));
	const basicDesc = document.getElementById("basic_desc");
	const intermediateDesc = document.getElementById("intermediate_desc");
	const advancedDesc = document.getElementById("advanced_desc");
	const showBadgeEl = document.getElementById("show_badge");
	const autoEl = document.getElementById("auto_mode");
	const autoStatusEl = document.getElementById("auto_status");

	const playgroundInput = document.getElementById("playground_input");
	const playgroundOutput = document.getElementById("playground_output");
	const playgroundStats = document.getElementById("playground_stats");
	const playgroundReset = document.getElementById("playground_reset");

	const ignoreForm = document.getElementById("ignore_form");
	const ignoreInput = document.getElementById("ignore_input");
	const ignoreClear = document.getElementById("ignore_clear");
	const ignoreStatus = document.getElementById("ignore_status");
	const ignoreListEl = document.getElementById("ignore_list");

	const excludeForm = document.getElementById("exclude_form");
	const excludeInput = document.getElementById("exclude_input");
	const excludeReset = document.getElementById("exclude_reset");
	const excludeStatus = document.getElementById("exclude_status");
	const excludeListEl = document.getElementById("exclude_list");

	let currentMode = "basic";
	let currentExcludedHosts = hostsLib ? Array.from(hostsLib.DEFAULT_EXCLUDED_HOSTS) : ["google.*"];
	let currentIgnoredWords = [];
	let autoPending = false;
	const cutters = { basic: null, intermediate: null, advanced: null };

	// Populate exact dictionary sizes from words.js metadata
	if (wordsBundle && wordsBundle.meta) {
		if (basicDesc) {
			basicDesc.textContent = `Cuts ${wordsBundle.meta.basicCount.toLocaleString("en-US")} of the most common English words while avoiding disruptive changes. Easy to read right away.`;
		}
		if (intermediateDesc && wordsBundle.meta.intermediateCount) {
			intermediateDesc.textContent = `Cuts ${wordsBundle.meta.intermediateCount.toLocaleString("en-US")} words by adding gentle single-letter deletions without letter substitutions. Great step up from Basic.`;
		}
		if (advancedDesc) {
			advancedDesc.textContent = `Full Cut Spelling dictionary (${wordsBundle.meta.totalCount.toLocaleString("en-US")} words) including substitutions and contractions. Most readers adapt within hours.`;
		}
	}

	function setStatus(el, text, kind = "") {
		if (!el) return;
		el.textContent = text;
		el.className = kind ? `status-msg ${kind}` : "status-msg";
	}

	function invalidateCutters() {
		cutters.basic = null;
		cutters.intermediate = null;
		cutters.advanced = null;
	}

	function getCutter(mode) {
		if (!wordsBundle || !cutterLib) return null;
		const key =
			mode === "advanced" || mode === "intermediate" ? mode : "basic";
		if (!cutters[key]) {
			cutters[key] = cutterLib.createCutter(wordsBundle, key, currentIgnoredWords);
		}
		return cutters[key];
	}

	function renderPlayground() {
		if (!playgroundInput || !playgroundOutput) return;
		const cutter = getCutter(currentMode);
		const text = playgroundInput.value;
		playgroundOutput.textContent = "";

		if (!cutter) {
			playgroundOutput.textContent = text;
			return;
		}

		const res = cutter.cutWithSpans(text);
		const frag = document.createDocumentFragment();
		for (const span of res.spans) {
			if (span.orig) {
				const mark = document.createElement("mark");
				mark.className = "cut-word";
				mark.title = `Original: ${span.orig}`;
				mark.textContent = span.text;
				frag.appendChild(mark);
			} else {
				frag.appendChild(document.createTextNode(span.text));
			}
		}
		playgroundOutput.appendChild(frag);

		if (playgroundStats) {
			const wordUnit = res.count === 1 ? "word" : "words";
			if (res.charsSaved > 0) {
				const charUnit = res.charsSaved === 1 ? "letter" : "letters";
				playgroundStats.textContent = `${res.count} ${wordUnit} cut · ${res.charsSaved} ${charUnit} saved`;
			} else {
				playgroundStats.textContent = `${res.count} ${wordUnit} cut`;
			}
		}
	}

	function applyModeUI(mode) {
		currentMode =
			mode === "advanced" || mode === "intermediate" ? mode : "basic";
		for (const radio of radios) {
			radio.checked = radio.value === currentMode;
		}
		renderPlayground();
	}

	function renderIgnoredWords() {
		if (!ignoreListEl) return;
		ignoreListEl.textContent = "";

		if (currentIgnoredWords.length === 0) {
			const empty = document.createElement("li");
			empty.className = "muted";
			empty.textContent = "No ignored words yet.";
			ignoreListEl.appendChild(empty);
			return;
		}

		const frag = document.createDocumentFragment();
		for (const word of currentIgnoredWords) {
			const li = document.createElement("li");
			li.className = "chip";

			const label = document.createElement("span");
			label.textContent = word;
			li.appendChild(label);

			const removeBtn = document.createElement("button");
			removeBtn.type = "button";
			removeBtn.className = "chip-remove";
			removeBtn.textContent = "×";
			removeBtn.setAttribute("aria-label", `Remove ${word}`);
			removeBtn.addEventListener("click", async () => {
				const next = currentIgnoredWords.filter((item) => item !== word);
				currentIgnoredWords = next;
				invalidateCutters();
				renderIgnoredWords();
				renderPlayground();
				await chrome.storage.local.set({ cutspel_ignored_words: next });
				setStatus(ignoreStatus, `Removed "${word}".`, "ok");
			});
			li.appendChild(removeBtn);
			frag.appendChild(li);
		}
		ignoreListEl.appendChild(frag);
	}

	function renderExcludedHosts() {
		if (!excludeListEl) return;
		excludeListEl.textContent = "";

		if (currentExcludedHosts.length === 0) {
			const empty = document.createElement("li");
			empty.className = "muted";
			empty.textContent = "No excluded sites. Automatic Mode will run on all eligible pages.";
			excludeListEl.appendChild(empty);
			return;
		}

		const frag = document.createDocumentFragment();
		for (const pattern of currentExcludedHosts) {
			const li = document.createElement("li");
			li.className = "chip";

			const label = document.createElement("span");
			label.textContent = pattern;
			li.appendChild(label);

			const removeBtn = document.createElement("button");
			removeBtn.type = "button";
			removeBtn.className = "chip-remove";
			removeBtn.textContent = "×";
			removeBtn.setAttribute("aria-label", `Remove ${pattern}`);
			removeBtn.addEventListener("click", async () => {
				const next = currentExcludedHosts.filter((item) => item !== pattern);
				currentExcludedHosts = next;
				renderExcludedHosts();
				await chrome.storage.local.set({ cutspel_excluded_hosts: next });
				setStatus(excludeStatus, `Removed ${pattern}.`, "ok");
			});
			li.appendChild(removeBtn);
			frag.appendChild(li);
		}
		excludeListEl.appendChild(frag);
	}

	async function syncAutoCheckbox() {
		if (!autoEl || autoPending) return;
		try {
			const [settings, granted] = await Promise.all([
				chrome.storage.local.get("cutspel_auto"),
				chrome.permissions.contains(ALL_SITES),
			]);
			autoEl.checked = settings.cutspel_auto === true && granted;
		} catch {
			autoEl.checked = false;
		}
	}

	async function init() {
		if (playgroundInput) {
			playgroundInput.value = DEFAULT_SAMPLE;
		}

		const settings = await chrome.storage.local.get([
			"cutspel_mode",
			"cutspel_basic",
			"cutspel_show_badge",
			"cutspel_excluded_hosts",
			"cutspel_ignored_words",
		]);

		currentIgnoredWords =
			cutterLib && cutterLib.normalizeIgnoredWords
				? cutterLib.normalizeIgnoredWords(settings.cutspel_ignored_words)
				: [];
		invalidateCutters();
		renderIgnoredWords();

		const mode =
			settings.cutspel_mode === "advanced" ||
			settings.cutspel_mode === "intermediate" ||
			settings.cutspel_mode === "basic"
				? settings.cutspel_mode
				: settings.cutspel_basic === "-1"
					? "advanced"
					: "basic";
		applyModeUI(mode);

		if (showBadgeEl) {
			showBadgeEl.checked = settings.cutspel_show_badge !== false;
		}

		currentExcludedHosts = hostsLib
			? hostsLib.normalizeHostList(settings.cutspel_excluded_hosts)
			: [];
		renderExcludedHosts();

		await syncAutoCheckbox();
	}

	// Mode radio handlers
	for (const radio of radios) {
		radio.addEventListener("change", async () => {
			if (!radio.checked) return;
			applyModeUI(radio.value);
			await chrome.storage.local.set({ cutspel_mode: currentMode });
		});
	}

	// Toolbar badge toggle
	if (showBadgeEl) {
		showBadgeEl.addEventListener("change", async () => {
			await chrome.storage.local.set({ cutspel_show_badge: showBadgeEl.checked });
		});
	}

	// Automatic mode toggle with pending lock & error feedback
	if (autoEl) {
		autoEl.addEventListener("change", async () => {
			if (autoPending) return;
			autoPending = true;
			autoEl.disabled = true;
			setStatus(autoStatusEl, "");

			try {
				if (autoEl.checked) {
					const granted = await chrome.permissions.request(ALL_SITES);
					autoEl.checked = granted;
					await chrome.storage.local.set({ cutspel_auto: granted });
					if (granted) {
						let syncRes = { ok: false, error: "Could not confirm Automatic Mode registration." };
						if (chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
							try {
								const res = await chrome.runtime.sendMessage({ action: "cutspel_sync_auto" });
								if (res && typeof res.ok === "boolean") {
									syncRes = res;
								}
							} catch (err) {
								syncRes = {
									ok: false,
									error:
										err && err.message
											? `Could not register Automatic Mode: ${err.message}`
											: "Could not confirm Automatic Mode registration.",
								};
							}
						}
						if (syncRes.ok) {
							setStatus(autoStatusEl, "Automatic Mode enabled.", "ok");
						} else {
							autoEl.checked = false;
							await chrome.storage.local.set({ cutspel_auto: false });
							setStatus(
								autoStatusEl,
								syncRes.error || "Automatic Mode could not be registered in this browser version.",
								"error"
							);
						}
					} else {
						setStatus(
							autoStatusEl,
							"All-sites permission was not granted; Automatic Mode remains off.",
							"error"
						);
					}
				} else {
					await chrome.storage.local.set({ cutspel_auto: false });
					let removed = false;
					try {
						removed = await chrome.permissions.remove(ALL_SITES);
					} catch {
						removed = false;
					}
					const stillGranted = await chrome.permissions.contains(ALL_SITES).catch(() => false);
					if (stillGranted) {
						const origin =
							chrome.runtime && typeof chrome.runtime.getURL === "function"
								? String(chrome.runtime.getURL(""))
								: "";
						const isSafari = origin.startsWith("safari-web-extension://");
						const isFirefox = origin.startsWith("moz-extension://");
						setStatus(
							autoStatusEl,
							isSafari
								? "Automatic Mode is off, but Safari kept website access granted. You can change website access in Safari Settings → Extensions → CutSpel."
								: isFirefox
									? "Automatic Mode is off, but Firefox kept all-sites access granted. You can revoke it in about:addons."
									: "Automatic Mode is off, but Chrome kept all-sites access granted. You can revoke it in chrome://extensions.",
							"error"
						);
					} else {
						setStatus(
							autoStatusEl,
							removed
								? "Automatic Mode disabled and all-sites permission removed."
								: "Automatic Mode disabled.",
							"ok"
						);
					}
				}
			} catch (err) {
				setStatus(
					autoStatusEl,
					`Could not update Automatic Mode: ${err && err.message ? err.message : "unknown error"}`,
					"error"
				);
			} finally {
				autoPending = false;
				autoEl.disabled = false;
				await syncAutoCheckbox();
			}
		});
	}

	// Live playground events
	if (playgroundInput) {
		playgroundInput.addEventListener("input", renderPlayground);
	}
	if (playgroundReset) {
		playgroundReset.addEventListener("click", () => {
			if (playgroundInput) {
				playgroundInput.value = DEFAULT_SAMPLE;
				renderPlayground();
			}
		});
	}

	// Personal ignored words form
	if (ignoreForm) {
		ignoreForm.addEventListener("submit", async (event) => {
			event.preventDefault();
			if (!ignoreInput || !cutterLib) return;
			const rawParts = ignoreInput.value.split(/[,\s]+/).filter(Boolean);
			if (rawParts.length === 0) {
				setStatus(ignoreStatus, "Enter a word like Apple or Reading.", "error");
				return;
			}
			const next = [...currentIgnoredWords];
			let added = 0;
			for (const part of rawParts) {
				const norm = cutterLib.normalizeIgnoredWord(part);
				if (!norm) {
					setStatus(ignoreStatus, `"${part}" is not a valid English word.`, "error");
					return;
				}
				if (!next.includes(norm)) {
					next.push(norm);
					added++;
				}
			}
			currentIgnoredWords = next;
			ignoreInput.value = "";
			invalidateCutters();
			renderIgnoredWords();
			renderPlayground();
			await chrome.storage.local.set({ cutspel_ignored_words: next });
			setStatus(
				ignoreStatus,
				added > 0 ? `Added ${added === 1 ? `"${next[next.length - 1]}"` : `${added} words`}.` : "Already ignored.",
				"ok"
			);
		});
	}

	if (ignoreClear) {
		ignoreClear.addEventListener("click", async () => {
			currentIgnoredWords = [];
			invalidateCutters();
			renderIgnoredWords();
			renderPlayground();
			await chrome.storage.local.set({ cutspel_ignored_words: [] });
			setStatus(ignoreStatus, "Cleared all ignored words.", "ok");
		});
	}

	// Excluded sites form
	if (excludeForm) {
		excludeForm.addEventListener("submit", async (event) => {
			event.preventDefault();
			if (!excludeInput || !hostsLib) return;
			const normalized = hostsLib.normalizeHostPattern(excludeInput.value);
			if (!normalized) {
				setStatus(
					excludeStatus,
					"Enter a valid domain like example.com or google.*.",
					"error"
				);
				return;
			}
			if (currentExcludedHosts.includes(normalized)) {
				setStatus(excludeStatus, `${normalized} is already excluded.`, "ok");
				excludeInput.value = "";
				return;
			}
			const next = [...currentExcludedHosts, normalized];
			currentExcludedHosts = next;
			excludeInput.value = "";
			renderExcludedHosts();
			await chrome.storage.local.set({ cutspel_excluded_hosts: next });
			setStatus(excludeStatus, `Added ${normalized}.`, "ok");
		});
	}

	if (excludeReset) {
		excludeReset.addEventListener("click", async () => {
			if (!hostsLib) return;
			const defaults = Array.from(hostsLib.DEFAULT_EXCLUDED_HOSTS);
			currentExcludedHosts = defaults;
			renderExcludedHosts();
			await chrome.storage.local.set({ cutspel_excluded_hosts: defaults });
			setStatus(excludeStatus, "Reset excluded sites to defaults.", "ok");
		});
	}

	// Keep Options UI in sync with changes from context menu or other tabs
	chrome.storage.onChanged.addListener((changes, area) => {
		if (area !== "local") return;
		if (changes.cutspel_auto) {
			syncAutoCheckbox();
		}
		if (changes.cutspel_mode && changes.cutspel_mode.newValue) {
			applyModeUI(changes.cutspel_mode.newValue);
		}
		if (changes.cutspel_show_badge && showBadgeEl) {
			showBadgeEl.checked = changes.cutspel_show_badge.newValue !== false;
		}
		if (changes.cutspel_excluded_hosts && hostsLib) {
			currentExcludedHosts = hostsLib.normalizeHostList(changes.cutspel_excluded_hosts.newValue);
			renderExcludedHosts();
		}
		if (changes.cutspel_ignored_words && cutterLib) {
			currentIgnoredWords = cutterLib.normalizeIgnoredWords(changes.cutspel_ignored_words.newValue);
			invalidateCutters();
			renderIgnoredWords();
			renderPlayground();
		}
	});

	init();
});
