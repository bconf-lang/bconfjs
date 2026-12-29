/* oxlint-disable no-console -- This script reports to the terminal. */

// Downloads the shared test suite of a version of the spec into test/suite/, such as
// `pnpm fetch-suite 0.7.1`. It replaces the copy of that version if there is one.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";

const ROOT = resolve(import.meta.dirname, "..");

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
    console.error(`[fetch-suite] ${message}`);
    process.exit(1);
}

/**
 * Reads a zip archive. It only supports what the archives of the suite use.
 *
 * @param {Buffer} zip
 * @returns {Map<string, Buffer>} The content of each file, by its path
 */
function unzip(zip) {
    /** @type {Map<string, Buffer>} */
    const files = new Map();
    // The end of the archive says where its directory is, which has an entry for each file.
    const end = zip.lastIndexOf("PK\x05\x06");
    let entry = zip.readUInt32LE(end + 16);

    for (let count = zip.readUInt16LE(end + 10); count > 0; count -= 1) {
        const size = zip.readUInt32LE(entry + 20);
        const nameEnd = entry + 46 + zip.readUInt16LE(entry + 28);
        const file = zip.readUInt32LE(entry + 42);
        const start = file + 30 + zip.readUInt16LE(file + 26) + zip.readUInt16LE(file + 28);

        files.set(
            zip.toString("utf8", entry + 46, nameEnd),
            inflateRawSync(zip.subarray(start, start + size)),
        );
        entry = nameEnd + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
    }

    return files;
}

const [version = "", ...rest] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version) || rest.length > 0) {
    fail("usage: pnpm fetch-suite <version>, such as 0.7.1");
}

const name = `bconf-v${version}-tests`;
const url = `https://bconf-lang.org/resources/v${version}/${name}.zip`;
const response = await fetch(url);
if (!response.ok) {
    fail(`${url} failed with status ${response.status}; does v${version} have a test suite?`);
}

// Everything is read before the old copy is removed, so that a failure leaves it as it was.
const files = unzip(Buffer.from(await response.arrayBuffer()));
const target = join(ROOT, "test/suite", `v${version}`);
/** @type {Map<string, Buffer>} */
const output = new Map();
for (const [path, content] of files) {
    const file = join(target, relative(name, path));
    if (relative(target, file).startsWith("..")) {
        fail(`${url} has an unexpected file: ${path}`);
    }
    output.set(file, content);
}

rmSync(target, { recursive: true, force: true });
for (const [file, content] of output) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
}
console.log(`[fetch-suite] Wrote ${output.size} files to ${relative(ROOT, target)}`);
