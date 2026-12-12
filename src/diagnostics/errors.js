/**
 * @import {
 *   BconfErrorOptions,
 *   Diagnostic,
 *   ErrorCode,
 *   ErrorParams,
 *   RelatedInformation,
 *   SourceLocation
 * } from "./types.d.ts"
 */
import { ErrorMessages } from "./messages.js";

/**
 * Base class for every error produced by bconf.
 *
 * The error retains its code and parameters; readable text is derived from those fields.
 *
 * @template {ErrorCode} [C=ErrorCode]
 */
export class BconfError extends Error {
    /** @type {C} */ code;
    /** @type {ErrorParams[C]} */ params;
    /** @type {SourceLocation | undefined} */ loc;
    /** @type {string | undefined} */ filename;
    /** @type {RelatedInformation[] | undefined} */ related;
    /** @type {number | undefined} */ length;

    /**
     * @param {C} code
     * @param {ErrorParams[C]} params
     * @param {BconfErrorOptions} [opts]
     */
    constructor(code, params, opts = {}) {
        super(formatReason(getErrorMessage(code, params), opts.loc, opts.filename), {
            cause: opts.cause,
        });

        this.name = "BconfError";
        this.code = code;
        this.params = params;
        this.loc = opts.loc;
        this.filename = opts.filename;
        this.related = opts.related;
        this.length =
            opts.length ??
            (opts.loc?.end === undefined ? undefined : opts.loc.end - opts.loc.offset);
    }

    /** @returns {string} */
    get reason() {
        return getErrorMessage(this.code, this.params);
    }

    /** @returns {Diagnostic} */
    toDiagnostic() {
        // The code/params pair is generic here, so the union member cannot be selected statically.
        const diagnostic = /** @type {Diagnostic} */ (
            /** @type {unknown} */ ({
                severity: "error",
                code: this.code,
                params: this.params,
                reason: this.reason,
            })
        );

        if (this.loc !== undefined) {
            diagnostic.loc = this.loc;
        }
        if (this.filename !== undefined) {
            diagnostic.filename = this.filename;
        }
        if (this.related !== undefined) {
            diagnostic.related = this.related;
        }
        if (this.length !== undefined) {
            diagnostic.length = this.length;
        }

        return diagnostic;
    }
}

/**
 * Adds the filename at a boundary that only knows it after the error is created.
 *
 * @template {ErrorCode} C
 * @param {BconfError<C>} error
 * @param {string | undefined} filename
 * @returns {BconfError<C>}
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
 * @param {string} code
 * @param {unknown} params
 * @returns {string}
 */
function getErrorMessage(code, params) {
    const table = /** @type {Record<string, (params: never) => string>} */ (ErrorMessages);
    const format = table[code];

    if (format === undefined) {
        return code;
    }

    return format(/** @type {never} */ (params));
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

    return `${reason} at ${formatLocation({ loc, filename })}`;
}

/**
 * @param {{ filename?: string | undefined; loc?: SourceLocation | undefined }} value
 * @returns {string | undefined}
 */
export function formatLocation(value) {
    if (value.loc === undefined) {
        return value.filename;
    }

    const location = `${value.loc.row}:${value.loc.col}`;
    return value.filename === undefined ? location : `${value.filename}:${location}`;
}
