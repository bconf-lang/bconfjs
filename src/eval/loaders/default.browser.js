/** @import {LoadedFile} from "../../types/evaluation.js" */

/**
 * Fetches files over HTTP. Specifiers resolve against the importing file's URL, or the current page
 * URL when there is no importing file.
 *
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function defaultFileLoader(specifier, from) {
    const base = from ?? (typeof window === "undefined" ? undefined : window.location.href);
    if (base === undefined) {
        throw new Error(`Cannot resolve ${specifier} without a base URL`);
    }

    const url = new URL(specifier, base);
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Request for ${url.href} failed with status ${response.status}`);
    }

    return { id: url.href, source: await response.text() };
}
