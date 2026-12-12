import type { DocumentNode } from "../ast/index.d.ts";
import type { Diagnostic } from "../diagnostics/index.d.ts";

import type { ParserOpts } from "./types.d.ts";

export type * from "./types.d.ts";

export declare class Parser {
    constructor(source: string, opts?: ParserOpts);

    /** Lexer diagnostics followed by parser diagnostics. */
    readonly diagnostics: Diagnostic[];

    parseDocument(): DocumentNode;
}
