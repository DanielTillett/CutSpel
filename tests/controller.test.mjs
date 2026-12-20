import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Minimal deterministic DOM + ShadowRoot + TreeWalker + MutationObserver harness for Node tests
// Deterministic test clock for the content script's TIME_SLICE_MS work slicing. Frozen by default, so a
// test's whole DOM is processed in one synchronous slice on any machine (a real clock made results depend
// on runner speed: a slow first slice deferred the remaining nodes to setTimeout and failed sync asserts).
// Set clock.tick > 0 to advance time on every now() call and force the yielding path.
function createTestClock() {
	const clock = {
		t: 0,
		tick: 0,
		now() {
			const value = clock.t;
			clock.t += clock.tick;
			return value;
		},
	};
	return clock;
}

function createMockDom({ hostname = "example.com", htmlLang = "en", clock = createTestClock() } = {}) {
	class MockNode {
		constructor(nodeType) {
			this.nodeType = nodeType;
			this.parentNode = null;
			this.childNodes = [];
		}
		get parentElement() {
			return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
		}
		get isConnected() {
			let cur = this;
			while (cur) {
				if (cur === doc) return true;
				if (cur.host) {
					cur = cur.host;
				} else {
					cur = cur.parentNode;
				}
			}
			return false;
		}
		getRootNode() {
			let cur = this;
			while (cur.parentNode) cur = cur.parentNode;
			return cur;
		}
		contains(other) {
			let cur = other;
			while (cur) {
				if (cur === this) return true;
				cur = cur.parentNode;
			}
			return false;
		}
		appendChild(child) {
			if (child.parentNode) {
				child.parentNode.removeChild(child);
			}
			child.parentNode = this;
			this.childNodes.push(child);
			return child;
		}
		removeChild(child) {
			const idx = this.childNodes.indexOf(child);
			if (idx !== -1) {
				this.childNodes.splice(idx, 1);
				child.parentNode = null;
			}
			return child;
		}
	}

	class MockText extends MockNode {
		constructor(value) {
			super(3);
			this.nodeValue = value;
		}
	}

	class MockShadowRoot extends MockNode {
		constructor(host) {
			super(11);
			this.host = host;
		}
		querySelector(sel) {
			return findFirst(this, sel);
		}
	}

	class MockElement extends MockNode {
		constructor(tagName) {
			super(1);
			this.tagName = tagName;
			this.attrs = new Map();
			this.classSet = new Set();
			this.isContentEditable = false;
			this.shadowRoot = null;
			this.classList = {
				add: (c) => this.classSet.add(c),
				remove: (c) => this.classSet.delete(c),
				contains: (c) => this.classSet.has(c),
			};
		}
		get lang() {
			return this.attrs.get("lang") || "";
		}
		set lang(val) {
			this.attrs.set("lang", val);
		}
		getAttribute(name) {
			return this.attrs.has(name) ? this.attrs.get(name) : null;
		}
		setAttribute(name, val) {
			this.attrs.set(name, String(val));
			if (name === "contenteditable") {
				this.isContentEditable = val !== "false";
			}
		}
		attachShadow() {
			this.shadowRoot = new MockShadowRoot(this);
			return this.shadowRoot;
		}
		querySelector(sel) {
			return findFirst(this, sel);
		}
		querySelectorAll(sel) {
			const out = [];
			collectAll(this, sel, out);
			return out;
		}
	}

	function matchesSelector(el, sel) {
		if (sel === "*") return true;
		if (sel === "[lang]") return Boolean(el.lang);
		return false;
	}

	function findFirst(root, sel) {
		for (const c of root.childNodes) {
			if (c.nodeType === 1) {
				if (matchesSelector(c, sel)) return c;
				const nested = findFirst(c, sel);
				if (nested) return nested;
			}
		}
		return null;
	}

	function collectAll(root, sel, out) {
		for (const c of root.childNodes) {
			if (c.nodeType === 1) {
				if (matchesSelector(c, sel)) out.push(c);
				collectAll(c, sel, out);
			}
		}
	}

	const listeners = new Map();
	const doc = new MockNode(9);
	doc.visibilityState = "visible";
	doc.documentElement = new MockElement("HTML");
	if (htmlLang) doc.documentElement.lang = htmlLang;
	doc.body = new MockElement("BODY");
	doc.appendChild(doc.documentElement);
	doc.documentElement.appendChild(doc.body);

	doc.createElement = (tag) => new MockElement(tag);
	doc.createTextNode = (val) => new MockText(val);
	doc.addEventListener = (type, fn) => {
		if (!listeners.has(type)) listeners.set(type, new Set());
		listeners.get(type).add(fn);
	};
	doc.removeEventListener = (type, fn) => {
		listeners.get(type)?.delete(fn);
	};
	doc.dispatchEvent = (type, event) => {
		for (const fn of listeners.get(type) || []) {
			fn(event);
		}
	};

	doc.createTreeWalker = (root, whatToShow, filter) => {
		const nodes = [];
		function traverse(parent) {
			for (const child of parent.childNodes) {
				if (child.nodeType === 1) {
					const decision = filter ? filter.acceptNode(child) : 3;
					if (decision === 2) {
						continue; // FILTER_REJECT: prune subtree
					}
					if (decision === 1) {
						nodes.push(child);
					}
					traverse(child);
				} else if (child.nodeType === 3) {
					const decision = filter ? filter.acceptNode(child) : 1;
					if (decision === 1) {
						nodes.push(child);
					}
				}
			}
		}
		traverse(root);
		let idx = -1;
		return {
			get currentNode() {
				return idx >= 0 && idx < nodes.length ? nodes[idx] : root;
			},
			nextNode() {
				idx++;
				return idx < nodes.length ? nodes[idx] : null;
			},
		};
	};

	const observers = [];
	class MockMutationObserver {
		constructor(cb) {
			this.cb = cb;
			this.targets = new Set();
			observers.push(this);
		}
		observe(target) {
			this.targets.add(target);
		}
		disconnect() {
			this.targets.clear();
		}
		trigger(records) {
			if (this.targets.size > 0) {
				this.cb(records);
			}
		}
	}

	const winListeners = new Map();
	const win = {
		location: { hostname, ancestorOrigins: [] },
		MutationObserver: MockMutationObserver,
		performance: { now: () => clock.now() },
		addEventListener(type, fn) {
			if (!winListeners.has(type)) winListeners.set(type, new Set());
			winListeners.get(type).add(fn);
		},
		dispatchEvent(type, event) {
			for (const fn of winListeners.get(type) || []) fn(event);
		},
	};

	const sentMessages = [];
	const storageData = {
		cutspel_mode: "basic",
		cutspel_auto: false,
		cutspel_excluded_hosts: ["google.*"],
	};
	const storageListeners = [];
	const messageListeners = [];

	const chromeApi = {
		runtime: {
			sendMessage(msg) {
				sentMessages.push(msg);
				return Promise.resolve();
			},
			onMessage: {
				addListener(fn) {
					messageListeners.push(fn);
				},
			},
		},
		storage: {
			local: {
				get(keys) {
					const out = {};
					for (const k of Array.isArray(keys) ? keys : [keys]) {
						if (k in storageData) out[k] = storageData[k];
					}
					return Promise.resolve(out);
				},
				set(obj) {
					const changes = {};
					for (const [k, v] of Object.entries(obj)) {
						changes[k] = { oldValue: storageData[k], newValue: v };
						storageData[k] = v;
					}
					for (const fn of storageListeners) fn(changes, "local");
					return Promise.resolve();
				},
			},
			onChanged: {
				addListener(fn) {
					storageListeners.push(fn);
				},
			},
		},
	};

	return {
		doc,
		win,
		clock,
		chromeApi,
		observers,
		sentMessages,
		storageData,
		messageListeners,
	};
}

