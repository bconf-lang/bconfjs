import type { Diagnostic } from "../diagnostics/index.d.ts";

import type { LexerOpts, Token, TokenType } from "./types.d.ts";

export type * from "./types.d.ts";

export type TokenizeResult = {
    tokens: Token[];
    diagnostics: Diagnostic[];
};

/** Token type names, keyed by themselves. */
export declare const TokenTypes: { readonly [K in TokenType]: K };

/** Character code points used by the lexer. */
export declare const Char: {
    readonly Tab: number;
    readonly LF: number;
    readonly CR: number;
    readonly Space: number;
    readonly Equals: number;
    readonly Question: number;
    readonly LessThan: number;
    readonly GreaterThan: number;
    readonly Dot: number;
    readonly Comma: number;
    readonly Pipe: number;
    readonly Semicolon: number;
    readonly LCurlyBrace: number;
    readonly RCurlyBrace: number;
    readonly LSquareBracket: number;
    readonly RSquareBracket: number;
    readonly LParen: number;
    readonly RParen: number;
    readonly DQuote: number;
    readonly Dollar: number;
    readonly At: number;
    readonly ForwardSlash: number;
    readonly Backslash: number;
    readonly LowercaseB: number;
    readonly LowercaseF: number;
    readonly LowercaseN: number;
    readonly LowercaseR: number;
    readonly LowercaseT: number;
    readonly LowercaseU: number;
    readonly UppercaseU: number;
};

export declare class Lexer {
    constructor(input: string, opts?: LexerOpts);

    nextToken(): Token;

    reset(input: string, opts?: LexerOpts): void;

    tokenize(): TokenizeResult;
}

export declare function tokenize(input: string, opts?: LexerOpts): TokenizeResult;
