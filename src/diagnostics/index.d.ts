import type {
    BconfErrorOptions,
    Diagnostic,
    ErrorCode,
    RelatedInformation,
    SourceLocation,
} from "./types.d.ts";

export type * from "./types.d.ts";

/**
 * Base class for every error produced by bconf.
 *
 * `reason` describes the problem, and `message` adds where it is.
 */
export declare class BconfError extends Error {
    code: ErrorCode;
    readonly reason: string;
    loc: SourceLocation | undefined;
    filename: string | undefined;
    related: RelatedInformation[] | undefined;
    constructor(code: ErrorCode, reason: string, opts?: BconfErrorOptions);
    toDiagnostic(): Diagnostic;
}

/**
 * Maps source offsets to 1-based row and column numbers.
 *
 * Line starts are collected on the first call to `locationAt`, then found by binary search.
 */
export declare class LineIndex {
    constructor(source: string);
    locationAt(offset: number): SourceLocation;
}
