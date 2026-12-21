/* oxlint-disable no-console -- This script reports to the terminal. */

// Prints how much each entry point adds to a web page: bundled for browsers and minified, then
// compressed. Pass a git ref, such as `pnpm size main`, to compare with the source there.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";

const ROOT = resolve(import.meta.dirname, "..");

/** Import statements that each stand for one way to use the package. */
const ENTRIES = {
    bconfjs: ["index.js"],
    "bconfjs + types": ["index.js", "types/index.js"],
    "bconfjs/types": ["types/index.js"],
    "bconfjs/eval": ["eval/index.js"],
    "bconfjs/parser": ["parser/index.js"],
    "bconfjs/lexer": ["lexer/index.js"],
    "bconfjs/diagnostics": ["diagnostics/index.js"],
};

/**
 * @param {string} root Directory with the package in it
 * @param {string[]} files
 * @returns {Promise<{ minified: number; gzip: number }>}
 */
async function measure(root, files) {
    const source = files
        .map((file, index) => {
            const path = JSON.stringify(join(root, "src", file));
            return `import * as m${index} from ${path}; console.log(m${index});`;
        })
        .join("\n");
    const bundle = await rolldown({
        input: "entry",
        platform: "browser",
        plugins: [
            {
                name: "entry",
                resolveId: (id) => (id === "entry" ? id : null),
                load: (id) => (id === "entry" ? source : null),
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
    for (const [name, files] of Object.entries(ENTRIES)) {
        // oxlint-disable-next-line no-await-in-loop -- there are only a few, and each one is fast
        const size = await measure(ROOT, files);
        // oxlint-disable-next-line no-await-in-loop
        const before = base === undefined ? undefined : await measure(base, files);
        rows[name] = {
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
