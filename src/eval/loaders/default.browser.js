/** @import {LoadedFile} from "../types.d.ts" */

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Fetches files over HTTP. Specifiers resolve against the importing file's URL, or the current page
 * URL when there is no importing file.
 *
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function defaultFileLoader(specifier, from) {
    const location = globalThis.location?.href;
    const base = from === undefined ? location : new URL(from, location).href;
    const path = /^file:/i.test(specifier) ? new URL(specifier).pathname : specifier;
    const url = new URL(path, base);
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Request for ${url.href} failed with status ${response.status}`);
    }

    return { id: url.href, source: decoder.decode(await response.arrayBuffer()) };
}
