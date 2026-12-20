import type { Diagnostic } from "../diagnostics/index.d.ts";

import type { LexerOpts, Token, TokenizeResult } from "./types.d.ts";

export type * from "./types.d.ts";

export declare class Lexer {
    constructor(input: string, opts?: LexerOpts);

    /** Diagnostics collected so far, in source order. */
    readonly diagnostics: Diagnostic[];

    nextToken(): Token;

    /**
     * Reads the next token in a directive argument position, where unquoted words are `Word`
     * tokens. On its own, `nextToken` never returns `Word`.
     */
    nextArgumentToken(): Token;

    tokenize(): TokenizeResult;
}
