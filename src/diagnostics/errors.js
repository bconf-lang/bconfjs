/**
 * @import {ErrorCodeValue} from "./constants.js"
 * @import {
 *   Diagnostic,
 *   ErrorParams,
 *   RelatedInformation,
 *   SourceLocation
 * } from "./types.d.ts"
 */
import { ErrorMessages } from "./constants.js";

/**
 * Base class for every error produced by bconf.
 *
 * The error retains its code and parameters; readable text is derived from those fields.
 */
export class BconfError extends Error {
    /** @type {ErrorCodeValue} */ code;
    /** @type {ErrorParams} */ params;
    /** @type {SourceLocation | undefined} */ loc;
    /** @type {string | undefined} */ filename;
    /** @type {RelatedInformation[] | undefined} */ related;
    /** @type {number | undefined} */ length;

    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {{
     *     loc?: SourceLocation | undefined;
     *     filename?: string | undefined;
     *     related?: RelatedInformation[] | undefined;
     *     length?: number | undefined;
     *     cause?: unknown;
     * }} [opts]
     */
    constructor(code, params = {}, opts = {}) {
        super(formatReason(getErrorMessage(code, params), opts.loc, opts.filename), {
            cause: opts.cause,
        });

        this.name = "BconfError";
        this.code = code;
        this.params = params;
        this.loc = opts.loc;
        this.filename = opts.filename;
        this.related = opts.related;
        this.length = opts.length;
    }

    /** @returns {string} */
    get reason() {
        return getErrorMessage(this.code, this.params);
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
        if (this.length !== undefined) {
            diagnostic.length = this.length;
        }

        return diagnostic;
    }

    /**
     * Adds the filename at a boundary that only knows it after the error is created.
     *
     * @param {string | undefined} filename
     * @returns {this}
     */
    withFilename(filename) {
        if (this.filename !== undefined || filename === undefined) {
            return this;
        }

        this.filename = filename;
        this.message = formatReason(this.reason, this.loc, filename);
        return this;
    }
}

/**
 * @param {ErrorCodeValue} code
 * @param {ErrorParams} params
 * @returns {string}
 */
function getErrorMessage(code, params) {
    return ErrorMessages[code]?.(params) ?? params.message ?? code;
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
