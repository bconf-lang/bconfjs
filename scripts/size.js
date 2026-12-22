/* oxlint-disable no-console -- This script reports to the terminal. */

// Prints how much each entry point adds to a web page: bundled for browsers and minified, then
// compressed. Pass a git ref, such as `pnpm size main`, to compare with the source there.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";

const ROOT = resolve(import.meta.dirname, "..");

/**
 * @param {string} root Directory with the package in it
 * @returns {string[]} The path of each entry point, such as `bconfjs/core`
 */
function readEntries(root) {
    const { name, exports } = /** @type {{ name: string; exports: object }} */ (
        JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    );
    return Object.keys(exports).map((path) => name + path.slice(1));
}

/**
 * @param {string} root Directory with the package in it
 * @param {string} path Entry point to measure
 * @returns {Promise<{ minified: number; gzip: number }>}
 */
async function measure(root, path) {
    // This file does not exist. It is placed in the package, which can import itself by name.
    const entry = join(root, "entry.js");
    // The functions in core are left out, because its users choose which ones to import.
    const names = path.endsWith("/core") ? "m" : "* as m";
    const source = `import ${names} from "${path}"; console.log(m);`;
    const bundle = await rolldown({
        input: entry,
        platform: "browser",
        // Only `bconfjs/node` imports these.
        external: /^node:/,
        plugins: [
            {
                name: "entry",
                resolveId: (id) => (id === entry ? id : null),
                load: (id) => (id === entry ? source : null),
            },
        ],
    });
    const { output } = await bundle.generate({ minify: true });
    const { code } = output[0];

    return { minified: Buffer.byteLength(code), gzip: gzipSync(code, { level: 9 }).length };
}

/**
 * @param {number} size
 * @param {number} [base]
 * @returns {string}
 */
function format(size, base) {
    const change = base === undefined ? "" : ` (${((size / base - 1) * 100).toFixed(1)}%)`;
    return `${(size / 1000).toFixed(1)} kB${change}`;
}

const [ref] = process.argv.slice(2);
const base = ref === undefined ? undefined : mkdtempSync(join(tmpdir(), "bconfjs-size-"));

try {
    if (ref !== undefined && base !== undefined) {
        const archive = execFileSync("git", ["archive", ref, "src", "package.json"], { cwd: ROOT });
        execFileSync("tar", ["-x", "-C", base], { input: archive });
    }

    /** @type {Record<string, { minified: string; gzip: string }>} */
    const rows = {};
    const baseEntries = base === undefined ? [] : readEntries(base);
    for (const path of readEntries(ROOT)) {
        // oxlint-disable-next-line no-await-in-loop -- there are only a few, and each one is fast
        const size = await measure(ROOT, path);
        // An entry point can be missing from the other ref.
        const before =
            base !== undefined && baseEntries.includes(path)
                ? // oxlint-disable-next-line no-await-in-loop
                  await measure(base, path)
                : undefined;
        rows[path] = {
            minified: format(size.minified, before?.minified),
            gzip: format(size.gzip, before?.gzip),
        };
    }
    console.table(rows);
} finally {
    if (base !== undefined) {
        rmSync(base, { recursive: true });
    }
}
