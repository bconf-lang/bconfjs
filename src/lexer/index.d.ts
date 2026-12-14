import type { Diagnostic } from "../diagnostics/index.d.ts";

import type { LexerOpts, Token, TokenizeResult } from "./types.d.ts";

export type * from "./types.d.ts";

export declare class Lexer {
    constructor(input: string, opts?: LexerOpts);

    /** Diagnostics collected so far, in source order. */
    readonly diagnostics: Diagnostic[];

    nextToken(): Token;

    tokenize(): TokenizeResult;
}
