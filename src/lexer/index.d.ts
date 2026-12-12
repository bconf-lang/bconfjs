import type { TokenType, TokenizeOpts, TokenizeResult } from "./types.d.ts";

export type * from "./types.d.ts";

/** Token type names, keyed by themselves. */
export declare const TokenTypes: { readonly [K in TokenType]: K };

/** Tokenizes source text. Illegal characters become `Illegal` tokens and diagnostics. */
export declare function tokenize(input: string, opts?: TokenizeOpts): TokenizeResult;
