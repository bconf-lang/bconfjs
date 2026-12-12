type NoParams = Record<string, never>;

/** Structured data carried by each error code. This is the single list of codes. */
export type ErrorParams = {
    "syntax.unexpected-character": {
        character: string;
        context?: "string" | "comment" | undefined;
    };
    "syntax.missing-name": { sigil: string };
    "syntax.expected-statement": { found: string };
    "syntax.expected-statement-terminator": { found: string };
    "syntax.expected-key": { found: string };
    "syntax.expected-value": { found: string };
    "syntax.expected-token": { expected: string; found: string };
    "syntax.unexpected-whitespace": { position: string };
    "syntax.missing-whitespace": NoParams;
    "syntax.unclosed": { construct: string; expected: string };
    "syntax.invalid-escape": { sequence: string; detail: string };
    "syntax.number-out-of-range": { literal: string };
    "syntax.empty-key": NoParams;
    "syntax.invalid-embedded-value": NoParams;
    "syntax.invalid-resolver-condition": NoParams;
    "eval.invalid-syntax": NoParams;
    "eval.invalid-node": { detail: string };
    "eval.empty-key": NoParams;
    "eval.undefined-variable": { name: string };
    "eval.undefined-key": { path: string };
    "eval.index-out-of-bounds": { index: number; length: number };
    "eval.invalid-key-path": { path: string; detail?: string | undefined };
    "eval.type-mismatch": { subject: string; expected: string; actual: string };
    "eval.argument-count": { name: string; expected: string; actual: number };
    "eval.argument-type": { name: string; position: number; expected: string; actual: string };
    "eval.invalid-argument": { name: string; detail: string };
    "eval.invalid-conversion": { value: string; target: string };
    "eval.missing-env": { name: string };
    "eval.constant-assignment": { name: string };
    "eval.duplicate-export": { name: string };
    "eval.not-exported": { name: string; path: string };
    "eval.unknown-modifier": { name: string };
    "eval.unknown-directive": { name: string };
    "eval.invalid-result": {
        kind: "modifier" | "directive";
        name: string;
        expected: string;
        actual: string;
    };
    "eval.function-threw": { kind: "modifier" | "directive"; name: string; message: string };
    "eval.resolver-no-match": NoParams;
    "eval.circular-file": { chain: string[] };
    "eval.no-file-loader": { specifier: string };
    "eval.file-load-failed": {
        specifier: string;
        from?: string | undefined;
        message: string;
    };
    "eval.custom": { message: string };
    "eval.internal": { message: string };
};

export type ErrorCode = keyof ErrorParams;

export type SourceLocation = {
    /** 0-based UTF-16 code unit offset into the source. */
    offset: number;
    /** 1-based line number. */
    row: number;
    /** 1-based column number, counted in code points. */
    col: number;
    /**
     * 0-based UTF-16 code unit offset just past the last character of the node. Only set on nodes
     * parsed with the `endPositions` parser option.
     */
    end?: number;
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
    length?: number | undefined;
    cause?: unknown;
};

export type Diagnostic<C extends ErrorCode = ErrorCode> = {
    [K in C]: {
        severity: "error";
        code: K;
        params: ErrorParams[K];
        /** Location-free description of the problem. */
        reason: string;
        loc?: SourceLocation | undefined;
        filename?: string | undefined;
        /** Optional number of source characters to underline. */
        length?: number | undefined;
        related?: RelatedInformation[] | undefined;
    };
}[C];
