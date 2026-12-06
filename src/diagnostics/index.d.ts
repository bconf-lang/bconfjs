import type { Token } from "../lexer/index.d.ts";

import type {
    Diagnostic,
    ErrorCodeMap,
    ErrorCodeValue,
    ErrorOptions,
    ErrorParams,
    RelatedInformation,
    SourceLocation,
} from "./types.d.ts";

export type * from "./types.d.ts";
export declare const ErrorCode: Readonly<ErrorCodeMap>;

/**
 * Base class for every error produced by bconf.
 *
 * `message` is the full one-line representation (reason + location) so stack traces and plain
 * logging stay useful. `reason` excludes the location, which is what `toDiagnostic()` exposes to
 * tooling.
 */
export declare class BconfError extends Error {
    code: ErrorCodeValue;
    params: ErrorParams;
    reason: string;
    severity: "error" | "warning";
    loc: SourceLocation | undefined;
    filename: string | undefined;
    hint: string | undefined;
    related: RelatedInformation[] | undefined;
    length: number | undefined;
    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ErrorOptions);
    toDiagnostic(): Diagnostic;
    withFilename(filename: string | undefined): this;
}

export declare class LexError extends BconfError {
    literal: string | undefined;
    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ErrorOptions);
}

export declare class ParseError extends BconfError {
    found: Token | undefined;
    expected: ErrorParams["expectedTypes"];
    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ErrorOptions);
}

export declare class EvaluationError extends BconfError {}

export declare function formatReason(
    reason: string,
    loc: SourceLocation | undefined,
    filename: string | undefined,
): string;

export declare function formatLocation(value: {
    filename?: string | undefined;
    loc?: SourceLocation | undefined;
}): string | undefined;

/**
 * Renders a single diagnostic, optionally with a source frame.
 *
 * Source text is intentionally not stored on diagnostics: callers already have it, and keeping it
 * out of the error makes diagnostics cheap to serialize.
 */
export declare function formatDiagnostic(diagnostic: Diagnostic, source?: string): string;
