export type ErrorCode =
    /** Something other than what can come here. */
    | "syntax.unexpected"
    /** A value of a kind that is not allowed here. */
    | "syntax.invalid-value"
    | "syntax.unclosed"
    | "syntax.invalid-escape"
    | "syntax.number-out-of-range"
    | "syntax.empty-key"
    | "syntax.too-deep"
    | "eval.invalid-syntax"
    | "eval.invalid-node"
    /**
     * A key path that is malformed, a quoted key that is empty once evaluated, or an index too far
     * outside its array.
     */
    | "eval.invalid-key"
    | "eval.undefined-variable"
    /** A key or array index that does not exist. */
    | "eval.undefined-key"
    /** A value or argument of the wrong type. */
    | "eval.type-mismatch"
    /** Wrong number of arguments, or one whose value is not accepted. */
    | "eval.invalid-argument"
    /** A `@bconf` version this implementation does not support. */
    | "eval.unsupported-version"
    /** A custom function threw, or returned something that is not allowed. */
    | "eval.function-failed"
    /** Type data or a layout that does not describe a valid type. */
    | "eval.invalid-type"
    /** A block that does not match its `@schema`. */
    | "eval.schema-mismatch"
    | "eval.missing-env"
    /** A URL that cannot be imported, or a local file that a remote one imports. */
    | "eval.invalid-import"
    | "eval.unknown-modifier"
    | "eval.unknown-directive"
    | "eval.resolver-no-match"
    | "eval.circular-file"
    | "eval.no-file-loader"
    | "eval.file-load-failed"
    /** A custom function called `fail`. */
    | "eval.custom"
    /** Imports that nest too deep. */
    | "eval.too-deep"
    /** The evaluator itself failed, for example because it ran out of stack. */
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

/** The same levels as in the Language Server Protocol. */
export type Severity = "error" | "warning" | "info" | "hint";

/**
 * A problem in a document. bconf only reports errors, with its own codes. Other tools can use the
 * type for their own problems, such as `Diagnostic<"lint.unused-variable">`.
 */
export type Diagnostic<Code extends string = ErrorCode> = {
    severity: Severity;
    code: Code;
    /** Location-free description of the problem. */
    reason: string;
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
    related?: RelatedInformation[] | undefined;
};
