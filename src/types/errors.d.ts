import type { Diagnostic, ErrorParams, RelatedInformation, SourceLocation } from "./diagnostics.js";
import type { EvaluatedValue } from "./evaluation.js";
import type { Token } from "./tokens.js";

/**
 * Stable identifiers for every user-facing rejection. Codes are grouped by phase: `lex.*` for
 * tokenization, `parse.*` for syntax, and `eval.*` for evaluation.
 */
export declare const ErrorCode: {
    readonly LEX_UNEXPECTED_CHARACTER: "lex.unexpected-character";
    readonly LEX_UNEXPECTED_CHARACTER_IN_STRING: "lex.unexpected-character-in-string";
    readonly LEX_UNEXPECTED_CHARACTER_IN_COMMENT: "lex.unexpected-character-in-comment";
    readonly LEX_INVALID_VARIABLE_TOKEN: "lex.invalid-variable-token";
    readonly LEX_INVALID_DIRECTIVE_TOKEN: "lex.invalid-directive-token";
    readonly PARSE_EXPECTED_STATEMENT: "parse.expected-statement";
    readonly PARSE_EXPECTED_STATEMENT_TERMINATOR: "parse.expected-statement-terminator";
    readonly PARSE_EXPECTED_KEY_COMPONENT: "parse.expected-key-component";
    readonly PARSE_EXPECTED_KEY_AFTER_DOT: "parse.expected-key-after-dot";
    readonly PARSE_EXPECTED_DOT_AFTER_KEY: "parse.expected-dot-after-key";
    readonly PARSE_EXPECTED_BRACKET_AFTER_KEY: "parse.expected-bracket-after-key";
    readonly PARSE_EXPECTED_VALUE: "parse.expected-value";
    readonly PARSE_EXPECTED_NUMBER: "parse.expected-number";
    readonly PARSE_NUMBER_OUT_OF_RANGE: "parse.number-out-of-range";
    readonly PARSE_EXPECTED_STRING: "parse.expected-string";
    readonly PARSE_EXPECTED_VARIABLE: "parse.expected-variable";
    readonly PARSE_EXPECTED_MODIFIER_NAME: "parse.expected-modifier-name";
    readonly PARSE_EXPECTED_MODIFIER_OPEN_PAREN: "parse.expected-modifier-open-paren";
    readonly PARSE_EXPECTED_MODIFIER_CLOSE_PAREN: "parse.expected-modifier-close-paren";
    readonly PARSE_EXPECTED_MODIFIER_SEPARATOR: "parse.expected-modifier-separator";
    readonly PARSE_EXPECTED_RESOLVER_OPEN_PAREN: "parse.expected-resolver-open-paren";
    readonly PARSE_EXPECTED_RESOLVER_CLOSE_PAREN: "parse.expected-resolver-close-paren";
    readonly PARSE_EXPECTED_ARRAY_OPEN_BRACKET: "parse.expected-array-open-bracket";
    readonly PARSE_EXPECTED_ARRAY_CLOSE_BRACKET: "parse.expected-array-close-bracket";
    readonly PARSE_EXPECTED_ARRAY_SEPARATOR: "parse.expected-array-separator";
    readonly PARSE_EXPECTED_INDEX_OPEN_BRACKET: "parse.expected-index-open-bracket";
    readonly PARSE_EXPECTED_INDEX_CLOSE_BRACKET: "parse.expected-index-close-bracket";
    readonly PARSE_EXPECTED_INTEGER_INDEX: "parse.expected-integer-index";
    readonly PARSE_EXPECTED_BLOCK_OPEN_BRACE: "parse.expected-block-open-brace";
    readonly PARSE_EXPECTED_BLOCK_CLOSE_BRACE: "parse.expected-block-close-brace";
    readonly PARSE_EXPECTED_EMBEDDED_CLOSE_BRACE: "parse.expected-embedded-close-brace";
    readonly PARSE_EXPECTED_SPREAD: "parse.expected-spread";
    readonly PARSE_EXPECTED_SPREAD_SOURCE: "parse.expected-spread-source";
    readonly PARSE_EXPECTED_DIRECTIVE: "parse.expected-directive";
    readonly PARSE_EXPECTED_DIRECTIVE_ARG_WHITESPACE: "parse.expected-directive-arg-whitespace";
    readonly PARSE_EMPTY_QUOTED_KEY: "parse.empty-quoted-key";
    readonly PARSE_EMBEDDED_VALUE_INVALID: "parse.embedded-value-invalid";
    readonly PARSE_RESOLVER_CONDITION_TYPE: "parse.resolver-condition-type";
    readonly PARSE_UNTERMINATED_STRING: "parse.unterminated-string";
    readonly PARSE_UNTERMINATED_BLOCK: "parse.unterminated-block";
    readonly PARSE_UNTERMINATED_ARRAY: "parse.unterminated-array";
    readonly PARSE_UNTERMINATED_MODIFIER: "parse.unterminated-modifier";
    readonly PARSE_UNTERMINATED_RESOLVER: "parse.unterminated-resolver";
    readonly PARSE_UNTERMINATED_EMBEDDED_VALUE: "parse.unterminated-embedded-value";
    readonly PARSE_INVALID_ESCAPE_SEQUENCE: "parse.invalid-escape-sequence";
    readonly PARSE_UNEXPECTED_CHARACTER: "parse.unexpected-character";
    readonly PARSE_UNEXPECTED_TOKEN: "parse.unexpected-token";
    readonly PARSE_DIAGNOSTIC_LIMIT: "parse.diagnostic-limit";
    readonly PARSE_INTERNAL: "parse.internal";
    readonly EVAL_INVALID_SYNTAX: "eval.invalid-syntax";
    readonly EVAL_EMPTY_KEY_PATH: "eval.empty-key-path";
    readonly EVAL_INVALID_KEY_PATH: "eval.invalid-key-path";
    readonly EVAL_INVALID_VARIABLE_PATH: "eval.invalid-variable-path";
    readonly EVAL_INVALID_KEY_COMPONENT: "eval.invalid-key-component";
    readonly EVAL_VARIABLE_KEY_NOT_OUTPUT: "eval.variable-key-not-output";
    readonly EVAL_UNDEFINED_VARIABLE: "eval.undefined-variable";
    readonly EVAL_UNDEFINED_BLOCK_VARIABLE: "eval.undefined-block-variable";
    readonly EVAL_UNDEFINED_KEY: "eval.undefined-key";
    readonly EVAL_KEY_PATH_NOT_FOUND: "eval.key-path-not-found";
    readonly EVAL_KEY_PATH_SOURCE_INVALID: "eval.key-path-source-invalid";
    readonly EVAL_INDEX_NON_ARRAY: "eval.index-non-array";
    readonly EVAL_INDEX_OUT_OF_BOUNDS: "eval.index-out-of-bounds";
    readonly EVAL_PROPERTY_NON_BLOCK: "eval.property-non-block";
    readonly EVAL_EXPECTED_ARRAY: "eval.expected-array";
    readonly EVAL_EXPECTED_BLOCK: "eval.expected-block";
    readonly EVAL_EXPECTED_ARRAY_INDEX: "eval.expected-array-index";
    readonly EVAL_QUOTED_KEY_EMPTY: "eval.quoted-key-empty";
    readonly EVAL_EMBEDDED_VALUE_TYPE: "eval.embedded-value-type";
    readonly EVAL_SPREAD_SOURCE_TYPE: "eval.spread-source-type";
    readonly EVAL_UNEXPECTED_SPREAD: "eval.unexpected-spread";
    readonly EVAL_REASSIGN_CONSTANT: "eval.reassign-constant";
    readonly EVAL_MODIFY_CONSTANT: "eval.modify-constant";
    readonly EVAL_EXPORT_ALREADY_EXPORTED: "eval.export-already-exported";
    readonly EVAL_EXPORT_UNDEFINED_VARIABLE: "eval.export-undefined-variable";
    readonly EVAL_UNKNOWN_MODIFIER: "eval.unknown-modifier";
    readonly EVAL_UNKNOWN_DIRECTIVE: "eval.unknown-directive";
    readonly EVAL_MODIFIER_INVALID_RESULT: "eval.modifier-invalid-result";
    readonly EVAL_DIRECTIVE_INVALID_STATEMENT_RESULT: "eval.directive-invalid-statement-result";
    readonly EVAL_DIRECTIVE_INVALID_VALUE_RESULT: "eval.directive-invalid-value-result";
    readonly EVAL_RESOLVER_CONDITION_TYPE: "eval.resolver-condition-type";
    readonly EVAL_RESOLVER_NO_MATCH: "eval.resolver-no-match";
    readonly EVAL_MODIFIER_THREW: "eval.modifier-threw";
    readonly EVAL_DIRECTIVE_THREW: "eval.directive-threw";
    readonly EVAL_CIRCULAR_FILE: "eval.circular-file";
    readonly EVAL_NO_FILE_LOADER: "eval.no-file-loader";
    readonly EVAL_FILE_LOAD_FAILED: "eval.file-load-failed";
    readonly EVAL_ARG_COUNT: "eval.arg-count";
    readonly EVAL_ARG_MISSING: "eval.arg-missing";
    readonly EVAL_ARG_TYPE: "eval.arg-type";
    readonly EVAL_VALUE_CONVERSION: "eval.value-conversion";
    readonly EVAL_NUMBER_INVALID_STRING: "eval.number-invalid-string";
    readonly EVAL_ENV_MISSING: "eval.env-missing";
    readonly EVAL_COALESCE_NO_NON_NULL: "eval.coalesce-no-non-null";
    readonly EVAL_CONTAINS_SOURCE_TYPE: "eval.contains-source-type";
    readonly EVAL_CONTAINS_VALUE_TYPE: "eval.contains-value-type";
    readonly EVAL_LEN_SOURCE_TYPE: "eval.len-source-type";
    readonly EVAL_TRIM_SIDE: "eval.trim-side";
    readonly EVAL_CLAMP_RANGE: "eval.clamp-range";
    readonly EVAL_DIRECTIVE_PATH_ARGUMENT: "eval.directive-path-argument";
    readonly EVAL_IMPORT_ARG_COUNT: "eval.import-arg-count";
    readonly EVAL_IMPORT_SELECTION_TYPE: "eval.import-selection-type";
    readonly EVAL_IMPORT_SELECTION_INVALID: "eval.import-selection-invalid";
    readonly EVAL_IMPORT_NOT_EXPORTED: "eval.import-not-exported";
    readonly EVAL_EXPORT_ARGUMENT: "eval.export-argument";
    readonly EVAL_CUSTOM: "eval.custom";
    readonly EVAL_UNSUPPORTED_VALUE: "eval.unsupported-value";
    readonly EVAL_UNSUPPORTED_EXPRESSION: "eval.unsupported-expression";
    readonly EVAL_UNSUPPORTED_STRING_CHUNK: "eval.unsupported-string-chunk";
    readonly EVAL_INTERNAL: "eval.internal";
};

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Whether `value` is one of the known error code values. */
export declare function isErrorCode(value: unknown): value is ErrorCodeValue;

