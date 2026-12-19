/*
    Copyright (c) 2016 Junling Guo & Daniel Tillett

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

    CutSpel content script controller (v1.2).
*/
(function() {
	if (globalThis.__cutspelV2) {
		return;
	}

	const SKIP_TAGS = new Set([
		"SCRIPT",
		"STYLE",
		"NOSCRIPT",
		"TEXTAREA",
		"INPUT",
		"SELECT",
		"OPTION",
		"TEMPLATE",
		"SVG",
		"CODE",
		"PRE",
		"KBD",
		"SAMP",
		"VAR",
		"MATH",
		"IFRAME",
		"OBJECT",
		"EMBED",
		"CANVAS",
		"AUDIO",
		"VIDEO",
	]);

	const ENGLISH_LANG_RE = /^en(?:$|[-_])/i;
	// Clean append boundaries: whitespace, sentence/clause punctuation, or terminal period (not ".com")
	const APPEND_BOUNDARY_RE = /^(?:[\s,;:!?)}\]”"»]|\.(?![A-Za-z0-9]))/;
	const TIME_SLICE_MS = 6;
	const MUTATION_BATCH_MS = 80;
	const REPORT_DEBOUNCE_MS = 1000;

	function isEnglishLang(lang) {
		if (!lang) return true;
		const trimmed = lang.trim();
		return !trimmed || ENGLISH_LANG_RE.test(trimmed);
	}

	function getParentAcrossShadow(node) {
		if (!node) return null;
		// Only ShadowRoot (nodeType === 11) uses .host; HTMLAnchorElement also has a string .host property!
		if (node.nodeType === 11 && node.host) return node.host;
		if (node.parentElement) return node.parentElement;
		const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
		if (root && root !== node && root.nodeType === 11 && root.host) {
			return root.host;
		}
		return null;
	}

	function restoreValueForNode(val, saved) {
		if (!saved) return null;
		if (val === saved.cut) {
			return saved.orig;
		}
		// Recover pending whitespace- or punctuation-bounded streamed append before flush
		if (
			typeof val === "string" &&
			val.length > saved.cut.length &&
			val.startsWith(saved.cut) &&
			APPEND_BOUNDARY_RE.test(val.slice(saved.cut.length))
		) {
			return saved.orig + val.slice(saved.cut.length);
		}
		return null;
	}

	function getEffectiveHostnames(win) {
		const hosts = [];
		const addHost = (h) => {
			if (h && !hosts.includes(h)) {
				hosts.push(h);
			}
		};
		try {
			const loc = win.location;
			if (loc && loc.hostname) {
				addHost(loc.hostname.toLowerCase());
			}
			// Include every ancestor origin so third-party, about:blank, and srcdoc iframes
			// embedded on an excluded top-level site respect top-level exclusions too.
			if (loc && loc.ancestorOrigins && loc.ancestorOrigins.length > 0) {
				for (let i = loc.ancestorOrigins.length - 1; i >= 0; i--) {
					const origin = loc.ancestorOrigins[i];
					if (origin && origin !== "null") {
						try {
							addHost(new URL(origin).hostname.toLowerCase());
						} catch {
							// ignore invalid origin
						}
					}
				}
			}
		} catch {
			// cross-origin / opaque
		}
		return hosts;
	}

	function isHardExcludedElement(el, isManual, doc) {
		if (!el || el.nodeType !== 1) return false;
		const tag = el.tagName ? el.tagName.toUpperCase() : "";
		if (SKIP_TAGS.has(tag)) return true;
		if (el.isContentEditable) return true;
		const isDocEl = Boolean(doc && el === doc.documentElement);
		// Allow explicit manual toolbar clicks even on React/Next apps that set translate="no" on <html>
		if (!isDocEl || !isManual) {
			if (el.getAttribute && el.getAttribute("translate") === "no") return true;
			if (el.classList && el.classList.contains("notranslate")) return true;
		}
		return false;
	}

	function isNodeExcluded(node, isManual, doc) {
		let cur = node && node.nodeType === 1 ? node : getParentAcrossShadow(node);
		let resolvedLang = null;

		while (cur) {
			if (cur.nodeType === 1) {
				if (isHardExcludedElement(cur, isManual, doc)) {
					return true;
				}
				if (resolvedLang === null && cur.lang) {
					const isDocEl = doc && cur === doc.documentElement;
					if (!(isDocEl && isManual)) {
						resolvedLang = cur.lang;
					}
				}
			}
			cur = getParentAcrossShadow(cur);
		}

		return resolvedLang !== null && !isEnglishLang(resolvedLang);
	}

	function findOutermostEditableHost(el) {
		let host = null;
		let cur = el;
		while (cur && cur.nodeType === 1) {
			if (cur.isContentEditable) {
				host = cur;
			} else if (host) {
				break;
			}
			cur = getParentAcrossShadow(cur);
		}
		return host;
	}

	function createController(env) {
		const win = env.window;
		const doc = env.document;
		const chromeApi = env.chrome;
		const wordsBundle = env.words;
		const cutterLib = env.cutter;
		const hostsLib = env.hosts;

		const originals = new WeakMap(); // Text -> { orig, cut, count, modeGen }
		const checkedNoMatch = new WeakMap(); // Text -> { val, modeGen }
		const nodeRefs = new WeakMap(); // Text -> stable WeakRef<Text>
		const cutNodes = new Set(); // WeakRef<Text>
		// Per-document fallback ID for browsers without sender.documentId (e.g. Firefox 128-152)
		const instanceDocId =
			typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? crypto.randomUUID()
				: `${Date.now()}-${Math.random().toString(36).slice(2)}`;

		function getStableRef(node) {
			let ref = nodeRefs.get(node);
			if (!ref) {
				ref = new WeakRef(node);
				nodeRefs.set(node, ref);
			}
			return ref;
		}

		function setOriginalEntry(node, entry) {
			const ref = getStableRef(node);
			checkedNoMatch.delete(node);
			originals.set(node, entry);
			cutNodes.add(ref);
		}

		function clearOriginalEntry(node) {
			const had = originals.delete(node);
			const ref = nodeRefs.get(node);
			if (ref) {
				cutNodes.delete(ref);
			}
			return had;
		}

		let mode = "basic";
		let ignoredWords = [];
		let modeGen = 1;
		let cutter = null;
		let cut = false;
		let source = "manual"; // "auto" | "manual"
		let userOverride = false;
		let excludedHosts = hostsLib ? Array.from(hostsLib.DEFAULT_EXCLUDED_HOSTS) : ["google.*"];

		let generation = 0;
		let observer = null;
		let observedShadowRoots = new WeakSet();
		let observedBody = null;

		let pendingRoots = new Set();
		let pendingTextNodes = new Set();
		let pendingRestores = new Set();
		let mutationTimer = null;
		let sliceHandle = null;
		let activeWorkQueue = [];
		let reportTimer = null;
		let visibilityHandler = null;
		let focusHandler = null;
		let idleShadowTimer = null;

		function getCutter() {
			if (!cutter && wordsBundle && cutterLib) {
				cutter = cutterLib.createCutter(wordsBundle, mode, ignoredWords);
			}
			return cutter;
		}

		function setMode(newMode) {
			const normalized =
				newMode === "advanced" || newMode === "intermediate" ? newMode : "basic";
			if (normalized !== mode) {
				mode = normalized;
				modeGen++;
				cutter = null;
				return true;
			}
			return false;
		}

		function setIgnoredWords(nextList) {
			const normalized = cutterLib && cutterLib.normalizeIgnoredWords
				? cutterLib.normalizeIgnoredWords(nextList)
				: [];
			if (
				normalized.length === ignoredWords.length &&
				normalized.every((w, i) => w === ignoredWords[i])
			) {
				return false;
			}
			ignoredWords = normalized;
			modeGen++;
			cutter = null;
			return true;
		}

		function safeSendMessage(payload) {
			try {
				if (chromeApi && chromeApi.runtime && chromeApi.runtime.sendMessage) {
					const maybePromise = chromeApi.runtime.sendMessage(payload);
					if (maybePromise && typeof maybePromise.catch === "function") {
						maybePromise.catch(() => {});
					}
				}
			} catch {
				// Extension context invalidated after reload/update
			}
		}

		function computeLiveCount() {
			let total = 0;
			for (const ref of cutNodes) {
				const node = ref.deref();
				if (!node) {
					// Collected by GC — safe to remove
					cutNodes.delete(ref);
					continue;
				}
				const saved = originals.get(node);
				if (!saved) {
					cutNodes.delete(ref);
					continue;
				}
				// Only count connected nodes whose current text matches saved.cut.
				// Never drop the WeakRef while a pending append/overwrite is awaiting reconciliation.
				if (node.isConnected && saved.cut === node.nodeValue) {
					total += saved.count;
				}
			}
			return total;
		}

		function reportStateNow() {
			if (reportTimer !== null) {
				clearTimeout(reportTimer);
				reportTimer = null;
			}
			const count = cut ? computeLiveCount() : 0;
			safeSendMessage({
				action: "cutspel_state",
				cut,
				count,
				source,
				docId: instanceDocId,
			});
		}

		function scheduleReport() {
			if (!cut) return;
			if (reportTimer !== null) return;
			reportTimer = setTimeout(() => {
				reportTimer = null;
				if (cut) {
					reportStateNow();
				}
			}, REPORT_DEBOUNCE_MS);
		}

		function cancelPendingWork() {
			if (mutationTimer !== null) {
				clearTimeout(mutationTimer);
				mutationTimer = null;
			}
			if (sliceHandle !== null) {
				clearTimeout(sliceHandle);
				sliceHandle = null;
			}
			if (idleShadowTimer !== null) {
				clearTimeout(idleShadowTimer);
				idleShadowTimer = null;
			}
			pendingRoots.clear();
			pendingTextNodes.clear();
			pendingRestores.clear();
			activeWorkQueue = [];
		}

		function cancelVisibilityDeferral() {
			if (visibilityHandler) {
				doc.removeEventListener("visibilitychange", visibilityHandler);
				visibilityHandler = null;
			}
		}

		function reconcileTextNode(node) {
			if (!node || node.nodeType !== 3 || !node.isConnected) {
				return false;
			}
			const val = node.nodeValue || "";
			const saved = originals.get(node);

			// Check idempotency BEFORE minimum-length guard so 1-char cuts (e.g. you -> u, eye -> y)
			// never lose their saved original on re-walk or mode switch.
			if (saved && saved.cut === val && saved.modeGen === modeGen) {
				cutNodes.add(getStableRef(node));
				return false;
			}

			const activeCutter = getCutter();
			if (!activeCutter) {
				return false;
			}

			// Mode-switch single-write re-cut directly from saved original text
			if (saved && saved.cut === val && saved.modeGen !== modeGen) {
				const res = activeCutter.cutText(saved.orig);
				if (res.count > 0 && res.text !== saved.orig) {
					setOriginalEntry(node, {
						orig: saved.orig,
						cut: res.text,
						count: res.count,
						modeGen,
					});
					node.nodeValue = res.text;
				} else {
					node.nodeValue = saved.orig;
					clearOriginalEntry(node);
				}
				return true;
			}

			// Streamed append recovery (e.g. chat UIs doing node.nodeValue += " more" or ".").
			// Strictly require a clean whitespace or punctuation boundary so intentional overwrites
			// (e.g. "u" -> "update" or "aftr" + ".com") are NEVER misclassified as appends.
			if (
				saved &&
				val.length > saved.cut.length &&
				val.startsWith(saved.cut) &&
				APPEND_BOUNDARY_RE.test(val.slice(saved.cut.length))
			) {
				const suffix = val.slice(saved.cut.length);
				const origFull = saved.orig + suffix;
				if (saved.modeGen === modeGen) {
					const suffixRes = activeCutter.cutText(suffix);
					const combinedCut = saved.cut + suffixRes.text;
					setOriginalEntry(node, {
						orig: origFull,
						cut: combinedCut,
						count: saved.count + suffixRes.count,
						modeGen,
					});
					if (combinedCut !== val) {
						node.nodeValue = combinedCut;
						return true;
					}
					return false;
				}
				// Mode changed before the streamed append flushed: re-cut complete reconstructed original
				const fullRes = activeCutter.cutText(origFull);
				if (fullRes.count > 0 && fullRes.text !== origFull) {
					setOriginalEntry(node, {
						orig: origFull,
						cut: fullRes.text,
						count: fullRes.count,
						modeGen,
					});
					if (fullRes.text !== val) {
						node.nodeValue = fullRes.text;
					}
					return true;
				}
				clearOriginalEntry(node);
				if (origFull !== val) {
					node.nodeValue = origFull;
				}
				return true;
			}

			if (val.length < 2) {
				return clearOriginalEntry(node);
			}

			// Fast-path: skip re-tokenizing text nodes already verified to have zero cuts for this mode
			const noMatch = checkedNoMatch.get(node);
			if (!saved && noMatch && noMatch.val === val && noMatch.modeGen === modeGen) {
				return false;
			}

			// Fresh or page-overwritten text node
			const res = activeCutter.cutText(val);
			if (res.count > 0 && res.text !== val) {
				setOriginalEntry(node, {
					orig: val,
					cut: res.text,
					count: res.count,
					modeGen,
				});
				node.nodeValue = res.text;
				return true;
			}

			checkedNoMatch.set(node, { val, modeGen });
			return clearOriginalEntry(node);
		}

		const OBSERVE_OPTS = {
			childList: true,
			subtree: true,
			characterData: true,
			attributes: true,
			attributeOldValue: true,
			attributeFilter: ["lang", "translate", "contenteditable", "class"],
		};

		function hasNotranslateToken(classValue) {
			if (!classValue) return false;
			return /(?:^|\s)notranslate(?:\s|$)/.test(classValue);
		}

		function observeShadowRoot(shadowRoot) {
			if (!shadowRoot || !observer || observedShadowRoots.has(shadowRoot)) {
				return;
			}
			observedShadowRoots.add(shadowRoot);
			try {
				observer.observe(shadowRoot, OBSERVE_OPTS);
			} catch {
				// ignore non-observable roots
			}
		}

		function enqueueRoot(root) {
			if (!root || !root.isConnected) return;
			const isManual = source === "manual";

			if (root.nodeType === 3) {
				if (!isNodeExcluded(root, isManual, doc)) {
					pendingTextNodes.add(root);
				}
				return;
			}

			if (root.nodeType !== 1 && root.nodeType !== 11) {
				return;
			}

			// Check root & ancestors once before creating a TreeWalker (TreeWalker never filters its root)
			if (root.nodeType === 1) {
				if (isHardExcludedElement(root, isManual, doc)) return;
				if (isNodeExcluded(root, isManual, doc)) {
					// If excluded solely due to non-English lang, still check for nested [lang="en"] overrides
					if (!root.querySelector || !root.querySelector("[lang]")) {
						return;
					}
				}
				if (root.shadowRoot) {
					observeShadowRoot(root.shadowRoot);
					enqueueRoot(root.shadowRoot);
				}
			} else if (root.nodeType === 11) {
				// ShadowRoot: check its host and all ancestors above the shadow boundary
				if (root.host && isNodeExcluded(root.host, isManual, doc)) {
					if (!root.querySelector || !root.querySelector("[lang]")) {
						return;
					}
				}
				observeShadowRoot(root);
			}

			const job = {
				root,
				walker: null,
				needLangCheck: isNodeExcluded(root, isManual, doc),
			};

			const filter = {
				acceptNode(n) {
					if (n.nodeType === 1) {
						if (isHardExcludedElement(n, isManual, doc)) {
							return 2; // NodeFilter.FILTER_REJECT (prune entire subtree)
						}
						if (n.lang && !isEnglishLang(n.lang)) {
							const isDocEl = n === doc.documentElement;
							if (!(isDocEl && isManual)) {
								if (!n.querySelector || !n.querySelector("[lang]")) {
									return 2; // FILTER_REJECT
								}
								// Descending into a non-English element with nested [lang] overrides:
								// enforce per-text-node effective lang checks for this walk.
								job.needLangCheck = true;
							}
						}
						if (n.shadowRoot) {
							observeShadowRoot(n.shadowRoot);
							enqueueRoot(n.shadowRoot);
						}
						return 3; // NodeFilter.FILTER_SKIP (descend into children)
					}
					if (n.nodeType === 3) {
						return 1; // NodeFilter.FILTER_ACCEPT
					}
					return 3;
				},
			};

			job.walker = doc.createTreeWalker(
				root,
				5, // NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
				filter
			);
			activeWorkQueue.push(job);
		}

		function processWorkSlice(runGen) {
			sliceHandle = null;
			if (!cut || runGen !== generation) {
				return;
			}

			const start = win.performance ? win.performance.now() : Date.now();
			const nowFn = win.performance ? () => win.performance.now() : () => Date.now();
			const isManual = source === "manual";
			let changed = false;

			// 1. Process direct pending text nodes (characterData / direct text inserts)
			if (pendingTextNodes.size > 0) {
				for (const node of pendingTextNodes) {
					pendingTextNodes.delete(node);
					if (node.isConnected && !isNodeExcluded(node, isManual, doc)) {
						if (reconcileTextNode(node)) {
							changed = true;
						}
					}
					if (nowFn() - start >= TIME_SLICE_MS) {
						sliceHandle = setTimeout(() => processWorkSlice(runGen), 0);
						if (changed) scheduleReport();
						return;
					}
				}
			}

			// 2. Process queued TreeWalkers in bounded time slices
			while (activeWorkQueue.length > 0) {
				const job = activeWorkQueue[0];
				const { root, walker } = job;

				if (!root.isConnected) {
					activeWorkQueue.shift();
					continue;
				}

				// Detachment recovery: if the page removed walker.currentNode between slices,
				// TreeWalker.nextNode() would finish the detached subtree and skip remaining DOM.
				if (walker.currentNode !== root && !root.contains(walker.currentNode)) {
					activeWorkQueue.shift();
					enqueueRoot(root);
					continue;
				}

				let node;
				let yielded = false;
				while ((node = walker.nextNode())) {
					if (!job.needLangCheck || !isNodeExcluded(node, isManual, doc)) {
						if (reconcileTextNode(node)) {
							changed = true;
						}
					}
					if (nowFn() - start >= TIME_SLICE_MS) {
						yielded = true;
						break;
					}
				}

				if (yielded) {
					sliceHandle = setTimeout(() => processWorkSlice(runGen), 0);
					if (changed) scheduleReport();
					return;
				}
				activeWorkQueue.shift();
			}

			if (changed) {
				scheduleReport();
			}
		}

		function flushPendingMutations(runGen) {
			mutationTimer = null;
			if (!cut || runGen !== generation) {
				return;
			}

			if (pendingRestores.size > 0) {
				const toRestore = Array.from(pendingRestores);
				pendingRestores.clear();
				for (const el of toRestore) {
					restoreSubtree(el);
				}
			}

			const roots = Array.from(pendingRoots);
			pendingRoots.clear();

			// Deduplicate: drop disconnected roots and roots whose ancestor is already queued
			const rootSet = new Set(roots.filter((r) => r && r.isConnected));
			for (const r of rootSet) {
				let cur = r.parentNode;
				let covered = false;
				while (cur) {
					if (rootSet.has(cur)) {
						covered = true;
						break;
					}
					cur = cur.parentNode;
				}
				if (!covered) {
					enqueueRoot(r);
				}
			}

			if ((activeWorkQueue.length > 0 || pendingTextNodes.size > 0) && sliceHandle === null) {
				processWorkSlice(runGen);
			}
		}

		function scheduleMutationFlush() {
			if (!cut || mutationTimer !== null) {
				return;
			}
			const runGen = generation;
			mutationTimer = setTimeout(() => flushPendingMutations(runGen), MUTATION_BATCH_MS);
		}

		function restoreSubtree(rootEl) {
			if (!rootEl) return;
			let restoredAny = false;

			const restoreOne = (textNode) => {
				const saved = originals.get(textNode);
				if (!saved) return;
				const restoredVal = restoreValueForNode(textNode.nodeValue, saved);
				if (restoredVal !== null) {
					textNode.nodeValue = restoredVal;
					restoredAny = true;
				}
				clearOriginalEntry(textNode);
			};

			// Walk ONLY rootEl (and any open shadow roots within it) in O(subtree size)
			// instead of scanning every cut node on the entire document.
			const walkAndRestore = (root) => {
				if (!root) return;
				if (root.nodeType === 3) {
					restoreOne(root);
					return;
				}
				if (root.nodeType === 1 && root.shadowRoot) {
					walkAndRestore(root.shadowRoot);
				}
				if (root.nodeType !== 1 && root.nodeType !== 11) {
					return;
				}
				const walker = doc.createTreeWalker(root, 5, {
					acceptNode(n) {
						if (n.nodeType === 1) {
							if (n.shadowRoot) {
								walkAndRestore(n.shadowRoot);
							}
							return 3; // FILTER_SKIP
						}
						return n.nodeType === 3 ? 1 : 3;
					},
				});
				let node;
				while ((node = walker.nextNode())) {
					restoreOne(node);
				}
			};

			walkAndRestore(rootEl);
			if (restoredAny) {
				scheduleReport();
			}
		}

		function startObserving() {
			if (observer) {
				observer.disconnect();
			}
			observedShadowRoots = new WeakSet();
			observedBody = doc.body;

			const MutationObserverCtor = win.MutationObserver;
			if (!MutationObserverCtor) return;

			observer = new MutationObserverCtor((mutations) => {
				if (!cut) return;
				const isManual = source === "manual";

				// Handle SPA body replacement
				if (doc.body && doc.body !== observedBody) {
					observedBody = doc.body;
					observer.observe(doc.body, OBSERVE_OPTS);
					pendingRoots.add(doc.body);
				}

				let removedOrCountChanged = false;
				for (let i = 0; i < mutations.length; i++) {
					const m = mutations[i];
					if (m.type === "childList") {
						const added = m.addedNodes;
						const parentExcluded =
							m.target &&
							(m.target.nodeType === 1 || m.target.nodeType === 11) &&
							isNodeExcluded(m.target, isManual, doc);
						for (let j = 0; j < added.length; j++) {
							const n = added[j];
							if (parentExcluded || (n.nodeType === 1 && isNodeExcluded(n, isManual, doc))) {
								// If previously cut nodes are moved into an excluded/editable container,
								// restore them (synchronously if editable, batched otherwise).
								if (m.target && m.target.isContentEditable) {
									restoreSubtree(n);
								} else {
									pendingRestores.add(n);
								}
								continue;
							}
							if (n.nodeType === 3) {
								if (originals.has(n)) {
									removedOrCountChanged = true;
								}
								pendingTextNodes.add(n);
							} else if (n.nodeType === 1 && n !== doc.documentElement) {
								removedOrCountChanged = true;
								pendingRoots.add(n);
							}
						}
						if (m.removedNodes && m.removedNodes.length > 0) {
							removedOrCountChanged = true;
						}
					} else if (m.type === "characterData") {
						const target = m.target;
						if (target && target.nodeType === 3) {
							const saved = originals.get(target);
							if (!saved || saved.cut !== target.nodeValue || saved.modeGen !== modeGen) {
								if (saved) {
									removedOrCountChanged = true;
								}
								pendingTextNodes.add(target);
							}
						}
					} else if (m.type === "attributes") {
						const target = m.target;
						if (target && target.nodeType === 1) {
							// Ignore ordinary class toggles (e.g. Tailwind/React state classes) unless
							// the "notranslate" class was actually added or removed.
							if (m.attributeName === "class") {
								const had = hasNotranslateToken(m.oldValue);
								const has = Boolean(target.classList && target.classList.contains("notranslate"));
								if (had === has) {
									continue;
								}
							}
							// Never enqueue documentElement (which would walk <head>/<title>); target body instead
							const walkTarget = target === doc.documentElement ? doc.body : target;
							if (!walkTarget) continue;
							if (isNodeExcluded(target, isManual, doc)) {
								pendingRestores.add(walkTarget);
							} else {
								pendingRoots.add(walkTarget);
							}
						}
					}
				}

				if (removedOrCountChanged) {
					scheduleReport();
				}
				if (pendingRoots.size > 0 || pendingTextNodes.size > 0 || pendingRestores.size > 0) {
					scheduleMutationFlush();
				}
			});

			// Observe document for documentElement/body swaps
			observer.observe(doc, { childList: true });
			if (doc.documentElement) {
				observer.observe(doc.documentElement, {
					childList: true,
					attributes: true,
					attributeOldValue: true,
					attributeFilter: ["lang", "translate", "contenteditable", "class"],
				});
			}
			if (doc.body) {
				observer.observe(doc.body, OBSERVE_OPTS);
			}

			// Single capture-phase focusin listener covers Light DOM and open Shadow DOM
			if (!focusHandler) {
				focusHandler = (event) => {
					if (!cut) return;
					const path = typeof event.composedPath === "function" ? event.composedPath() : null;
					const target = path && path.length > 0 ? path[0] : event.target;
					if (target && target.nodeType === 1 && target.isContentEditable) {
						const host = findOutermostEditableHost(target);
						if (host) {
							restoreSubtree(host);
						}
					}
				};
				doc.addEventListener("focusin", focusHandler, true);
			}
		}

		function scheduleLateShadowDiscovery(runGen) {
			if (!doc.body || !doc.body.querySelectorAll) return;
			idleShadowTimer = setTimeout(() => {
				idleShadowTimer = null;
				if (!cut || runGen !== generation || !doc.body) return;
				const isManual = source === "manual";
				try {
					// Opportunistically check elements that may have attached shadow roots after initial walk
					const els = doc.body.querySelectorAll("*");
					let found = false;
					const limit = Math.min(els.length, 2000);
					for (let i = 0; i < limit; i++) {
						const el = els[i];
						const sr = el.shadowRoot;
						if (sr && !observedShadowRoots.has(sr) && !isNodeExcluded(el, isManual, doc)) {
							observeShadowRoot(sr);
							enqueueRoot(sr);
							found = true;
						}
					}
					if (found && sliceHandle === null) {
						processWorkSlice(runGen);
					}
				} catch {
					// ignore selector errors in mock DOMs
				}
			}, 1500);
		}

		function cutPage(activationSource) {
			if (!doc.body) return;
			cancelVisibilityDeferral();
			cancelPendingWork();

			generation++;
			const runGen = generation;
			source = activationSource || source;
			cut = true;

			startObserving();
			enqueueRoot(doc.body);
			processWorkSlice(runGen);
			scheduleLateShadowDiscovery(runGen);
			reportStateNow();
		}

		function reCutLive() {
			if (!cut || !doc.body) return;
			// Flush any queued restores (elements that just became editable/excluded) before clearing work
			if (pendingRestores.size > 0) {
				const toRestore = Array.from(pendingRestores);
				pendingRestores.clear();
				for (const el of toRestore) {
					restoreSubtree(el);
				}
			}
			cancelPendingWork();
			generation++;
			const runGen = generation;

			// 1. Queue every previously cut connected node for time-sliced single-write re-cutting
			for (const ref of cutNodes) {
				const node = ref.deref();
				if (!node) {
					cutNodes.delete(ref);
					continue;
				}
				if (node.isConnected) {
					pendingTextNodes.add(node);
				}
			}

			// 2. Walk live DOM for newly eligible words (e.g. Basic -> Advanced)
			enqueueRoot(doc.body);
			processWorkSlice(runGen);
			reportStateNow();
		}

		function restorePage() {
			cancelVisibilityDeferral();
			cancelPendingWork();
			generation++;

			if (observer) {
				observer.disconnect();
				observer = null;
			}
			observedShadowRoots = new WeakSet();
			observedBody = null;

			if (focusHandler) {
				doc.removeEventListener("focusin", focusHandler, true);
				focusHandler = null;
			}

			// O(cut nodes) restore across Light DOM, nested Shadow DOM, newly excluded subtrees,
			// and any pending whitespace-separated streamed appends.
			for (const ref of cutNodes) {
				const node = ref.deref();
				if (!node) continue;
				const saved = originals.get(node);
				const restoredVal = restoreValueForNode(node.nodeValue, saved);
				if (restoredVal !== null) {
					node.nodeValue = restoredVal;
				}
				originals.delete(node);
			}
			cutNodes.clear();

			cut = false;
			reportStateNow();
		}

		function isCurrentHostExcluded(hostsList) {
			if (!hostsLib) return false;
			const hostnames = getEffectiveHostnames(win);
			for (const h of hostnames) {
				if (hostsLib.matchesExcludedHost(h, hostsList)) {
					return true;
				}
			}
			return false;
		}

		function setEnabled(desired, activationSource, nextMode, nextExcludedHosts, nextIgnoredWords) {
			if (activationSource === "manual") {
				userOverride = true;
			}
			if (Array.isArray(nextExcludedHosts)) {
				excludedHosts = nextExcludedHosts;
			}
			const modeChanged = nextMode ? setMode(nextMode) : false;
			const ignoredChanged = Array.isArray(nextIgnoredWords)
				? setIgnoredWords(nextIgnoredWords)
				: false;

			if (desired) {
				if (cut) {
					if (activationSource === "manual") {
						source = "manual";
					}
					if (modeChanged || ignoredChanged) {
						reCutLive();
					} else {
						reportStateNow();
					}
				} else {
					cutPage(activationSource || "manual");
				}
			} else if (cut) {
				restorePage();
			} else {
				cancelVisibilityDeferral();
				reportStateNow();
			}
		}

		function isRootAutoEligible(settings) {
			if (!settings || settings.cutspel_auto !== true) {
				return false;
			}
			const list = Array.isArray(settings.cutspel_excluded_hosts)
				? settings.cutspel_excluded_hosts
				: excludedHosts;
			excludedHosts = list;
			if (isCurrentHostExcluded(list)) {
				return false;
			}
			if (doc.documentElement) {
				if (doc.documentElement.lang && !isEnglishLang(doc.documentElement.lang)) {
					return false;
				}
				if (
					(doc.documentElement.getAttribute &&
						doc.documentElement.getAttribute("translate") === "no") ||
					(doc.documentElement.classList &&
						doc.documentElement.classList.contains("notranslate"))
				) {
					return false;
				}
			}
			return true;
		}

		async function readSettings() {
			if (!chromeApi || !chromeApi.storage || !chromeApi.storage.local) {
				return {
					cutspel_mode: mode,
					cutspel_auto: false,
					cutspel_excluded_hosts: excludedHosts,
					cutspel_ignored_words: ignoredWords,
				};
			}
			return await chromeApi.storage.local.get([
				"cutspel_mode",
				"cutspel_basic",
				"cutspel_auto",
				"cutspel_excluded_hosts",
				"cutspel_ignored_words",
			]);
		}

		function resolveModeFromSettings(settings) {
			if (
				settings.cutspel_mode === "advanced" ||
				settings.cutspel_mode === "intermediate" ||
				settings.cutspel_mode === "basic"
			) {
				return settings.cutspel_mode;
			}
			return settings.cutspel_basic === "-1" ? "advanced" : "basic";
		}

		async function startAuto() {
			if (userOverride || cut || !doc.body) {
				return;
			}
			const settings = await readSettings();
			if (userOverride || cut) {
				return;
			}
			if (!isRootAutoEligible(settings)) {
				return;
			}
			setMode(resolveModeFromSettings(settings));
			if (Array.isArray(settings.cutspel_ignored_words)) {
				setIgnoredWords(settings.cutspel_ignored_words);
			}

			if (doc.visibilityState === "hidden") {
				cancelVisibilityDeferral();
				visibilityHandler = async () => {
					if (doc.visibilityState !== "visible") return;
					cancelVisibilityDeferral();
					if (userOverride || cut) return;
					const latest = await readSettings();
					if (userOverride || cut || !isRootAutoEligible(latest)) return;
					setMode(resolveModeFromSettings(latest));
					if (Array.isArray(latest.cutspel_ignored_words)) {
						setIgnoredWords(latest.cutspel_ignored_words);
					}
					cutPage("auto");
				};
				doc.addEventListener("visibilitychange", visibilityHandler);
				return;
			}

			cutPage("auto");
		}

		async function reconcileAfterLifecycleResume() {
			const settings = await readSettings();
			const latestMode = resolveModeFromSettings(settings);
			const modeChanged = setMode(latestMode);
			const ignoredChanged = Array.isArray(settings.cutspel_ignored_words)
				? setIgnoredWords(settings.cutspel_ignored_words)
				: false;
			if (Array.isArray(settings.cutspel_excluded_hosts)) {
				excludedHosts = settings.cutspel_excluded_hosts;
			}

			if (cut && source === "auto") {
				if (!isRootAutoEligible(settings)) {
					restorePage();
					return;
				}
			}

			if (cut) {
				if (modeChanged || ignoredChanged) {
					reCutLive();
				} else {
					reportStateNow();
				}
			} else if (!userOverride && isRootAutoEligible(settings)) {
				cutPage("auto");
			} else {
				reportStateNow();
			}
		}

		function handleStorageChange(changes, area) {
			if (area !== "local") return;

			if (changes.cutspel_excluded_hosts) {
				excludedHosts = Array.isArray(changes.cutspel_excluded_hosts.newValue)
					? changes.cutspel_excluded_hosts.newValue
					: excludedHosts;
				if (isCurrentHostExcluded(excludedHosts)) {
					cancelVisibilityDeferral();
					if (cut && source === "auto") {
						restorePage();
						return;
					}
				}
			}

			if (changes.cutspel_auto && changes.cutspel_auto.newValue === false) {
				cancelVisibilityDeferral();
				if (cut && source === "auto") {
					restorePage();
					return;
				}
			}

			let needsReCut = false;
			if (changes.cutspel_mode) {
				if (setMode(changes.cutspel_mode.newValue)) {
					needsReCut = true;
				}
			}
			if (changes.cutspel_ignored_words) {
				if (setIgnoredWords(changes.cutspel_ignored_words.newValue)) {
					needsReCut = true;
				}
			}
			if (needsReCut && cut) {
				reCutLive();
			}
		}

		function handleRuntimeMessage(message, _sender, sendResponse) {
			if (!message || typeof message !== "object") return false;
			if (message.action === "cutspel_ping") {
				sendResponse({
					cut,
					count: cut ? computeLiveCount() : 0,
					source,
				});
				return false;
			}
			return false;
		}

		// Wire browser listeners
		if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged) {
			chromeApi.storage.onChanged.addListener(handleStorageChange);
		}
		if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
			chromeApi.runtime.onMessage.addListener(handleRuntimeMessage);
		}

		if (win.addEventListener) {
			win.addEventListener("pagehide", () => {
				if (cut) {
					safeSendMessage({
						action: "cutspel_state",
						cut: false,
						count: 0,
						source,
						reason: "pagehide",
						docId: instanceDocId,
					});
				}
			});

			win.addEventListener("pageshow", (event) => {
				if (event && event.persisted) {
					reconcileAfterLifecycleResume();
				}
			});
		}

		if (doc.addEventListener) {
			doc.addEventListener("prerenderingchange", () => {
				reconcileAfterLifecycleResume();
			});
		}

		if (win.navigation && win.navigation.addEventListener) {
			win.navigation.addEventListener("navigatesuccess", () => {
				if (cut) {
					reportStateNow();
				}
			});
		}

		return {
			setEnabled,
			startAuto,
			restorePage,
			reCutLive,
			reconcileAfterLifecycleResume,
			handleStorageChange,
			getState: () => ({
				cut,
				count: cut ? computeLiveCount() : 0,
				source,
				mode,
				userOverride,
			}),
		};
	}

	// Export factory for Node unit tests
	globalThis.__CUTSPEL_CREATE_CONTROLLER = createController;

	if (typeof window !== "undefined" && typeof document !== "undefined") {
		globalThis.__cutspelV2 = createController({
			window,
			document,
			chrome: typeof chrome !== "undefined" ? chrome : null,
			words: globalThis.__CUTSPEL_WORDS,
			cutter: globalThis.__CUTSPEL_CUTTER,
			hosts: globalThis.__CUTSPEL_HOSTS,
		});
	}
})();
