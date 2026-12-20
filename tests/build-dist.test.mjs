import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

const { createZip, zipDirectory } = await import("../scripts/build-dist.mjs");

/** Minimal zip reader (central directory) used to check createZip independently of its writer. */
function readZip(buf) {
	const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	assert.ok(eocd >= 0, "end of central directory record present");
	const count = buf.readUInt16LE(eocd + 10);
	let p = buf.readUInt32LE(eocd + 16);
	const files = new Map();
	for (let i = 0; i < count; i++) {
		assert.equal(buf.readUInt32LE(p), 0x02014b50, "central directory signature");
		const method = buf.readUInt16LE(p + 10);
		const compSize = buf.readUInt32LE(p + 20);
		const size = buf.readUInt32LE(p + 24);
		const nameLen = buf.readUInt16LE(p + 28);
		const extraLen = buf.readUInt16LE(p + 30);
		const commentLen = buf.readUInt16LE(p + 32);
		const localOffset = buf.readUInt32LE(p + 42);
		const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
		const localNameLen = buf.readUInt16LE(localOffset + 26);
		const localExtraLen = buf.readUInt16LE(localOffset + 28);
		const start = localOffset + 30 + localNameLen + localExtraLen;
		const body = buf.subarray(start, start + compSize);
		const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
		assert.equal(data.length, size, `${name} uncompressed size`);
		files.set(name, data);
		p += 46 + nameLen + extraLen + commentLen;
	}
	return files;
}

test("createZip round-trips entries (deflated and stored), sorted, with UTF-8 names", () => {
	const big = Buffer.from("cut spelling ".repeat(500));
	const tiny = Buffer.from("x");
	const zip = createZip([
		{ name: "lib/cutter.js", data: big },
		{ name: "manifest.json", data: tiny },
		{ name: "naïve.txt", data: Buffer.from("café") },
	]);
	const files = readZip(zip);
	assert.deepEqual([...files.keys()], ["lib/cutter.js", "manifest.json", "naïve.txt"]);
	assert.ok(files.get("lib/cutter.js").equals(big));
	assert.ok(files.get("manifest.json").equals(tiny));
	assert.equal(files.get("naïve.txt").toString("utf8"), "café");
	assert.ok(zip.length < big.length, "repetitive content is compressed");
});

test("createZip is deterministic regardless of input order", () => {
	const a = createZip([
		{ name: "b.js", data: Buffer.from("2") },
		{ name: "a.js", data: Buffer.from("1") },
	]);
	const b = createZip([
		{ name: "a.js", data: Buffer.from("1") },
		{ name: "b.js", data: Buffer.from("2") },
	]);
	assert.ok(a.equals(b));
});

test("zipDirectory puts files at the zip root, skips .DS_Store, and passes unzip -t", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutspel-zip-"));
	try {
		fs.mkdirSync(path.join(dir, "lib"));
		fs.writeFileSync(path.join(dir, "manifest.json"), '{"manifest_version":3}\n');
		fs.writeFileSync(path.join(dir, "lib", "hosts.js"), "export {};\n");
		fs.writeFileSync(path.join(dir, ".DS_Store"), "junk");
		const zip = zipDirectory(dir);
		assert.deepEqual([...readZip(zip).keys()], ["lib/hosts.js", "manifest.json"]);
		assert.ok(zip.equals(zipDirectory(dir)), "same directory gives byte-identical zip");

		let unzipAvailable = true;
		try {
			execFileSync("unzip", ["-v"], { stdio: "ignore" });
		} catch {
			unzipAvailable = false;
		}
		if (unzipAvailable) {
			const zipPath = path.join(dir, "out.zip");
			fs.writeFileSync(zipPath, zip);
			const out = execFileSync("unzip", ["-t", zipPath], { encoding: "utf8" });
			assert.match(out, /No errors detected/);
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