function loadController(domOpts) {
	const env = createMockDom(domOpts);
	const ctx = {
		setTimeout,
		clearTimeout,
		WeakMap,
		WeakSet,
		WeakRef,
		URL,
	};
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "words.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "lib/hosts.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "lib/cutter.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "content-script.js"), "utf8"), ctx);

	const controller = ctx.__CUTSPEL_CREATE_CONTROLLER({
		window: env.win,
		document: env.doc,
		chrome: env.chromeApi,
		words: ctx.__CUTSPEL_WORDS,
		cutter: ctx.__CUTSPEL_CUTTER,
		hosts: ctx.__CUTSPEL_HOSTS,
	});
	return { controller, ...env };
}

test("skips code, pre, svg (lowercase), notranslate, translate=no, editable, and non-English lang while honoring nested lang=en", () => {
	const { controller, doc } = loadController();

	const prose = doc.createElement("P");
	const proseText = doc.createTextNode("The people are reading.");
	prose.appendChild(proseText);

	const pre = doc.createElement("PRE");
	const code = doc.createElement("CODE");
	const codeText = doc.createTextNode("while (true) { break; }");
	code.appendChild(codeText);
	pre.appendChild(code);

	const svg = doc.createElement("svg"); // lowercase tagName as in real SVG DOM
	const svgText = doc.createTextNode("people");
	svg.appendChild(svgText);

	const noTrans = doc.createElement("DIV");
	noTrans.setAttribute("translate", "no");
	const noTransText = doc.createTextNode("people");
	noTrans.appendChild(noTransText);

	const noTransClass = doc.createElement("SPAN");
	noTransClass.classList.add("notranslate");
	const noTransClassText = doc.createTextNode("people");
	noTransClass.appendChild(noTransClassText);

	const fr = doc.createElement("DIV");
	fr.lang = "fr";
	const frText = doc.createTextNode("people");
	const enInner = doc.createElement("SPAN");
	enInner.lang = "en";
	const enInnerText = doc.createTextNode("people");
	enInner.appendChild(enInnerText);
	fr.appendChild(frText);
	fr.appendChild(enInner);

	doc.body.appendChild(prose);
	doc.body.appendChild(pre);
	doc.body.appendChild(svg);
	doc.body.appendChild(noTrans);
	doc.body.appendChild(noTransClass);
	doc.body.appendChild(fr);

	controller.setEnabled(true, "manual", "basic");

	assert.equal(proseText.nodeValue, "Th peple ar readng.");
	assert.equal(codeText.nodeValue, "while (true) { break; }");
	assert.equal(svgText.nodeValue, "people");
	assert.equal(noTransText.nodeValue, "people");
	assert.equal(noTransClassText.nodeValue, "people");
	assert.equal(frText.nodeValue, "people");
	assert.equal(enInnerText.nodeValue, "peple");

	controller.setEnabled(false, "manual");
	assert.equal(proseText.nodeValue, "The people are reading.");
	assert.equal(enInnerText.nodeValue, "people");
});

