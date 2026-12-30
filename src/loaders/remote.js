/** @import {LoadedFile} from "../eval/types.d.ts" */

import { quoteLiteral } from "../diagnostics/utils.js";

/**
 * @param {string | undefined} location
 * @returns {boolean} Whether it is an `http:` or `https:` URL
 */
export function isRemote(location) {
    return location !== undefined && /^https?:/i.test(location);
}

/**
 * @param {URL} url
 * @returns {Promise<LoadedFile>} Its id is the URL that the last redirect led to
 */
export async function fetchFile(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(
            `Request for ${quoteLiteral(url.href)} failed with status ${response.status}`,
        );
    }

    // Only a response that did not come from the network has an empty URL.
    return { id: response.url || url.href, source: new Uint8Array(await response.arrayBuffer()) };
}
