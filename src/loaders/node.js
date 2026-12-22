/** @import {LoadedFile} from "../eval/types.d.ts" */

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BconfError } from "../diagnostics/errors.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { fetchFile, isRemote } from "./remote.js";

/**
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function loadFile(specifier, from) {
    // Everything a remote file names is a URL, so it can never read from disk.
    if (isRemote(specifier) || isRemote(from)) {
        throw new BconfError(
            "eval.invalid-import",
            `Cannot load ${quoteLiteral(specifier)}: remote files are not allowed`,
        );
    }

    const base = from === undefined ? process.cwd() : dirname(resolve(toPath(from)));
    const id = resolve(base, toPath(specifier));
    return { id, source: await readFile(id) };
}

/**
 * @param {string} specifier
 * @param {string} [from]
 * @returns {Promise<LoadedFile>}
 */
export async function loadFileOrUrl(specifier, from) {
    return isRemote(specifier) || isRemote(from)
        ? fetchFile(new URL(specifier, isRemote(from) ? from : undefined))
        : loadFile(specifier, from);
}

/**
 * @param {string} location A path or `file:` URL
 * @returns {string}
 */
function toPath(location) {
    return /^file:/i.test(location) ? fileURLToPath(location) : location;
}
