import type { DocumentNode } from "../ast/index.d.ts";
import type { Diagnostic, ParseResult } from "../diagnostics/index.d.ts";
import type { Token } from "../lexer/index.d.ts";

import type { ParserOpts } from "./types.d.ts";

export type * from "./types.d.ts";

export declare class Parser {
    constructor(tokens: Token[], opts?: ParserOpts);

    readonly diagnostics: Diagnostic[];

    readonly diagsTruncated: boolean;

    reset(tokens: Token[], opts?: ParserOpts): void;

    parseDocument(): DocumentNode;
}

export declare function parse(input: string, opts?: ParserOpts): ParseResult;
