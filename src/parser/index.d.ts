import type { ParseResult, ParserOpts } from "./types.d.ts";

export type * from "./types.d.ts";

/**
 * Parses source text. Never throws for bad source: the document keeps placeholder nodes for the bad
 * parts and the errors are returned as diagnostics.
 */
export declare function parse(input: string, opts?: ParserOpts): ParseResult;
