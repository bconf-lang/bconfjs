/** @import {LoadedFile} from "../types.d.ts" */

import { fetchFile } from "./remote.js";

/**
 * Fetches files. Specifiers resolve against the importing file's URL, or the current page URL when
 * there is no importing file.
 *
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function defaultFileLoader(specifier, from) {
    const location = globalThis.location?.href;
    const base = from === undefined ? location : new URL(from, location).href;
    return fetchFile(new URL(specifier, base));
}
