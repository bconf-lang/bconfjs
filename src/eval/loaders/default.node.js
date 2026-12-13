/** @import {LoadedFile} from "../types.d.ts" */

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Reads files from disk. Specifiers resolve against the importing file's directory, or the current
 * working directory when there is no importing file. Paths and `file:` URLs are accepted, and ids
 * are absolute paths.
 *
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function defaultFileLoader(specifier, from) {
    const specifierPath = /^file:/i.test(specifier) ? fileURLToPath(specifier) : specifier;
    const base =
        from === undefined
            ? process.cwd()
            : dirname(resolve(/^file:/i.test(from) ? fileURLToPath(from) : from));
    const id = resolve(base, specifierPath);
    return { id, source: decoder.decode(await readFile(id)) };
}