test("yields work in time slices on slow machines and still cuts every node, including nested lang=en", async () => {
	const { controller, doc, clock } = loadController();
	const texts = [];
	for (let i = 0; i < 6; i++) {
		const p = doc.createElement("P");
		const t = doc.createTextNode("people");
		p.appendChild(t);
		doc.body.appendChild(p);
		texts.push(t);
	}
	const fr = doc.createElement("DIV");
	fr.lang = "fr";
	const enInner = doc.createElement("SPAN");
	enInner.lang = "en";
	const enInnerText = doc.createTextNode("people");
	enInner.appendChild(enInnerText);
	fr.appendChild(enInner);
	doc.body.appendChild(fr);
	texts.push(enInnerText);

	clock.tick = 10; // every node exceeds the 6 ms slice, as on a slow or cold CI runner
	controller.setEnabled(true, "manual", "basic");
	assert.ok(
		texts.some((t) => t.nodeValue === "people"),
		"work should be deferred to later slices when the time budget is exceeded"
	);

	for (let i = 0; i < 100 && texts.some((t) => t.nodeValue !== "peple"); i++) {
		await new Promise((r) => setTimeout(r, 0));
	}
	assert.deepEqual(
		texts.map((t) => t.nodeValue),
		texts.map(() => "peple")
	);

	clock.tick = 0;
	controller.setEnabled(false, "manual");
	assert.ok(texts.every((t) => t.nodeValue === "people"));
});

