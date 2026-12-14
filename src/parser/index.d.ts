import type { DocumentNode } from "../ast/index.d.ts";
import type { Diagnostic } from "../diagnostics/index.d.ts";
import type { Token } from "../lexer/index.d.ts";

import type { ParserOpts } from "./types.d.ts";

export type { ParserOpts } from "./types.d.ts";

export declare class Parser {
    constructor(source: string, opts?: ParserOpts);

    /** Every token in the source, in order. Empty until `parseDocument` has been called. */
    readonly tokens: readonly Token[];
    /** Lexer diagnostics followed by parser diagnostics. */
    readonly diagnostics: Diagnostic[];

    parseDocument(): DocumentNode;
}
