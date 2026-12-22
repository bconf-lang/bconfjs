/** @import {LoadedFile} from "../eval/types.d.ts" */

import { fetchFile } from "./remote.js";

/**
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function loadUrl(specifier, from) {
    const location = globalThis.location?.href;
    const base = from === undefined ? location : new URL(from, location).href;
    return fetchFile(new URL(specifier, base));
}
