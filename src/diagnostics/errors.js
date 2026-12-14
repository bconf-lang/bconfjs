/**
 * @import {
 *   BconfErrorOptions,
 *   Diagnostic,
 *   ErrorCode,
 *   RelatedInformation,
 *   SourceLocation
 * } from "./types.d.ts"
 */

/**
 * Base class for every error produced by bconf.
 *
 * `reason` describes the problem, and `message` adds where it is.
 */
export class BconfError extends Error {
    /** @type {ErrorCode} */ code;
    /** @type {string} */ reason;
    /** @type {SourceLocation | undefined} */ loc;
    /** @type {string | undefined} */ filename;
    /** @type {RelatedInformation[] | undefined} */ related;

    /**
     * @param {ErrorCode} code
     * @param {string} reason Location-free description of the problem
     * @param {BconfErrorOptions} [opts]
     */
    constructor(code, reason, opts = {}) {
        super(formatReason(reason, opts.loc, opts.filename), {
            cause: opts.cause,
        });

        this.name = "BconfError";
        this.code = code;
        this.reason = reason;
        this.loc = opts.loc;
        this.filename = opts.filename;
        this.related = opts.related;
    }

    /** @returns {Diagnostic} */
    toDiagnostic() {
        /** @type {Diagnostic} */
        const diagnostic = {
            severity: "error",
            code: this.code,
            reason: this.reason,
        };

        if (this.loc !== undefined) {
            diagnostic.loc = this.loc;
        }
        if (this.filename !== undefined) {
            diagnostic.filename = this.filename;
        }
        if (this.related !== undefined) {
            diagnostic.related = this.related;
        }

        return diagnostic;
    }
}

/**
 * Adds the filename at a boundary that only knows it after the error is created.
 *
 * @param {BconfError} error
 * @param {string | undefined} filename
 * @returns {BconfError}
 */
export function attachFilename(error, filename) {
    if (error.filename !== undefined || filename === undefined) {
        return error;
    }

    error.filename = filename;
    error.message = formatReason(error.reason, error.loc, filename);
    return error;
}

/**
 * @param {string} reason
 * @param {SourceLocation | undefined} loc
 * @param {string | undefined} filename
 * @returns {string}
 */
export function formatReason(reason, loc, filename) {
    if (loc === undefined) {
        return reason;
    }

    const file = filename === undefined ? "" : `${filename}:`;
    return `${reason} at ${file}${loc.row}:${loc.col}`;
}
