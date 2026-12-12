import type {
    BconfErrorOptions,
    Diagnostic,
    ErrorCode,
    ErrorParams,
    RelatedInformation,
    SourceLocation,
} from "./types.d.ts";

export type * from "./types.d.ts";

/**
 * Base class for every error produced by bconf.
 *
 * The error keeps structured data; `message` is generated from its code and parameters.
 */
export declare class BconfError<C extends ErrorCode = ErrorCode> extends Error {
    code: C;
    params: ErrorParams[C];
    readonly reason: string;
    loc: SourceLocation | undefined;
    filename: string | undefined;
    related: RelatedInformation[] | undefined;
    constructor(code: C, params: ErrorParams[C], opts?: BconfErrorOptions);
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
