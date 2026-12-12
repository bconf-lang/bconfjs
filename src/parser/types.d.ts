import type { DocumentNode } from "../ast/index.d.ts";
import type { Diagnostic } from "../diagnostics/index.d.ts";

export type ParserOpts = {
    /** Optional filename attached to diagnostics produced by the parser. */
    filename?: string | undefined;
};

export type ParseResult = {
    document: DocumentNode;
    diagnostics: Diagnostic[];
};
