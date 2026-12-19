#!/usr/bin/env node
/**
 * Zero-dependency real-Chrome E2E smoke test (and optional store screenshot capture)
 * using Chrome DevTools Protocol (CDP) over Node's built-in WebSocket.
 *
 * Usage:
 *   node tests/e2e-chrome.mjs                # run E2E smoke test against unpacked extension
 *   node tests/e2e-chrome.mjs --screenshots  # also capture refreshed 1280x800 Options screenshot
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function findChromeBinary() {
	const candidates = [
		process.env.CHROME_PATH,
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/google-chrome-stable",
		"/usr/bin/chromium",
		"/usr/bin/chromium-browser",
	].filter(Boolean);
	for (const p of candidates) {
		if (fs.existsSync(p)) return p;
	}
	return null;
}

class CdpClient {
	constructor(wsUrl) {
		this.wsUrl = wsUrl;
		this.nextId = 1;
		this.pending = new Map();
		this.ws = null;
	}
	async connect() {
		this.ws = new WebSocket(this.wsUrl);
		await new Promise((resolve, reject) => {
			this.ws.addEventListener("open", resolve, { once: true });
			this.ws.addEventListener("error", reject, { once: true });
		});
		this.ws.addEventListener("message", (evt) => {
			const msg = JSON.parse(String(evt.data));
			if (msg.id && this.pending.has(msg.id)) {
				const { resolve, reject } = this.pending.get(msg.id);
				this.pending.delete(msg.id);
				if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
				else resolve(msg.result);
			}
		});
	}
	send(method, params = {}, sessionId = undefined) {
		const id = this.nextId++;
		const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.ws.send(JSON.stringify(payload));
		});
	}
	close() {
		if (this.ws) this.ws.close();
	}
}

function waitForDevToolsWsUrl(chromeProc, timeoutMs = 15000) {
	return new Promise((resolve, reject) => {
		let stderrBuf = "";
		const timer = setTimeout(() => {
			reject(new Error(`Timed out waiting for Chrome DevTools endpoint.\nstderr:\n${stderrBuf.slice(-1000)}`));
		}, timeoutMs);

		const onData = (chunk) => {
			stderrBuf += String(chunk);
			const match = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
			if (match) {
				clearTimeout(timer);
				chromeProc.stderr.off("data", onData);
				resolve(match[1]);
			}
		};
		chromeProc.stderr.on("data", onData);
		chromeProc.once("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`Chrome exited early with code ${code}.\nstderr:\n${stderrBuf.slice(-1000)}`));
		});
	});
}

function startFixtureServer() {
	const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>CutSpel E2E Fixture</title></head>
<body>
  <article>
    <p id="prose">The people are reading numbers at the centre with their browser.</p>
    <pre><code id="code">while (true) { break; }</code></pre>
    <div id="editable" contenteditable="true">The people should stay editable</div>
    <div id="french" lang="fr">The people<span id="nested-en" lang="en">The people</span></div>
    <div id="shadow-host"></div>
  </article>
  <script>
    const host = document.getElementById("shadow-host");
    const sr = host.attachShadow({ mode: "open" });
    const p = document.createElement("p");
    p.id = "shadow-prose";
    p.textContent = "People are reading inside open Shadow DOM.";
    sr.appendChild(p);
  </script>
</body>
</html>`;

	return new Promise((resolve) => {
		const server = http.createServer((_req, res) => {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(html);
		});
		server.listen(0, "127.0.0.1", () => {
			resolve({ server, port: server.address().port });
		});
	});
}

async function run() {
	const chromeBin = findChromeBinary();
	if (!chromeBin) {
		if (process.env.CI) {
			throw new Error("Google Chrome / Chromium binary not found in CI environment.");
		}
		console.log("SKIP: Google Chrome / Chromium binary not found.");
		return;
	}

	const captureScreenshots = process.argv.includes("--screenshots");
	const distChrome = path.join(ROOT, "dist", "chrome");
	const extPath = fs.existsSync(path.join(distChrome, "manifest.json")) ? distChrome : ROOT;
	const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cutspel-e2e-"));
	const { server, port: fixturePort } = await startFixtureServer();

	const chromeProc = spawn(
		chromeBin,
		[
			"--remote-debugging-port=0",
			`--user-data-dir=${userDataDir}`,
			"--enable-unsafe-extension-debugging",
			`--load-extension=${extPath}`,
			"--headless=new",
			"--no-first-run",
			"--no-default-browser-check",
			"--window-size=1280,800",
			"about:blank",
		],
		{ stdio: ["ignore", "pipe", "pipe"] }
	);

	let cdp;
	try {
		const wsUrl = await waitForDevToolsWsUrl(chromeProc);
		cdp = new CdpClient(wsUrl);
		await cdp.connect();

		// Load unpacked CutSpel via Chrome's official CDP Extensions.loadUnpacked (Chrome 137+)
		// with fallback to discovering the service worker target on older Chromium builds.
		let extId = null;
		try {
			const loaded = await cdp.send("Extensions.loadUnpacked", { path: extPath });
			if (loaded && loaded.id) {
				extId = loaded.id;
			}
		} catch {
			// Fallback for Chromium builds that use --load-extension directly
		}

		if (!extId) {
			const deadline = Date.now() + 10000;
			while (Date.now() < deadline && !extId) {
				const { targetInfos } = await cdp.send("Target.getTargets");
				const sw = targetInfos.find(
					(t) =>
						t.url &&
						t.url.startsWith("chrome-extension://") &&
						t.url.endsWith("/background.js") &&
						t.title &&
						!t.title.includes("thunk")
				);
				if (sw) {
					extId = new URL(sw.url).hostname;
					break;
				}
				await new Promise((r) => setTimeout(r, 150));
			}
		}
		assert.ok(extId, "CutSpel MV3 extension failed to load in real Chrome");
		console.log(`Loaded unpacked CutSpel in real Chrome (extensionId=${extId})`);

		// 1. Test real Options page (3 tiers, Live Playground, Ignored Words)
		const { targetId: optTarget } = await cdp.send("Target.createTarget", {
			url: `chrome-extension://${extId}/options.html`,
		});
		const { sessionId: optSession } = await cdp.send("Target.attachToTarget", {
			targetId: optTarget,
			flatten: true,
		});
		await cdp.send("Runtime.enable", {}, optSession);
		await cdp.send("Page.enable", {}, optSession);
		await cdp.send(
			"Emulation.setDeviceMetricsOverride",
			{ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
			optSession
		);
		await new Promise((r) => setTimeout(r, 600));

		const optCheck = await cdp.send(
			"Runtime.evaluate",
			{
				awaitPromise: true,
				returnByValue: true,
				expression: `(async () => {
					const deadline = Date.now() + 8000;
					while (Date.now() < deadline) {
						const el = document.getElementById("playground_output");
						if (el && el.textContent && el.textContent.trim().length > 0) break;
						await new Promise(r => setTimeout(r, 50));
					}
					const out = document.getElementById("playground_output");
					if (!out) throw new Error("playground_output not found; url=" + location.href + " ready=" + document.readyState);
					const basicText = out.textContent;
					// Click Intermediate radio label & verify update
					document.querySelector("label[for='intermediate_mode']").click();
					await new Promise(r => setTimeout(r, 80));
					const interText = out.textContent;
					// Click Advanced radio label & verify update
					document.querySelector("label[for='advanced_mode']").click();
					await new Promise(r => setTimeout(r, 80));
					const advText = out.textContent;
					// Add "people" to Never Cut These Words and confirm immediate restore in playground
					const ignoreInput = document.getElementById("ignore_input");
					ignoreInput.value = "people";
					document.getElementById("ignore_form").dispatchEvent(new Event("submit", { cancelable: true }));
					await new Promise(r => setTimeout(r, 80));
					const ignoredText = out.textContent;
					// Reset back to Basic & clear ignore list for clean screenshot
					document.getElementById("ignore_clear").click();
					document.querySelector("label[for='basic_mode']").click();
					await new Promise(r => setTimeout(r, 80));
					return { basicText, interText, advText, ignoredText };
				})()`,
			},
			optSession
		);
		if (optCheck.exceptionDetails) {
			throw new Error(`Options page evaluation error: ${JSON.stringify(optCheck.exceptionDetails)}`);
		}
		const optVals = optCheck.result && optCheck.result.value;
		assert.ok(optVals, `Expected optVals object, got: ${JSON.stringify(optCheck)}`);
		assert.ok(optVals.basicText.includes("Peple"), "Basic playground should cut People -> Peple");
		assert.ok(optVals.basicText.includes("Meanwhile"), "Basic playground should leave Meanwhile uncut");
		assert.ok(optVals.interText.includes("Meanwile"), "Intermediate playground should cut Meanwhile -> Meanwile");
		assert.ok(optVals.advText.includes("U’r"), "Advanced playground should cut You’re -> U’r");
		assert.ok(optVals.advText.includes("tecnicl"), "Advanced playground should cut technical -> tecnicl");
		assert.ok(optVals.ignoredText.includes("People"), "Ignored word 'people' must stay uncut in playground");
		console.log("PASS: Real Chrome Options page (3 tiers, Live Playground, Ignored Words)");

		if (captureScreenshots) {
			const { data } = await cdp.send(
				"Page.captureScreenshot",
				{ format: "png", clip: { x: 0, y: 0, width: 1280, height: 800, scale: 1 } },
				optSession
			);
			const outPath = path.join(ROOT, "store/screenshots/261021_CutSpel_screenshot_4_options.png");
			fs.writeFileSync(outPath, Buffer.from(data, "base64"));
			console.log(`Captured refreshed 1280x800 Options screenshot -> ${outPath}`);
		}

		// Switch mode to Intermediate via Options page before testing real toolbar click on fixture page
		await cdp.send(
			"Runtime.evaluate",
			{
				awaitPromise: true,
				expression: `(async () => {
					document.querySelector("label[for='intermediate_mode']").click();
					await new Promise(r => setTimeout(r, 80));
				})()`,
			},
			optSession
		);

		// 2. Test real background.js toolbar click (Extensions.triggerAction) on fixture page
		const { targetId: pageTarget } = await cdp.send("Target.createTarget", {
			url: `http://127.0.0.1:${fixturePort}/`,
		});
		const { sessionId: pageSession } = await cdp.send("Target.attachToTarget", {
			targetId: pageTarget,
			flatten: true,
		});
		await cdp.send("Runtime.enable", {}, pageSession);
		await cdp.send("Target.activateTarget", { targetId: pageTarget });
		await new Promise((r) => setTimeout(r, 400));

		// Discover the Chrome "tab" targetId required by CDP Extensions.triggerAction
		const { targetInfos: tabTargets } = await cdp.send("Target.getTargets", {
			filter: [{ type: "tab" }],
		});
		const fixtureTab = tabTargets.find((t) => t.url && t.url.startsWith(`http://127.0.0.1:${fixturePort}/`));
		const actionTargetId = fixtureTab ? fixtureTab.targetId : pageTarget;

		// Trigger the REAL toolbar action button via CDP -> background.js -> chrome.scripting.executeScript!
		await cdp.send("Extensions.triggerAction", { id: extId, targetId: actionTargetId });
		await new Promise((r) => setTimeout(r, 400));

		const cutCheck = await cdp.send(
			"Runtime.evaluate",
			{
				returnByValue: true,
				expression: `({
					cutProse: document.getElementById("prose").textContent,
					cutCode: document.getElementById("code").textContent,
					cutEditable: document.getElementById("editable").textContent,
					cutFrenchDirect: document.getElementById("french").firstChild.nodeValue,
					cutNestedEn: document.getElementById("nested-en").textContent,
					cutShadow: document.getElementById("shadow-host").shadowRoot.getElementById("shadow-prose").textContent
				})`,
			},
			pageSession
		);
		if (cutCheck.exceptionDetails) {
			throw new Error(`Cut evaluation error: ${JSON.stringify(cutCheck.exceptionDetails)}`);
		}
		const d = cutCheck.result.value;
		assert.equal(d.cutProse, "Th peple ar readng numbrs at th centr with ther browsr.");
		assert.equal(d.cutCode, "while (true) { break; }");
		assert.equal(d.cutEditable, "The people should stay editable");
		assert.equal(d.cutFrenchDirect, "The people");
		assert.equal(d.cutNestedEn, "Th peple");
		assert.equal(d.cutShadow, "Peple ar readng inside open Shado DOM.");

		// Trigger toolbar action a SECOND time to verify full real-extension restoration!
		await cdp.send("Extensions.triggerAction", { id: extId, targetId: actionTargetId });
		await new Promise((r) => setTimeout(r, 250));

		const restoreCheck = await cdp.send(
			"Runtime.evaluate",
			{
				returnByValue: true,
				expression: `({
					restoredProse: document.getElementById("prose").textContent,
					restoredShadow: document.getElementById("shadow-host").shadowRoot.getElementById("shadow-prose").textContent
				})`,
			},
			pageSession
		);
		const r = restoreCheck.result.value;
		assert.equal(r.restoredProse, "The people are reading numbers at the centre with their browser.");
		assert.equal(r.restoredShadow, "People are reading inside open Shadow DOM.");
		console.log("PASS: Real Chrome Extensions.triggerAction -> background.js injection, Shadow DOM, code/editable/lang protection & exact restore");
	} finally {
		if (cdp) cdp.close();
		if (chromeProc.exitCode === null) {
			chromeProc.kill("SIGTERM");
			await new Promise((resolve) => {
				const timer = setTimeout(() => {
					try {
						chromeProc.kill("SIGKILL");
					} catch {}
					resolve();
				}, 3000);
				chromeProc.once("exit", () => {
					clearTimeout(timer);
					resolve();
				});
			});
		}
		server.close();
		try {
			fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		} catch {
			// ignore lingering OS temp lock
		}
	}
}

run().catch((err) => {
	console.error("E2E FAILED:", err);
	process.exit(1);
});
