export type ErrorCode =
    | "syntax.unexpected-character"
    | "syntax.missing-name"
    | "syntax.expected-statement"
    | "syntax.expected-statement-terminator"
    | "syntax.expected-key"
    | "syntax.expected-value"
    | "syntax.expected-token"
    | "syntax.unexpected-whitespace"
    | "syntax.missing-whitespace"
    | "syntax.unclosed"
    | "syntax.invalid-escape"
    | "syntax.number-out-of-range"
    | "syntax.empty-key"
    | "syntax.invalid-embedded-value"
    | "syntax.invalid-resolver-condition"
    | "syntax.too-deep"
    | "eval.invalid-syntax"
    | "eval.invalid-node"
    | "eval.empty-key"
    | "eval.undefined-variable"
    | "eval.undefined-key"
    | "eval.index-out-of-bounds"
    | "eval.invalid-key-path"
    | "eval.type-mismatch"
    | "eval.argument-count"
    | "eval.argument-type"
    | "eval.invalid-argument"
    | "eval.invalid-conversion"
    | "eval.missing-env"
    | "eval.constant-assignment"
    | "eval.not-exported"
    | "eval.remote-import"
    | "eval.unknown-modifier"
    | "eval.unknown-directive"
    | "eval.invalid-result"
    | "eval.function-threw"
    | "eval.resolver-no-match"
    | "eval.circular-file"
    | "eval.no-file-loader"
    | "eval.file-load-failed"
    | "eval.custom"
    | "eval.too-deep"
    | "eval.internal";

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

export type BconfErrorOptions = {
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
    related?: RelatedInformation[] | undefined;
    cause?: unknown;
};

export type Diagnostic = {
    severity: "error";
    code: ErrorCode;
    /** Location-free description of the problem. */
    reason: string;
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
    related?: RelatedInformation[] | undefined;
};
