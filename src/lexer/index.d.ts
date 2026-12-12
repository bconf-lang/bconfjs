import type { Diagnostic } from "../diagnostics/index.d.ts";

import type { LexerOpts, Token, TokenizeResult, TokenType } from "./types.d.ts";

export type * from "./types.d.ts";

/** Token type names, keyed by themselves. */
export declare const TokenTypes: { readonly [K in TokenType]: K };

export declare class Lexer {
    constructor(input: string, opts?: LexerOpts);

    /** Diagnostics collected so far, in source order. */
    readonly diagnostics: Diagnostic[];

    nextToken(): Token;

    tokenize(): TokenizeResult;
}
