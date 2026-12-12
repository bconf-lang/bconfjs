import type { DocumentNode } from "../ast/index.d.ts";
import type { Diagnostic } from "../diagnostics/index.d.ts";
import type { Token } from "../lexer/index.d.ts";

import type { ParserOpts } from "./types.d.ts";

export type * from "./types.d.ts";

export declare class Parser {
    constructor(tokens: Token[], opts?: ParserOpts);

    /** Diagnostics collected so far, in source order. */
    readonly diagnostics: Diagnostic[];

    parseDocument(): DocumentNode;
}
