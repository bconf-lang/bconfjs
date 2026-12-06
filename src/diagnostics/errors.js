/**
 * @import {Token} from "../types/tokens.js"
 * @import {ErrorCodeValue} from "./constants.js"
 * @import {
 *   Diagnostic,
 *   ErrorParams,
 *   RelatedInformation,
 *   SourceLocation
 * } from "./diagnostics.js"
 */
import { ErrorMessages } from "./constants.js";

/**
 * Base class for every error produced by bconf.
 *
 * `message` is the full one-line representation (reason + location) so stack traces and plain
 * logging stay useful. `reason` excludes the location, which is what `toDiagnostic()` exposes to
 * tooling.
 */
export class BconfError extends Error {
    /** @type {ErrorCodeValue} */ code;
    /** @type {ErrorParams} */ params;
    /** @type {string} */ reason;
    /** @type {"error" | "warning"} */ severity;
    /** @type {SourceLocation | undefined} */ loc;
    /** @type {string | undefined} */ filename;
    /** @type {string | undefined} */ hint;
    /** @type {RelatedInformation[] | undefined} */ related;
    /** @type {number | undefined} */ length;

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
    constructor(code, params = {}, opts = {}) {
        const reason = getErrorMessage(code, params);
        super(formatReason(reason, opts.loc, opts.filename), { cause: opts.cause });

        this.name = new.target.name;
        this.code = code;
        this.params = params;
        this.reason = reason;
        this.severity = opts.severity ?? "error";
        this.loc = opts.loc;
        this.filename = opts.filename;
        this.hint = opts.hint;
        this.related = opts.related;
        this.length = opts.length;
    }

    /** @returns {Diagnostic} */
    toDiagnostic() {
        return {
            severity: this.severity,
            code: this.code,
            reason: this.reason,
            loc: this.loc,
            filename: this.filename,
            hint: this.hint,
            related: this.related,
            length: this.length,
        };
    }

    /**
     * Boundary helper for errors created by free functions that only know a location. The
     * constructed message is recomputed once; callers should still prefer passing `filename` at the
     * throw site.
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

export class LexError extends BconfError {
    /** @type {string | undefined} */ literal;

    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {ConstructorParameters<typeof BconfError>[2]} [opts]
     */
    constructor(code, params = {}, opts = {}) {
        super(code, params, opts);
        this.literal = params.literal;
    }
}

export class ParseError extends BconfError {
    /** @type {Token | undefined} */ found;
    /** @type {ErrorParams["expectedTypes"]} */ expected;

    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {ConstructorParameters<typeof BconfError>[2]} [opts]
     */
    constructor(code, params = {}, opts = {}) {
        super(code, params, opts);
        this.found = params.found;
        this.expected = params.expectedTypes;
    }
}

export class EvaluationError extends BconfError {}

/**
 * @param {ErrorCodeValue} code
 * @param {ErrorParams} params
 * @returns {string}
 */
function getErrorMessage(code, params) {
    const template = ErrorMessages[code];
    if (template === undefined) {
        throw new Error(`Missing error message template for ${code}`);
    }

    return template(params);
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

    const location = `${loc.row}:${loc.col}`;
    return `${reason} at ${filename === undefined ? location : `${filename}:${location}`}`;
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
export function formatDiagnostic(diagnostic, source) {
    const location = formatLocation(diagnostic);
    const header = `${location === undefined ? "" : `${location}: `}${diagnostic.severity}[${diagnostic.code}]: ${diagnostic.reason}`;
    const lines = [header];

    if (source !== undefined && diagnostic.loc !== undefined && source.length > 0) {
        lines.push(renderSourceFrame(diagnostic, source));
    }

    if (diagnostic.hint !== undefined) {
        lines.push(`  = help: ${diagnostic.hint}`);
    }

    for (const related of diagnostic.related ?? []) {
        const relatedLocation = formatLocation(related);
        lines.push(
            `  = note: ${related.reason}${relatedLocation === undefined ? "" : ` (${relatedLocation})`}`,
        );
    }

    return lines.join("\n");
}

/**
 * @param {Diagnostic} diagnostic
 * @param {string} source
 * @returns {string}
 */
function renderSourceFrame(diagnostic, source) {
    const loc = /** @type {SourceLocation} */ (diagnostic.loc);
    const offset = Math.min(Math.max(loc.offset, 0), source.length);
    const lineStart = offset === 0 ? 0 : source.lastIndexOf("\n", offset - 1) + 1;
    const lineEnd = source.indexOf("\n", offset);
    const rawLine = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const column = Math.min(Math.max(offset - lineStart, 0), line.length);
    const displayLine = expandTabs(line);
    const caretIndent = expandTabs(line.slice(0, column)).length;
    const available = Math.max(line.length - column, 0);
    const width = Math.max(1, Math.min(diagnostic.length ?? 1, available));
    const rowLabel = String(loc.row);
    const gutter = " ".repeat(rowLabel.length);

    return [
        `  ${rowLabel} | ${displayLine}`,
        `  ${gutter} | ${" ".repeat(caretIndent)}${"^".repeat(width)}`,
    ].join("\n");
}

/**
 * @param {string} text
 * @returns {string}
 */
function expandTabs(text) {
    return text.replaceAll("\t", "    ");
}
