/** @import {LoadedFile} from "../types.d.ts" */

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchFile, isRemote } from "./remote.js";

/**
 * Reads files from disk, and fetches `http:` and `https:` URLs. Specifiers resolve against the
 * importing file's directory or URL, or the current working directory when there is no importing
 * file. Ids are absolute paths, or URLs for remote files.
 *
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function defaultFileLoader(specifier, from) {
    // Everything a remote file names is a URL, so it can never read from disk.
    if (isRemote(from)) {
        return fetchFile(new URL(specifier, from));
    }

    if (isRemote(specifier)) {
        return fetchFile(new URL(specifier));
    }

    const specifierPath = /^file:/i.test(specifier) ? fileURLToPath(specifier) : specifier;
    const base =
        from === undefined
            ? process.cwd()
            : dirname(resolve(/^file:/i.test(from) ? fileURLToPath(from) : from));
    const id = resolve(base, specifierPath);
    return { id, source: await readFile(id) };
}