export declare const ErrorMessages: Readonly<
    Record<ErrorCodeValue, (params: ErrorParams) => string>
>;

export type ErrorOptions = {
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
    severity?: "error" | "warning" | undefined;
    hint?: string | undefined;
    related?: RelatedInformation[] | undefined;
    length?: number | undefined;
    cause?: unknown;
};

/**
 * Base class for every error produced by bconf. `message` includes the location, while `reason`
 * does not.
 */
export declare class BconfError extends Error {
    code: ErrorCodeValue;
    params: ErrorParams;
    reason: string;
    severity: "error" | "warning";
    loc: SourceLocation | undefined;
    filename: string | undefined;
    hint: string | undefined;
    related: RelatedInformation[] | undefined;
    length: number | undefined;

    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ErrorOptions);

    toDiagnostic(): Diagnostic;

    /** Attaches a filename to errors that were thrown without one. */
    withFilename(filename: string | undefined): this;
}

/** Raised while turning source text into tokens. */
export declare class LexError extends BconfError {
    literal: string | undefined;

    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ErrorOptions);
}

/** Raised while turning tokens into a document. */
export declare class ParseError extends BconfError {
    found: Token | undefined;
    expected: string[] | undefined;

    constructor(code: ErrorCodeValue, params?: ErrorParams, opts?: ErrorOptions);
}

/** Raised while evaluating a document. */
export declare class EvaluationError extends BconfError {}

/**
 * Renders a diagnostic as a multi-line string, optionally with a source frame when `source` is
 * provided.
 */
export declare function formatDiagnostic(diagnostic: Diagnostic, source?: string): string;

export declare function formatReason(
    reason: string,
    loc: SourceLocation | undefined,
    filename: string | undefined,
): string;

export declare function formatLocation(value: {
    filename?: string | undefined;
    loc?: SourceLocation | undefined;
}): string | undefined;

export declare function describeToken(token: Token | undefined | null): string;

export declare function describeValue(value: EvaluatedValue | undefined | null): string;

export declare function quoteLiteral(value: unknown): string;
