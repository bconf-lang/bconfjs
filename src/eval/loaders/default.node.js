/** @import {LoadedFile} from "../../types/evaluation.js" */

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/**
 * Reads files from disk. Specifiers resolve against the importing file's directory, or the current
 * working directory when there is no importing file.
 *
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function defaultFileLoader(specifier, from) {
    const id = resolve(from === undefined ? process.cwd() : dirname(from), specifier);
    return { id, source: await readFile(id, "utf8") };
}
