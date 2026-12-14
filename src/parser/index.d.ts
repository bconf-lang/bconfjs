import type { Token } from "../lexer/index.d.ts";
import type { ParseResult, ParserOpts } from "./types.d.ts";

export type * from "./ast.d.ts";
export type { ParseResult, ParserOpts } from "./types.d.ts";

export declare class Parser {
    constructor(source: string, opts?: ParserOpts);

    parse(): ParseResult;
}

/**
 * Parses the tokens of `source`, for tools that also need the tokens themselves. The diagnostics
 * are only the parser's, because the lexer already returned its own. Use the same `recover` for
 * both.
 */
export declare function parseTokens(
    tokens: readonly Token[],
    source: string,
    opts?: ParserOpts,
): ParseResult;
