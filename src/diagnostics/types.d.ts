import type { DocumentNode } from "../ast/index.d.ts";
import type { ErrorCodeValue } from "./constants.js";
import type { Token } from "../lexer/index.d.ts";

export type ErrorParams = {
    found?: Token | undefined;
    expected?: string | undefined;
    expectedTypes?: string[] | undefined;
    literal?: string | undefined;
    immediate?: boolean | undefined;
    context?: string | undefined;
    detail?: string | undefined;
    hint?: string | undefined;
    message?: string | undefined;
    type?: string | undefined;
    actual?: string | number | undefined;
    index?: number | undefined;
    length?: number | undefined;
    name?: string | undefined;
    path?: string | undefined;
    fn?: string | undefined;
    position?: number | undefined;
    value?: string | undefined;
    target?: string | undefined;
    from?: string | undefined;
    specifier?: string | undefined;
    chain?: string | undefined;
};

export type SourceLocation = {
    /** 0-based UTF-16 code unit offset into the source. */
    offset: number;
    /** 1-based line number. */
    row: number;
    /** 1-based column number, counted in code points. */
    col: number;
};

export type RelatedInformation = {
    reason: string;
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
};

export type Diagnostic = {
    severity: "error" | "warning";
    code: ErrorCodeValue;
    /** Location-free description of the problem. */
    reason: string;
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
    /** Optional number of source characters to underline. */
    length?: number | undefined;
    hint?: string | undefined;
    related?: RelatedInformation[] | undefined;
};

export type ParseResult = {
    document: DocumentNode;
    diagnostics: Diagnostic[];
    diagsTruncated: boolean;
};