test("strictly prevents double-cutting chained words on re-walks and streamed appends", async () => {
	const { controller, doc, observers } = loadController();

	const p = doc.createElement("P");
	const t = doc.createTextNode("dessert added alley exciting");
	p.appendChild(t);
	doc.body.appendChild(p);

	controller.setEnabled(true, "manual", "advanced");
	assert.equal(t.nodeValue, "desert add ally exiting");

	// Overlapping mutation re-delivering same container & child must NOT double-cut
	observers.at(-1).trigger([{ type: "childList", addedNodes: [p, t] }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(t.nodeValue, "desert add ally exiting");

	// Streamed append (nodeValue += chunk) must cut only the new suffix and preserve original
	t.nodeValue += " desserts";
	observers.at(-1).trigger([{ type: "characterData", target: t }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(t.nodeValue, "desert add ally exiting deserts");

	// Restore puts back the complete original including streamed suffix
	controller.setEnabled(false, "manual");
	assert.equal(t.nodeValue, "dessert added alley exciting desserts");
});

test("walks and restores open Shadow DOM and honors focusin & attribute editability", async () => {
	const { controller, doc, observers } = loadController();

	const host = doc.createElement("DIV");
	const sr = host.attachShadow();
	const shadowP = doc.createElement("P");
	const shadowText = doc.createTextNode("The people are reading.");
	shadowP.appendChild(shadowText);
	sr.appendChild(shadowP);
	doc.body.appendChild(host);

	controller.setEnabled(true, "manual", "basic");
	assert.equal(shadowText.nodeValue, "Th peple ar readng.");
	assert.equal(controller.getState().count, 4);

	// Simulating focusin into editable host inside shadow root restores subtree immediately
	shadowP.isContentEditable = true;
	doc.dispatchEvent("focusin", {
		target: host,
		composedPath: () => [shadowP, sr, host, doc.body],
	});
	assert.equal(shadowText.nodeValue, "The people are reading.");

	// Programmatic attribute change to translate="no" restores another node
	const box = doc.createElement("DIV");
	const boxText = doc.createTextNode("people");
	box.appendChild(boxText);
	doc.body.appendChild(box);
	observers.at(-1).trigger([{ type: "childList", addedNodes: [box] }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(boxText.nodeValue, "peple");

	box.setAttribute("translate", "no");
	observers.at(-1).trigger([{ type: "attributes", target: box, attributeName: "translate" }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(boxText.nodeValue, "people");
});

test("live Basic<->Advanced switch updates in place and Auto-off restores auto-cut but keeps manual cuts", async () => {
	const { controller, doc, chromeApi, storageData } = loadController();
	storageData.cutspel_auto = true;
	storageData.cutspel_mode = "basic";

	const p = doc.createElement("P");
	const t = doc.createTextNode("The people ate dessert.");
	p.appendChild(t);
	doc.body.appendChild(p);

	await controller.startAuto();
	assert.equal(t.nodeValue, "Th peple ate dessert."); // dessert is Advanced-only

	// Live switch to Advanced re-cuts immediately
	await chromeApi.storage.local.set({ cutspel_mode: "advanced" });
	assert.equal(t.nodeValue, "Th peple ate desert.");

	// Live switch back to Basic restores dessert while keeping Basic cuts
	await chromeApi.storage.local.set({ cutspel_mode: "basic" });
	assert.equal(t.nodeValue, "Th peple ate dessert.");

	// Turning Automatic Mode OFF restores auto-cut page
	await chromeApi.storage.local.set({ cutspel_auto: false });
	assert.equal(t.nodeValue, "The people ate dessert.");
	assert.equal(controller.getState().cut, false);

	// Now enable manually, toggle auto on then off — manual page stays cut!
	controller.setEnabled(true, "manual", "basic");
	assert.equal(t.nodeValue, "Th peple ate dessert.");
	await chromeApi.storage.local.set({ cutspel_auto: true });
	await chromeApi.storage.local.set({ cutspel_auto: false });
	assert.equal(t.nodeValue, "Th peple ate dessert.");
	assert.equal(controller.getState().cut, true);
});

test("manual restore sets userOverride so delayed startAuto cannot re-cut the page", async () => {
	const { controller, doc, storageData } = loadController();
	storageData.cutspel_auto = true;

	const p = doc.createElement("P");
	const t = doc.createTextNode("The people");
	p.appendChild(t);
	doc.body.appendChild(p);

	controller.setEnabled(true, "manual", "basic");
	controller.setEnabled(false, "manual");
	assert.equal(t.nodeValue, "The people");

	await controller.startAuto();
	assert.equal(t.nodeValue, "The people");
	assert.equal(controller.getState().cut, false);
});

test("Automatic mode skips non-English html lang while manual click still cuts", async () => {
	const { controller, doc, storageData } = loadController({ htmlLang: "de" });
	storageData.cutspel_auto = true;

	const p = doc.createElement("P");
	const t = doc.createTextNode("The people");
	p.appendChild(t);
	doc.body.appendChild(p);

	await controller.startAuto();
	assert.equal(t.nodeValue, "The people");

	controller.setEnabled(true, "manual", "basic");
	assert.equal(t.nodeValue, "Th peple");
});

test("1-char cuts (you -> u) survive re-walks & mode switches and restore cleanly", async () => {
	const { controller, doc, observers, chromeApi } = loadController();

	const p = doc.createElement("P");
	const t = doc.createTextNode("you");
	p.appendChild(t);
	doc.body.appendChild(p);

	controller.setEnabled(true, "manual", "basic");
	assert.equal(t.nodeValue, "u");

	// Re-walk via overlapping mutation must preserve saved original
	observers.at(-1).trigger([{ type: "childList", addedNodes: [p, t] }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(t.nodeValue, "u");

	// Live mode switch must keep original
	await chromeApi.storage.local.set({ cutspel_mode: "advanced" });
	assert.equal(t.nodeValue, "u");

	// Restore puts back "you"
	controller.setEnabled(false, "manual");
	assert.equal(t.nodeValue, "you");
});

test("page overwrite (you -> u -> update) is not corrupted as streamed append, while whitespace append survives pending restore & mode switch", async () => {
	const { controller, doc, observers, chromeApi } = loadController();

	const p1 = doc.createElement("P");
	const t1 = doc.createTextNode("you");
	p1.appendChild(t1);
	const p2 = doc.createElement("P");
	const t2 = doc.createTextNode("The people");
	p2.appendChild(t2);
	const p3 = doc.createElement("P");
	const t3 = doc.createTextNode("The people ate dessert");
	p3.appendChild(t3);
	doc.body.appendChild(p1);
	doc.body.appendChild(p2);
	doc.body.appendChild(p3);

	controller.setEnabled(true, "manual", "basic");
	assert.equal(t1.nodeValue, "u");
	assert.equal(t2.nodeValue, "Th peple");
	assert.equal(t3.nodeValue, "Th peple ate dessert");

	// Website overwrites "u" with "update" — must NEVER produce "youpdate"!
	t1.nodeValue = "update";
	observers.at(-1).trigger([{ type: "characterData", target: t1 }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(t1.nodeValue, "update");

	// Streamed whitespace append followed by mode switch BEFORE 80ms flush preserves original
	t3.nodeValue += " more people";
	await chromeApi.storage.local.set({ cutspel_mode: "advanced" });
	assert.equal(t3.nodeValue, "Th peple ate desert mor peple");

	// Streamed whitespace & punctuation appends followed by immediate restore BEFORE 80ms flush restore cleanly
	const p4 = doc.createElement("P");
	const t4 = doc.createTextNode("People");
	p4.appendChild(t4);
	doc.body.appendChild(p4);
	observers.at(-1).trigger([{ type: "childList", addedNodes: [p4] }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(t4.nodeValue, "Peple");

	t2.nodeValue += " are";
	t4.nodeValue += ".";
	controller.setEnabled(false, "manual");
	assert.equal(t1.nodeValue, "update");
	assert.equal(t2.nodeValue, "The people are");
	assert.equal(t3.nodeValue, "The people ate dessert more people");
	assert.equal(t4.nodeValue, "People.");
});

test("hyperlink with string .host inside <code> stays excluded, moving cut node into editable restores it, and Auto skips <html translate=no>", async () => {
	const { controller, doc, observers } = loadController();

	const code = doc.createElement("CODE");
	const link = doc.createElement("A");
	link.host = "example.com"; // HTMLAnchorElement.host is a string!
	const linkText = doc.createTextNode("people");
	link.appendChild(linkText);
	code.appendChild(link);

	const editable = doc.createElement("DIV");
	editable.isContentEditable = true;

	const movable = doc.createElement("P");
	const movableText = doc.createTextNode("people");
	movable.appendChild(movableText);

	doc.body.appendChild(code);
	doc.body.appendChild(editable);
	doc.body.appendChild(movable);

	controller.setEnabled(true, "manual", "basic");
	assert.equal(linkText.nodeValue, "people");
	assert.equal(movableText.nodeValue, "peple");

	// Moving cut paragraph into contenteditable restores it immediately
	editable.appendChild(movable);
	observers.at(-1).trigger([{ type: "childList", target: editable, addedNodes: [movable] }]);
	assert.equal(movableText.nodeValue, "people");

	// Dynamic update inside <code><a href> must stay untouched
	linkText.nodeValue = "reading";
	observers.at(-1).trigger([{ type: "characterData", target: linkText }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(linkText.nodeValue, "reading");

	// Automatic mode skips <html translate="no"> cleanly instead of reporting cut=true
	const env2 = loadController();
	env2.doc.documentElement.setAttribute("translate", "no");
	env2.storageData.cutspel_auto = true;
	const p = env2.doc.createElement("P");
	const t = env2.doc.createTextNode("The people");
	p.appendChild(t);
	env2.doc.body.appendChild(p);
	await env2.controller.startAuto();
	assert.equal(env2.controller.getState().cut, false);
	assert.equal(t.nodeValue, "The people");
});

test("detach -> count sweep -> reattach preserves restoration and overwrite does not double-count", async () => {
	const { controller, doc, observers } = loadController();

	const p = doc.createElement("P");
	const t = doc.createTextNode("people");
	p.appendChild(t);
	doc.body.appendChild(p);

	controller.setEnabled(true, "manual", "basic");
	assert.equal(t.nodeValue, "peple");
	assert.equal(controller.getState().count, 1);

	// Detach -> sweep count (0) -> reattach -> count returns to 1 & restores cleanly!
	doc.body.removeChild(p);
	assert.equal(controller.getState().count, 0);
	doc.body.appendChild(p);
	assert.equal(controller.getState().count, 1);

	// Overwrite people -> xyz -> after must yield count 1 (never 2!)
	t.nodeValue = "xyz";
	observers.at(-1).trigger([{ type: "characterData", target: t }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(controller.getState().count, 0);

	t.nodeValue = "after";
	observers.at(-1).trigger([{ type: "characterData", target: t }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(t.nodeValue, "aftr");
	assert.equal(controller.getState().count, 1);

	controller.setEnabled(false, "manual");
	assert.equal(t.nodeValue, "after");
});

test("third-party iframe embedded in excluded top-level site skips Automatic mode", async () => {
	const { controller, doc, win, storageData } = loadController({ hostname: "widget.example.org" });
	win.location.ancestorOrigins = ["https://www.google.com.au"];
	storageData.cutspel_auto = true;

	const p = doc.createElement("P");
	const t = doc.createTextNode("The people");
	p.appendChild(t);
	doc.body.appendChild(p);

	await controller.startAuto();
	assert.equal(t.nodeValue, "The people");
	assert.equal(controller.getState().cut, false);
});

test("shadow root inside excluded ancestor (<pre> / lang=fr) is never cut, and <html translate=no> still allows manual clicks", () => {
	const { controller, doc } = loadController();
	doc.documentElement.setAttribute("translate", "no");

	const p = doc.createElement("P");
	const pText = doc.createTextNode("The people");
	p.appendChild(pText);

	const pre = doc.createElement("PRE");
	const preHost = doc.createElement("DIV");
	const preSr = preHost.attachShadow();
	const preShadowText = doc.createTextNode("while (true) { people }");
	preSr.appendChild(preShadowText);
	pre.appendChild(preHost);

	const fr = doc.createElement("DIV");
	fr.lang = "fr";
	const frHost = doc.createElement("DIV");
	const frSr = frHost.attachShadow();
	const frShadowText = doc.createTextNode("people");
	frSr.appendChild(frShadowText);
	fr.appendChild(frHost);

	doc.body.appendChild(p);
	doc.body.appendChild(pre);
	doc.body.appendChild(fr);

	controller.setEnabled(true, "manual", "basic");
	assert.equal(pText.nodeValue, "Th peple");
	assert.equal(preShadowText.nodeValue, "while (true) { people }");
	assert.equal(frShadowText.nodeValue, "people");
});

test("count sweep during pending streaming append does not lose WeakRef restoration tracking", async () => {
	const { controller, doc, observers } = loadController();

	const p = doc.createElement("P");
	const t = doc.createTextNode("The people");
	p.appendChild(t);
	doc.body.appendChild(p);

	controller.setEnabled(true, "manual", "basic");
	assert.equal(t.nodeValue, "Th peple");

	// Simulate streaming append BEFORE the 80ms mutation flush runs, and sweep count in between
	t.nodeValue += " are";
	assert.equal(controller.getState().count, 0); // pending append not yet reconciled
	observers.at(-1).trigger([{ type: "characterData", target: t }]);
	await new Promise((r) => setTimeout(r, 110));
	assert.equal(t.nodeValue, "Th peple ar");
	assert.equal(controller.getState().count, 3);

	controller.setEnabled(false, "manual");
	assert.equal(t.nodeValue, "The people are");
});

test("live cutspel_ignored_words changes immediately re-cut active pages without reload", async () => {
	const { controller, doc, chromeApi } = loadController();

	const p = doc.createElement("P");
	const t = doc.createTextNode("People love Apple's browser.");
	p.appendChild(t);
	doc.body.appendChild(p);

	controller.setEnabled(true, "manual", "advanced");
	assert.equal(t.nodeValue, "Peple lov Apl's browsr.");

	// Adding "apple" immediately restores Apple's while keeping other cuts
	await chromeApi.storage.local.set({ cutspel_ignored_words: ["Apple"] });
	assert.equal(t.nodeValue, "Peple lov Apple's browsr.");

	// Removing it cuts Apple's again
	await chromeApi.storage.local.set({ cutspel_ignored_words: [] });
	assert.equal(t.nodeValue, "Peple lov Apl's browsr.");
});

