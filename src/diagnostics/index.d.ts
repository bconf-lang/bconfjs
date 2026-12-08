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
 * The error keeps structured data; `message` is generated from its code and parameters.
 */
export declare class BconfError extends Error {
    code: ErrorCodeValue;
    params: ErrorParams;
    readonly reason: string;
    loc: SourceLocation | undefined;
    filename: string | undefined;
    related: RelatedInformation[] | undefined;
    length: number | undefined;
    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ErrorOptions);
    toDiagnostic(): Diagnostic;
    withFilename(filename: string | undefined): this;
}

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
