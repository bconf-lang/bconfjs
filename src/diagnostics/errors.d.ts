import type { Token } from "../types/tokens.js";
import type { ErrorCodeValue } from "./constants.js";
import type { Diagnostic, ErrorParams, RelatedInformation, SourceLocation } from "./diagnostics.js";
/**
 * Base class for every error produced by bconf.
 *
 * `message` is the full one-line representation (reason + location) so stack traces and plain
 * logging stay useful. `reason` excludes the location, which is what `toDiagnostic()` exposes to
 * tooling.
 */
export declare class BconfError extends Error {
    /** @type {ErrorCodeValue} */ code: ErrorCodeValue;
    /** @type {ErrorParams} */ params: ErrorParams;
    /** @type {string} */ reason: string;
    /** @type {"error" | "warning"} */ severity: "error" | "warning";
    /** @type {SourceLocation | undefined} */ loc: SourceLocation | undefined;
    /** @type {string | undefined} */ filename: string | undefined;
    /** @type {string | undefined} */ hint: string | undefined;
    /** @type {RelatedInformation[] | undefined} */ related: RelatedInformation[] | undefined;
    /** @type {number | undefined} */ length: number | undefined;
    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {{
     *     loc?: SourceLocation | undefined;
     *     filename?: string | undefined;
     *     severity?: "error" | "warning" | undefined;
     *     hint?: string | undefined;
     *     related?: RelatedInformation[] | undefined;
     *     length?: number | undefined;
     *     cause?: unknown;
     * }} [opts]
     */
    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: {
        loc?: SourceLocation | undefined;
        filename?: string | undefined;
        severity?: "error" | "warning" | undefined;
        hint?: string | undefined;
        related?: RelatedInformation[] | undefined;
        length?: number | undefined;
        cause?: unknown;
    });
    /** @returns {Diagnostic} */
    toDiagnostic(): Diagnostic;
    /**
     * Boundary helper for errors created by free functions that only know a location. The
     * constructed message is recomputed once; callers should still prefer passing `filename` at the
     * throw site.
     *
     * @param {string | undefined} filename
     * @returns {this}
     */
    withFilename(filename: string | undefined): this;
}
export declare class LexError extends BconfError {
    /** @type {string | undefined} */ literal: string | undefined;
    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {ConstructorParameters<typeof BconfError>[2]} [opts]
     */
    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ConstructorParameters<typeof BconfError>[2]);
}
export declare class ParseError extends BconfError {
    /** @type {Token | undefined} */ found: Token | undefined;
    /** @type {ErrorParams["expectedTypes"]} */ expected: ErrorParams["expectedTypes"];
    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {ConstructorParameters<typeof BconfError>[2]} [opts]
     */
    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ConstructorParameters<typeof BconfError>[2]);
}
export declare class EvaluationError extends BconfError {
}
/**
 * @param {string} reason
 * @param {SourceLocation | undefined} loc
 * @param {string | undefined} filename
 * @returns {string}
 */
export declare function formatReason(reason: string, loc: SourceLocation | undefined, filename: string | undefined): string;
/**
 * @param {{ filename?: string | undefined; loc?: SourceLocation | undefined }} value
 * @returns {string | undefined}
 */
export declare function formatLocation(value: {
    filename?: string | undefined;
    loc?: SourceLocation | undefined;
}): string | undefined;
/**
 * Renders a single diagnostic, optionally with a source frame.
 *
 * Source text is intentionally not stored on diagnostics: callers already have it, and keeping it
 * out of the error makes diagnostics cheap to serialize.
 *
 * @param {Diagnostic} diagnostic
 * @param {string} [source]
 * @returns {string}
 */
export declare function formatDiagnostic(diagnostic: Diagnostic, source?: string): string;
