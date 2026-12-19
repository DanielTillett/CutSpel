import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createMockOptionsEnv({ initialLocal = {}, hasAllSites = false, removeResult = true } = {}) {
	const local = { ...initialLocal };
	let permissionGranted = hasAllSites;
	const elements = new Map();
	const docListeners = new Map();
	const storageListeners = [];

	class MockEl {
		constructor(tag, id = "") {
			this.tagName = tag.toUpperCase();
			this.id = id;
			this.value = "";
			this.checked = false;
			this.disabled = false;
			this.className = "";
			this.title = "";
			this.attrs = new Map();
			this.children = [];
			this.listeners = new Map();
			this._text = "";
		}
		get textContent() {
			if (this.children.length > 0) {
				return this.children.map((c) => c.textContent).join("");
			}
			return this._text;
		}
		set textContent(v) {
			this.children = [];
			this._text = String(v);
		}
		setAttribute(k, v) {
			this.attrs.set(k, String(v));
		}
		appendChild(child) {
			if (child && child.isFragment) {
				this.children.push(...child.children);
			} else {
				this.children.push(child);
			}
			return child;
		}
		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, []);
			this.listeners.get(type).push(fn);
		}
		async trigger(type, event = { preventDefault() {} }) {
			for (const fn of this.listeners.get(type) || []) {
				await fn(event);
			}
		}
	}

	const basicRadio = new MockEl("input", "basic_mode");
	basicRadio.value = "basic";
	basicRadio.checked = true;
	const interRadio = new MockEl("input", "intermediate_mode");
	interRadio.value = "intermediate";
	const advRadio = new MockEl("input", "advanced_mode");
	advRadio.value = "advanced";

	for (const [id, tag] of [
		["basic_desc", "span"],
		["intermediate_desc", "span"],
		["advanced_desc", "span"],
		["show_badge", "input"],
		["auto_mode", "input"],
		["auto_status", "p"],
		["playground_input", "textarea"],
		["playground_output", "output"],
		["playground_stats", "span"],
		["playground_reset", "button"],
		["ignore_form", "form"],
		["ignore_input", "input"],
		["ignore_clear", "button"],
		["ignore_status", "p"],
		["ignore_list", "ul"],
		["exclude_form", "form"],
		["exclude_input", "input"],
		["exclude_reset", "button"],
		["exclude_status", "p"],
		["exclude_list", "ul"],
	]) {
		elements.set(id, new MockEl(tag, id));
	}
	elements.set("basic_mode", basicRadio);
	elements.set("intermediate_mode", interRadio);
	elements.set("advanced_mode", advRadio);

	const document = {
		getElementById: (id) => elements.get(id) || null,
		querySelectorAll: (sel) => (sel === "input[name='mode']" ? [basicRadio, interRadio, advRadio] : []),
		createElement: (tag) => new MockEl(tag),
		createTextNode: (text) => ({ textContent: String(text) }),
		createDocumentFragment: () => ({
			isFragment: true,
			children: [],
			appendChild(c) {
				this.children.push(c);
				return c;
			},
		}),
		addEventListener: (type, fn) => {
			if (!docListeners.has(type)) docListeners.set(type, []);
			docListeners.get(type).push(fn);
		},
	};

	const chrome = {
		runtime: {
			getURL: (rel) => `chrome-extension://testid/${rel || ""}`,
			sendMessage: async (msg) => (msg && msg.action === "cutspel_sync_auto" ? { ok: true } : null),
		},
		permissions: {
			contains: async () => permissionGranted,
			request: async () => {
				permissionGranted = true;
				return true;
			},
			remove: async () => {
				if (removeResult) {
					permissionGranted = false;
					return true;
				}
				return false;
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
	};

	const ctx = { document, chrome, URL };
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "words.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "lib/hosts.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "lib/cutter.js"), "utf8"), ctx);
	vm.runInNewContext(fs.readFileSync(path.join(ROOT, "options.js"), "utf8"), ctx);

	async function boot() {
		for (const fn of docListeners.get("DOMContentLoaded") || []) {
			await fn();
		}
		await new Promise((r) => setTimeout(r, 10));
	}

	return { elements, local, boot };
}

test("options.js initializes playground, switches modes, adds excluded sites, and warns if permission removal fails", async () => {
	const { elements, local, boot } = createMockOptionsEnv({
		initialLocal: { cutspel_mode: "basic", cutspel_auto: true, cutspel_excluded_hosts: ["google.*"] },
		hasAllSites: true,
		removeResult: false,
	});

	await boot();

	// Playground renders cut text & word counts dynamically
	assert.ok(elements.get("playground_output").textContent.includes("Peple"));
	assert.ok(elements.get("playground_stats").textContent.includes("words cut"));
	assert.ok(elements.get("basic_desc").textContent.includes("859"));
	assert.ok(elements.get("intermediate_desc").textContent.includes("2,949"));
	assert.ok(elements.get("advanced_desc").textContent.includes("4,290"));

	// Switching to Intermediate updates storage & playground output
	elements.get("basic_mode").checked = false;
	elements.get("intermediate_mode").checked = true;
	await elements.get("intermediate_mode").trigger("change");
	assert.equal(local.cutspel_mode, "intermediate");
	assert.ok(elements.get("playground_output").textContent.includes("Meanwile"));

	// Switching to Advanced updates storage & playground output
	elements.get("intermediate_mode").checked = false;
	elements.get("advanced_mode").checked = true;
	await elements.get("advanced_mode").trigger("change");
	assert.equal(local.cutspel_mode, "advanced");
	assert.ok(elements.get("playground_output").textContent.includes("U’r"));

	// Adding an ignored word updates storage & restores it in the playground immediately
	elements.get("ignore_input").value = "People";
	await elements.get("ignore_form").trigger("submit");
	assert.deepEqual(structuredClone(local.cutspel_ignored_words), ["people"]);
	assert.ok(elements.get("playground_output").textContent.includes("People"));

	// Adding an excluded site normalizes and persists it
	elements.get("exclude_input").value = "https://Docs.Example.COM/page";
	await elements.get("exclude_form").trigger("submit");
	assert.deepEqual(structuredClone(local.cutspel_excluded_hosts), ["google.*", "docs.example.com"]);

	// Disabling Automatic mode when Chrome refuses permissions.remove shows explicit warning
	elements.get("auto_mode").checked = false;
	await elements.get("auto_mode").trigger("change");
	assert.equal(local.cutspel_auto, false);
	assert.equal(elements.get("auto_status").className, "status-msg error");
	assert.ok(elements.get("auto_status").textContent.includes("chrome://extensions"));
});
