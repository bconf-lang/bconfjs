import type { ParseResult, ParserOpts } from "./types.d.ts";

export type { ParseResult, ParserOpts } from "./types.d.ts";

export declare class Parser {
    constructor(source: string, opts?: ParserOpts);

    parse(): ParseResult;
}
