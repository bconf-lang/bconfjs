import type { LexerOpts, Token } from "./types.d.ts";

export type * from "./types.d.ts";
export { Lexer, TokenTypes, Char } from "./lexer.js";
export declare function tokenize(input: string, opts?: LexerOpts): Token[];
