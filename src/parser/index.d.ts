import type { ParseResult } from "../diagnostics/index.d.ts";

import type { ParserOpts } from "./types.d.ts";

export type * from "./types.d.ts";
export { Parser } from "./parser.js";
export declare function parse(input: string, opts?: ParserOpts): ParseResult;
