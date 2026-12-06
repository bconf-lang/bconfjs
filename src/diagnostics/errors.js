/**
 * @import {
 *   Diagnostic,
 *   ErrorParams,
 *   RelatedInformation,
 *   SourceLocation
 * } from "../types/diagnostics.js"
 * @import {EvaluatedValue} from "../types/evaluation.js"
 * @import {Token} from "../types/tokens.js"
 */

/**
 * Stable identifiers for every user-facing rejection in the implementation.
 *
 * Codes are grouped by phase:
 *
 * - `lex.*` — rejected while turning source text into tokens
 * - `parse.*` — rejected while turning tokens into an AST
 * - `eval.*` — rejected while evaluating an AST
 *
 * @satisfies {Record<string, string>}
 */
export const ErrorCode = Object.freeze({
    // Lexer
    LEX_UNEXPECTED_CHARACTER: "lex.unexpected-character",
    LEX_UNEXPECTED_CHARACTER_IN_STRING: "lex.unexpected-character-in-string",
    LEX_UNEXPECTED_CHARACTER_IN_COMMENT: "lex.unexpected-character-in-comment",
    LEX_INVALID_VARIABLE_TOKEN: "lex.invalid-variable-token",
    LEX_INVALID_DIRECTIVE_TOKEN: "lex.invalid-directive-token",

    // Parser: expectations
    PARSE_EXPECTED_STATEMENT: "parse.expected-statement",
    PARSE_EXPECTED_STATEMENT_TERMINATOR: "parse.expected-statement-terminator",
    PARSE_EXPECTED_KEY_COMPONENT: "parse.expected-key-component",
    PARSE_EXPECTED_KEY_AFTER_DOT: "parse.expected-key-after-dot",
    PARSE_EXPECTED_DOT_AFTER_KEY: "parse.expected-dot-after-key",
    PARSE_EXPECTED_BRACKET_AFTER_KEY: "parse.expected-bracket-after-key",
    PARSE_EXPECTED_VALUE: "parse.expected-value",
    PARSE_EXPECTED_NUMBER: "parse.expected-number",
    PARSE_NUMBER_OUT_OF_RANGE: "parse.number-out-of-range",
    PARSE_EXPECTED_STRING: "parse.expected-string",
    PARSE_EXPECTED_VARIABLE: "parse.expected-variable",
    PARSE_EXPECTED_MODIFIER_NAME: "parse.expected-modifier-name",
    PARSE_EXPECTED_MODIFIER_OPEN_PAREN: "parse.expected-modifier-open-paren",
    PARSE_EXPECTED_MODIFIER_CLOSE_PAREN: "parse.expected-modifier-close-paren",
    PARSE_EXPECTED_MODIFIER_SEPARATOR: "parse.expected-modifier-separator",
    PARSE_EXPECTED_RESOLVER_OPEN_PAREN: "parse.expected-resolver-open-paren",
    PARSE_EXPECTED_RESOLVER_CLOSE_PAREN: "parse.expected-resolver-close-paren",
    PARSE_EXPECTED_ARRAY_OPEN_BRACKET: "parse.expected-array-open-bracket",
    PARSE_EXPECTED_ARRAY_CLOSE_BRACKET: "parse.expected-array-close-bracket",
    PARSE_EXPECTED_ARRAY_SEPARATOR: "parse.expected-array-separator",
    PARSE_EXPECTED_INDEX_OPEN_BRACKET: "parse.expected-index-open-bracket",
    PARSE_EXPECTED_INDEX_CLOSE_BRACKET: "parse.expected-index-close-bracket",
    PARSE_EXPECTED_INTEGER_INDEX: "parse.expected-integer-index",
    PARSE_EXPECTED_BLOCK_OPEN_BRACE: "parse.expected-block-open-brace",
    PARSE_EXPECTED_BLOCK_CLOSE_BRACE: "parse.expected-block-close-brace",
    PARSE_EXPECTED_EMBEDDED_CLOSE_BRACE: "parse.expected-embedded-close-brace",
    PARSE_EXPECTED_SPREAD: "parse.expected-spread",
    PARSE_EXPECTED_SPREAD_SOURCE: "parse.expected-spread-source",
    PARSE_EXPECTED_DIRECTIVE: "parse.expected-directive",
    PARSE_EXPECTED_DIRECTIVE_ARG_WHITESPACE: "parse.expected-directive-arg-whitespace",

    // Parser: structure
    PARSE_EMPTY_QUOTED_KEY: "parse.empty-quoted-key",
    PARSE_EMBEDDED_VALUE_INVALID: "parse.embedded-value-invalid",
    PARSE_RESOLVER_CONDITION_TYPE: "parse.resolver-condition-type",
    PARSE_UNTERMINATED_STRING: "parse.unterminated-string",
    PARSE_UNTERMINATED_BLOCK: "parse.unterminated-block",
    PARSE_UNTERMINATED_ARRAY: "parse.unterminated-array",
    PARSE_UNTERMINATED_MODIFIER: "parse.unterminated-modifier",
    PARSE_UNTERMINATED_RESOLVER: "parse.unterminated-resolver",
    PARSE_UNTERMINATED_EMBEDDED_VALUE: "parse.unterminated-embedded-value",
    PARSE_INVALID_ESCAPE_SEQUENCE: "parse.invalid-escape-sequence",
    PARSE_UNEXPECTED_CHARACTER: "parse.unexpected-character",
    PARSE_UNEXPECTED_TOKEN: "parse.unexpected-token",
    PARSE_DIAGNOSTIC_LIMIT: "parse.diagnostic-limit",
    PARSE_INTERNAL: "parse.internal",

    // Evaluator: values and paths
    EVAL_INVALID_SYNTAX: "eval.invalid-syntax",
    EVAL_EMPTY_KEY_PATH: "eval.empty-key-path",
    EVAL_INVALID_KEY_PATH: "eval.invalid-key-path",
    EVAL_INVALID_VARIABLE_PATH: "eval.invalid-variable-path",
    EVAL_INVALID_KEY_COMPONENT: "eval.invalid-key-component",
    EVAL_VARIABLE_KEY_NOT_OUTPUT: "eval.variable-key-not-output",
    EVAL_UNDEFINED_VARIABLE: "eval.undefined-variable",
    EVAL_UNDEFINED_BLOCK_VARIABLE: "eval.undefined-block-variable",
    EVAL_UNDEFINED_KEY: "eval.undefined-key",
    EVAL_KEY_PATH_NOT_FOUND: "eval.key-path-not-found",
    EVAL_KEY_PATH_SOURCE_INVALID: "eval.key-path-source-invalid",
    EVAL_INDEX_NON_ARRAY: "eval.index-non-array",
    EVAL_INDEX_OUT_OF_BOUNDS: "eval.index-out-of-bounds",
    EVAL_PROPERTY_NON_BLOCK: "eval.property-non-block",
    EVAL_EXPECTED_ARRAY: "eval.expected-array",
    EVAL_EXPECTED_BLOCK: "eval.expected-block",
    EVAL_EXPECTED_ARRAY_INDEX: "eval.expected-array-index",
    EVAL_QUOTED_KEY_EMPTY: "eval.quoted-key-empty",
    EVAL_EMBEDDED_VALUE_TYPE: "eval.embedded-value-type",
    EVAL_SPREAD_SOURCE_TYPE: "eval.spread-source-type",
    EVAL_UNEXPECTED_SPREAD: "eval.unexpected-spread",

    // Evaluator: declarations and directives
    EVAL_REASSIGN_CONSTANT: "eval.reassign-constant",
    EVAL_MODIFY_CONSTANT: "eval.modify-constant",
    EVAL_EXPORT_ALREADY_EXPORTED: "eval.export-already-exported",
    EVAL_EXPORT_UNDEFINED_VARIABLE: "eval.export-undefined-variable",
    EVAL_UNKNOWN_MODIFIER: "eval.unknown-modifier",
    EVAL_UNKNOWN_DIRECTIVE: "eval.unknown-directive",
    EVAL_MODIFIER_INVALID_RESULT: "eval.modifier-invalid-result",
    EVAL_DIRECTIVE_INVALID_STATEMENT_RESULT: "eval.directive-invalid-statement-result",
    EVAL_DIRECTIVE_INVALID_VALUE_RESULT: "eval.directive-invalid-value-result",
    EVAL_RESOLVER_CONDITION_TYPE: "eval.resolver-condition-type",
    EVAL_RESOLVER_NO_MATCH: "eval.resolver-no-match",
    EVAL_MODIFIER_THREW: "eval.modifier-threw",
    EVAL_DIRECTIVE_THREW: "eval.directive-threw",
    EVAL_CIRCULAR_FILE: "eval.circular-file",
    EVAL_NO_FILE_LOADER: "eval.no-file-loader",
    EVAL_FILE_LOAD_FAILED: "eval.file-load-failed",

    // Builtins: arguments and conversions
    EVAL_ARG_COUNT: "eval.arg-count",
    EVAL_ARG_MISSING: "eval.arg-missing",
    EVAL_ARG_TYPE: "eval.arg-type",
    EVAL_VALUE_CONVERSION: "eval.value-conversion",
    EVAL_NUMBER_INVALID_STRING: "eval.number-invalid-string",
    EVAL_ENV_MISSING: "eval.env-missing",
    EVAL_COALESCE_NO_NON_NULL: "eval.coalesce-no-non-null",
    EVAL_CONTAINS_SOURCE_TYPE: "eval.contains-source-type",
    EVAL_CONTAINS_VALUE_TYPE: "eval.contains-value-type",
    EVAL_LEN_SOURCE_TYPE: "eval.len-source-type",
    EVAL_TRIM_SIDE: "eval.trim-side",
    EVAL_CLAMP_RANGE: "eval.clamp-range",
    EVAL_DIRECTIVE_PATH_ARGUMENT: "eval.directive-path-argument",
    EVAL_IMPORT_ARG_COUNT: "eval.import-arg-count",
    EVAL_IMPORT_SELECTION_TYPE: "eval.import-selection-type",
    EVAL_IMPORT_SELECTION_INVALID: "eval.import-selection-invalid",
    EVAL_IMPORT_NOT_EXPORTED: "eval.import-not-exported",
    EVAL_EXPORT_ARGUMENT: "eval.export-argument",
    EVAL_CUSTOM: "eval.custom",

    // Evaluator: internal invariants
    EVAL_UNSUPPORTED_VALUE: "eval.unsupported-value",
    EVAL_UNSUPPORTED_EXPRESSION: "eval.unsupported-expression",
    EVAL_UNSUPPORTED_STRING_CHUNK: "eval.unsupported-string-chunk",
    EVAL_INTERNAL: "eval.internal",
});

/** @typedef {(typeof ErrorCode)[keyof typeof ErrorCode]} ErrorCodeValue */

/** @type {Set<string>} */
const ERROR_CODE_VALUES = new Set(Object.values(ErrorCode));

/**
 * @param {unknown} value
 * @returns {value is ErrorCodeValue}
 */
export function isErrorCode(value) {
    return typeof value === "string" && ERROR_CODE_VALUES.has(value);
}

/**
 * Single source of truth for every user-facing error message.
 *
 * Templates receive the structured `params` passed to the error constructor. `reason` values never
 * contain a location; location text is appended by `BconfError`, and code frames are rendered
 * separately by `formatDiagnostic`.
 *
 * @type {Readonly<Record<ErrorCodeValue, (params: ErrorParams) => string>>}
 */
export const ErrorMessages = Object.freeze({
    // Lexer
    [ErrorCode.LEX_UNEXPECTED_CHARACTER]: ({ literal }) =>
        `Unexpected character ${quoteLiteral(literal)}`,
    [ErrorCode.LEX_UNEXPECTED_CHARACTER_IN_STRING]: ({ literal }) =>
        `Unexpected character ${quoteLiteral(literal)} in a string`,
    [ErrorCode.LEX_UNEXPECTED_CHARACTER_IN_COMMENT]: ({ literal }) =>
        `Unexpected character ${quoteLiteral(literal)} in a comment`,
    [ErrorCode.LEX_INVALID_VARIABLE_TOKEN]: ({ literal }) =>
        `Invalid variable token ${quoteLiteral(literal)}`,
    [ErrorCode.LEX_INVALID_DIRECTIVE_TOKEN]: ({ literal }) =>
        `Invalid directive token ${quoteLiteral(literal)}`,

    // Parser: expectations
    [ErrorCode.PARSE_EXPECTED_STATEMENT]: ({ found }) =>
        `Expected a statement but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_STATEMENT_TERMINATOR]: ({ found }) =>
        `Expected a newline or semicolon after the statement but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_KEY_COMPONENT]: ({ found }) =>
        `Expected a key component but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_KEY_AFTER_DOT]: ({ found, immediate }) =>
        immediate
            ? `Expected a key immediately after \`.\` but found ${describeToken(found)}`
            : `Expected a key after \`.\` but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_DOT_AFTER_KEY]: () => "Expected `.` immediately after the key",
    [ErrorCode.PARSE_EXPECTED_BRACKET_AFTER_KEY]: () => "Expected `[` immediately after the key",
    [ErrorCode.PARSE_EXPECTED_VALUE]: ({ found }) =>
        `Expected a value but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_NUMBER]: ({ found }) =>
        `Expected a number but found ${describeToken(found)}`,
    [ErrorCode.PARSE_NUMBER_OUT_OF_RANGE]: ({ literal }) =>
        `Numeric literal ${quoteLiteral(literal)} is out of range`,
    [ErrorCode.PARSE_EXPECTED_STRING]: ({ found }) =>
        `Expected a string but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_VARIABLE]: ({ found }) =>
        `Expected a variable but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_MODIFIER_NAME]: ({ found }) =>
        `Expected a modifier name but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_MODIFIER_OPEN_PAREN]: ({ found }) =>
        `Expected \`(\` immediately after the modifier name but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_MODIFIER_CLOSE_PAREN]: () =>
        "Expected `)` to close the modifier arguments",
    [ErrorCode.PARSE_EXPECTED_MODIFIER_SEPARATOR]: ({ found }) =>
        `Expected \`,\` or \`)\` but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_RESOLVER_OPEN_PAREN]: ({ found }) =>
        `Expected \`(\` to start a resolver but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_RESOLVER_CLOSE_PAREN]: () => "Expected `)` to close the resolver",
    [ErrorCode.PARSE_EXPECTED_ARRAY_OPEN_BRACKET]: ({ found }) =>
        `Expected \`[\` to start an array but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_ARRAY_CLOSE_BRACKET]: () => "Expected `]` to close the array",
    [ErrorCode.PARSE_EXPECTED_ARRAY_SEPARATOR]: ({ found }) =>
        `Expected \`,\` or \`]\` but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_INDEX_OPEN_BRACKET]: ({ found }) =>
        `Expected \`[\` to start an index but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_INDEX_CLOSE_BRACKET]: () => "Expected `]` to close the array index",
    [ErrorCode.PARSE_EXPECTED_INTEGER_INDEX]: ({ found }) =>
        `Expected an integer array index but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_BLOCK_OPEN_BRACE]: ({ found }) =>
        `Expected \`{\` to start a block but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_BLOCK_CLOSE_BRACE]: () => "Expected `}` to close the block",
    [ErrorCode.PARSE_EXPECTED_EMBEDDED_CLOSE_BRACE]: () =>
        "Expected `}` to close the embedded value",
    [ErrorCode.PARSE_EXPECTED_SPREAD]: ({ found }) =>
        `Expected \`...\` but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_SPREAD_SOURCE]: ({ found, immediate }) =>
        immediate
            ? `Expected a spread source immediately after \`...\` but found ${describeToken(found)}`
            : `Expected a spread source but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_DIRECTIVE]: ({ found }) =>
        `Expected a directive but found ${describeToken(found)}`,
    [ErrorCode.PARSE_EXPECTED_DIRECTIVE_ARG_WHITESPACE]: () =>
        "Expected whitespace before the directive argument",

    // Parser: structure
    [ErrorCode.PARSE_EMPTY_QUOTED_KEY]: () => "Quoted keys cannot be empty",
    [ErrorCode.PARSE_EMBEDDED_VALUE_INVALID]: () =>
        "Embedded values cannot contain block or array literals",
    [ErrorCode.PARSE_RESOLVER_CONDITION_TYPE]: () =>
        "Resolver conditions must be a boolean or dynamic value",
    [ErrorCode.PARSE_UNTERMINATED_STRING]: () =>
        "Unclosed string: expected a closing quote before end of input",
    [ErrorCode.PARSE_UNTERMINATED_BLOCK]: () => "Unclosed block: expected `}` before end of input",
    [ErrorCode.PARSE_UNTERMINATED_ARRAY]: () => "Unclosed array: expected `]` before end of input",
    [ErrorCode.PARSE_UNTERMINATED_MODIFIER]: () =>
        "Unclosed modifier arguments: expected `)` before end of input",
    [ErrorCode.PARSE_UNTERMINATED_RESOLVER]: () =>
        "Unclosed resolver: expected `)` before end of input",
    [ErrorCode.PARSE_UNTERMINATED_EMBEDDED_VALUE]: () =>
        "Unclosed embedded value: expected `}` before end of input",
    [ErrorCode.PARSE_INVALID_ESCAPE_SEQUENCE]: ({ literal, detail }) =>
        `Invalid escape sequence ${quoteLiteral(literal)}${detail ? `: ${detail}` : ""}`,
    [ErrorCode.PARSE_UNEXPECTED_CHARACTER]: ({ literal, context }) =>
        `Unexpected character ${quoteLiteral(literal)}${context ? ` ${context}` : ""}`,
    [ErrorCode.PARSE_UNEXPECTED_TOKEN]: ({ found, context }) =>
        `Unexpected ${describeToken(found)}${context ? ` ${context}` : ""}`,
    [ErrorCode.PARSE_DIAGNOSTIC_LIMIT]: () =>
        "Too many errors; further diagnostics were suppressed",
    [ErrorCode.PARSE_INTERNAL]: ({ message }) =>
        `Internal parser error${message ? `: ${message}` : ""}`,

    // Evaluator: values and paths
    [ErrorCode.EVAL_INVALID_SYNTAX]: () => "Cannot evaluate a document containing invalid syntax",
    [ErrorCode.EVAL_EMPTY_KEY_PATH]: () => "Cannot assign to an empty key path",
    [ErrorCode.EVAL_INVALID_KEY_PATH]: ({ detail }) =>
        `Invalid key path${detail ? `: ${detail}` : ""}`,
    [ErrorCode.EVAL_INVALID_VARIABLE_PATH]: () => "Invalid variable path",
    [ErrorCode.EVAL_INVALID_KEY_COMPONENT]: ({ type }) =>
        `Invalid key component${type ? ` of type ${type}` : ""}`,
    [ErrorCode.EVAL_VARIABLE_KEY_NOT_OUTPUT]: () => "Variable keys cannot be used as output keys",
    [ErrorCode.EVAL_UNDEFINED_VARIABLE]: ({ name }) => `Undefined variable ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_UNDEFINED_BLOCK_VARIABLE]: ({ name }) =>
        `Undefined block variable ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_UNDEFINED_KEY]: ({ name }) => `Undefined key ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_KEY_PATH_NOT_FOUND]: ({ path }) =>
        `Key path ${quoteLiteral(path)} does not exist`,
    [ErrorCode.EVAL_KEY_PATH_SOURCE_INVALID]: ({ path, detail }) =>
        `Invalid key path ${quoteLiteral(path)}${detail ? `: ${detail}` : ""}`,
    [ErrorCode.EVAL_INDEX_NON_ARRAY]: ({ actual, index }) =>
        `Cannot index ${actual} with ${quoteLiteral(index)}; expected an array`,
    [ErrorCode.EVAL_INDEX_OUT_OF_BOUNDS]: ({ index, length }) =>
        `Array index ${index} is out of bounds for an array of length ${length}`,
    [ErrorCode.EVAL_PROPERTY_NON_BLOCK]: ({ actual, name }) =>
        `Cannot access property ${quoteLiteral(name)} on ${actual}; expected a block`,
    [ErrorCode.EVAL_EXPECTED_ARRAY]: ({ actual }) =>
        `Expected an array while assigning but found ${actual}`,
    [ErrorCode.EVAL_EXPECTED_BLOCK]: ({ actual }) =>
        `Expected a block while assigning but found ${actual}`,
    [ErrorCode.EVAL_EXPECTED_ARRAY_INDEX]: () => "Expected an array index in the assignment path",
    [ErrorCode.EVAL_QUOTED_KEY_EMPTY]: () => "Quoted key cannot resolve to an empty string",
    [ErrorCode.EVAL_EMBEDDED_VALUE_TYPE]: ({ actual }) =>
        `Embedded values must resolve to a primitive value but found ${actual}`,
    [ErrorCode.EVAL_SPREAD_SOURCE_TYPE]: ({ expected, actual }) =>
        `Spread source must be ${expected} but found ${actual}`,
    [ErrorCode.EVAL_UNEXPECTED_SPREAD]: () => "Unexpected spread in value position",

    // Evaluator: declarations and directives
    [ErrorCode.EVAL_REASSIGN_CONSTANT]: ({ name }) =>
        `Cannot reassign constant ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_MODIFY_CONSTANT]: ({ name }) => `Cannot modify constant ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_EXPORT_ALREADY_EXPORTED]: ({ name }) =>
        `Variable ${quoteLiteral(name)} is already exported`,
    [ErrorCode.EVAL_EXPORT_UNDEFINED_VARIABLE]: ({ name }) =>
        `Cannot export undefined variable ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_UNKNOWN_MODIFIER]: ({ name }) => `Unknown modifier ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_UNKNOWN_DIRECTIVE]: ({ name }) => `Unknown directive ${quoteLiteral(name)}`,
    [ErrorCode.EVAL_MODIFIER_INVALID_RESULT]: ({ name, actual }) =>
        `Modifier ${quoteLiteral(name)} returned an invalid value${actual ? ` (${actual})` : ""}`,
    [ErrorCode.EVAL_DIRECTIVE_INVALID_STATEMENT_RESULT]: ({ name }) =>
        `Directive ${quoteLiteral(name)} must return a statement, block, document, or no node`,
    [ErrorCode.EVAL_DIRECTIVE_INVALID_VALUE_RESULT]: ({ name }) =>
        `Directive ${quoteLiteral(name)} returned an invalid value node`,
    [ErrorCode.EVAL_RESOLVER_CONDITION_TYPE]: ({ actual }) =>
        `Resolver condition must be a boolean but found ${actual}`,
    [ErrorCode.EVAL_RESOLVER_NO_MATCH]: () => "Resolver did not match any branch",
    [ErrorCode.EVAL_MODIFIER_THREW]: ({ name, message }) =>
        `Modifier ${quoteLiteral(name)} threw during evaluation: ${message}`,
    [ErrorCode.EVAL_DIRECTIVE_THREW]: ({ name, message }) =>
        `Directive ${quoteLiteral(name)} threw during evaluation: ${message}`,
    [ErrorCode.EVAL_CIRCULAR_FILE]: ({ chain }) =>
        `Circular file evaluation${chain ? `: ${chain}` : ""}`,
    [ErrorCode.EVAL_NO_FILE_LOADER]: ({ specifier }) =>
        `No file loader is configured${specifier ? ` for ${quoteLiteral(specifier)}` : ""}`,
    [ErrorCode.EVAL_FILE_LOAD_FAILED]: ({ specifier, from, message }) =>
        `Failed to load ${quoteLiteral(specifier)}${from ? ` from ${quoteLiteral(from)}` : ""}: ${message}`,

    // Builtins: arguments and conversions
    [ErrorCode.EVAL_ARG_COUNT]: ({ fn, expected, actual }) =>
        `${fn}() expects ${expected} argument(s) but received ${actual}`,
    [ErrorCode.EVAL_ARG_MISSING]: ({ fn, position }) => `${fn}() is missing argument ${position}`,
    [ErrorCode.EVAL_ARG_TYPE]: ({ fn, position, expected, actual }) =>
        `${fn}() argument ${position} must be ${expected} but found ${actual}`,
    [ErrorCode.EVAL_VALUE_CONVERSION]: ({ actual, target }) =>
        `Cannot convert ${actual} to ${target}`,
    [ErrorCode.EVAL_NUMBER_INVALID_STRING]: ({ value }) =>
        `String ${quoteLiteral(value)} is not a valid number`,
    [ErrorCode.EVAL_ENV_MISSING]: ({ name }) =>
        `Environment variable ${quoteLiteral(name)} is not set`,
    [ErrorCode.EVAL_COALESCE_NO_NON_NULL]: () =>
        "coalesce() requires at least one non-null argument",
    [ErrorCode.EVAL_CONTAINS_SOURCE_TYPE]: ({ actual }) =>
        `contains() expects a string or array source but found ${actual}`,
    [ErrorCode.EVAL_CONTAINS_VALUE_TYPE]: ({ actual }) =>
        `contains() requires a string value for string sources but found ${actual}`,
    [ErrorCode.EVAL_LEN_SOURCE_TYPE]: ({ actual }) =>
        `len() expects a string or array but found ${actual}`,
    [ErrorCode.EVAL_TRIM_SIDE]: ({ value }) =>
        `trim() side must be "start", "end", or "both" but found ${quoteLiteral(value)}`,
    [ErrorCode.EVAL_CLAMP_RANGE]: () => "clamp() requires min to be less than or equal to max",
    [ErrorCode.EVAL_DIRECTIVE_PATH_ARGUMENT]: ({ name }) =>
        `${name} expects a string path argument`,
    [ErrorCode.EVAL_IMPORT_ARG_COUNT]: () => "@import expects a path and optional selection block",
    [ErrorCode.EVAL_IMPORT_SELECTION_TYPE]: ({ actual }) =>
        `@import selection must be a block but found ${actual}`,
    [ErrorCode.EVAL_IMPORT_SELECTION_INVALID]: ({ detail }) =>
        `Invalid @import selection${detail ? `: ${detail}` : ""}`,
    [ErrorCode.EVAL_IMPORT_NOT_EXPORTED]: ({ name, path }) =>
        `Variable ${quoteLiteral(name)} is not exported by ${quoteLiteral(path)}`,
    [ErrorCode.EVAL_EXPORT_ARGUMENT]: () => "@export expects one variable block",
    [ErrorCode.EVAL_CUSTOM]: ({ message }) => message ?? "Evaluation failed",

    // Evaluator: internal invariants
    [ErrorCode.EVAL_UNSUPPORTED_VALUE]: ({ type }) =>
        `Unsupported value${type ? ` of type ${type}` : ""}`,
    [ErrorCode.EVAL_UNSUPPORTED_EXPRESSION]: ({ type }) =>
        `Unsupported expression${type ? ` of type ${type}` : ""}`,
    [ErrorCode.EVAL_UNSUPPORTED_STRING_CHUNK]: ({ type }) =>
        `Unresolved string chunk${type ? ` of type ${type}` : ""}`,
    [ErrorCode.EVAL_INTERNAL]: ({ message }) =>
        `Internal evaluation error${message ? `: ${message}` : ""}`,
});

/**
 * Base class for every error produced by bconf.
 *
 * `message` is the full one-line representation (reason + location) so stack traces and plain
 * logging stay useful. `reason` excludes the location, which is what `toDiagnostic()` exposes to
 * tooling.
 */
export class BconfError extends Error {
    /** @type {ErrorCodeValue} */ code;
    /** @type {ErrorParams} */ params;
    /** @type {string} */ reason;
    /** @type {"error" | "warning"} */ severity;
    /** @type {SourceLocation | undefined} */ loc;
    /** @type {string | undefined} */ filename;
    /** @type {string | undefined} */ hint;
    /** @type {RelatedInformation[] | undefined} */ related;
    /** @type {number | undefined} */ length;

    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {{
     *     loc?: SourceLocation | undefined;
     *     filename?: string | undefined;
     *     severity?: "error" | "warning" | undefined;
     *     hint?: string | undefined;
     *     related?: RelatedInformation[] | undefined;
     *     length?: number | undefined;
     *     cause?: unknown;
     * }} [opts]
     */
    constructor(code, params = {}, opts = {}) {
        const reason = getErrorMessage(code, params);
        super(formatReason(reason, opts.loc, opts.filename), { cause: opts.cause });

        this.name = new.target.name;
        this.code = code;
        this.params = params;
        this.reason = reason;
        this.severity = opts.severity ?? "error";
        this.loc = opts.loc;
        this.filename = opts.filename;
        this.hint = opts.hint;
        this.related = opts.related;
        this.length = opts.length;
    }

    /** @returns {Diagnostic} */
    toDiagnostic() {
        return {
            severity: this.severity,
            code: this.code,
            reason: this.reason,
            loc: this.loc,
            filename: this.filename,
            hint: this.hint,
            related: this.related,
            length: this.length,
        };
    }

    /**
     * Boundary helper for errors created by free functions that only know a location. The
     * constructed message is recomputed once; callers should still prefer passing `filename` at the
     * throw site.
     *
     * @param {string | undefined} filename
     * @returns {this}
     */
    withFilename(filename) {
        if (this.filename !== undefined || filename === undefined) {
            return this;
        }

        this.filename = filename;
        this.message = formatReason(this.reason, this.loc, filename);
        return this;
    }
}

export class LexError extends BconfError {
    /** @type {string | undefined} */ literal;

    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {ConstructorParameters<typeof BconfError>[2]} [opts]
     */
    constructor(code, params = {}, opts = {}) {
        super(code, params, opts);
        this.literal = params.literal;
    }
}

export class ParseError extends BconfError {
    /** @type {Token | undefined} */ found;
    /** @type {ErrorParams["expectedTypes"]} */ expected;

    /**
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {ConstructorParameters<typeof BconfError>[2]} [opts]
     */
    constructor(code, params = {}, opts = {}) {
        super(code, params, opts);
        this.found = params.found;
        this.expected = params.expectedTypes;
    }
}

export class EvaluationError extends BconfError {}

/**
 * @param {ErrorCodeValue} code
 * @param {ErrorParams} params
 * @returns {string}
 */
function getErrorMessage(code, params) {
    const template = ErrorMessages[code];
    if (template === undefined) {
        throw new Error(`Missing error message template for ${code}`);
    }

    return template(params);
}

/**
 * @param {string} reason
 * @param {SourceLocation | undefined} loc
 * @param {string | undefined} filename
 * @returns {string}
 */
export function formatReason(reason, loc, filename) {
    if (loc === undefined) {
        return reason;
    }

    const location = `${loc.row}:${loc.col}`;
    return `${reason} at ${filename === undefined ? location : `${filename}:${location}`}`;
}

/**
 * @param {{ filename?: string | undefined; loc?: SourceLocation | undefined }} value
 * @returns {string | undefined}
 */
export function formatLocation(value) {
    if (value.loc === undefined) {
        return value.filename;
    }

    const location = `${value.loc.row}:${value.loc.col}`;
    return value.filename === undefined ? location : `${value.filename}:${location}`;
}

/**
 * Renders a single diagnostic, optionally with a source frame.
 *
 * Source text is intentionally not stored on diagnostics: callers already have it, and keeping it
 * out of the error makes diagnostics cheap to serialize.
 *
 * @param {Diagnostic} diagnostic
 * @param {string} [source]
 * @returns {string}
 */
export function formatDiagnostic(diagnostic, source) {
    const location = formatLocation(diagnostic);
    const header = `${location === undefined ? "" : `${location}: `}${diagnostic.severity}[${diagnostic.code}]: ${diagnostic.reason}`;
    const lines = [header];

    if (source !== undefined && diagnostic.loc !== undefined && source.length > 0) {
        lines.push(renderSourceFrame(diagnostic, source));
    }

    if (diagnostic.hint !== undefined) {
        lines.push(`  = help: ${diagnostic.hint}`);
    }

    for (const related of diagnostic.related ?? []) {
        const relatedLocation = formatLocation(related);
        lines.push(
            `  = note: ${related.reason}${relatedLocation === undefined ? "" : ` (${relatedLocation})`}`,
        );
    }

    return lines.join("\n");
}

/**
 * @param {Diagnostic} diagnostic
 * @param {string} source
 * @returns {string}
 */
function renderSourceFrame(diagnostic, source) {
    const loc = /** @type {SourceLocation} */ (diagnostic.loc);
    const offset = Math.min(Math.max(loc.offset, 0), source.length);
    const lineStart = offset === 0 ? 0 : source.lastIndexOf("\n", offset - 1) + 1;
    const lineEnd = source.indexOf("\n", offset);
    const rawLine = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const column = Math.min(Math.max(offset - lineStart, 0), line.length);
    const displayLine = expandTabs(line);
    const caretIndent = expandTabs(line.slice(0, column)).length;
    const available = Math.max(line.length - column, 0);
    const width = Math.max(1, Math.min(diagnostic.length ?? 1, available));
    const rowLabel = String(loc.row);
    const gutter = " ".repeat(rowLabel.length);

    return [
        `  ${rowLabel} | ${displayLine}`,
        `  ${gutter} | ${" ".repeat(caretIndent)}${"^".repeat(width)}`,
    ].join("\n");
}

/**
 * @param {string} text
 * @returns {string}
 */
function expandTabs(text) {
    return text.replaceAll("\t", "    ");
}

/**
 * Turns a token into a human-readable fragment for error messages.
 *
 * @param {Token | undefined | null} token
 * @returns {string}
 */
export function describeToken(token) {
    if (token === undefined || token === null) {
        return "end of input";
    }

    switch (token.type) {
        case "EOF":
            return "end of input";
        case "Illegal":
            return `illegal character ${quoteLiteral(token.literal)}`;
        case "Newline":
            return "a newline";
        case "Text":
            return `text ${quoteLiteral(token.literal)}`;
        case "Comment":
            return "a comment";
        case "DoubleQuote":
        case "TripleQuote":
            return "a string";
        case "EscapeSequence":
            return `escape sequence ${quoteLiteral(token.literal)}`;
        case "Identifier":
            return `identifier ${quoteLiteral(token.literal)}`;
        case "MutableVar":
        case "ConstantVar":
            return `variable ${quoteLiteral(token.literal)}`;
        case "Directive":
            return `directive ${quoteLiteral(token.literal)}`;
        case "Boolean":
            return `boolean ${quoteLiteral(token.literal)}`;
        case "Null":
            return "null";
        case "Integer":
        case "Float":
            return `number ${quoteLiteral(token.literal)}`;
        default:
            return quoteLiteral(token.literal);
    }
}

/**
 * Turns an evaluated value into a human-readable fragment.
 *
 * @param {EvaluatedValue | undefined | null} value
 * @returns {string}
 */
export function describeValue(value) {
    if (value === undefined) {
        return "no value";
    }

    if (value === null) {
        return "null";
    }

    switch (value.type) {
        case "string":
            return "a string";
        case "int":
            return `int (${value.value})`;
        case "float":
            return `float (${value.value})`;
        case "boolean":
            return `boolean (${value.value})`;
        case "null":
            return "null";
        case "array":
            return "an array";
        case "block":
            return "a block";
        default: {
            const unknownValue = /** @type {{ type?: string }} */ (value);
            return `a value of type ${quoteLiteral(unknownValue.type ?? typeof unknownValue)}`;
        }
    }
}

/**
 * Escapes a literal so it can be embedded in a single-line error message without introducing
 * newlines, control characters, or backticks.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function quoteLiteral(value) {
    let escaped = "";

    for (const char of String(value)) {
        switch (char) {
            case "\\":
                escaped += "\\\\";
                break;
            case "`":
                escaped += "\\`";
                break;
            case "\n":
                escaped += "\\n";
                break;
            case "\r":
                escaped += "\\r";
                break;
            case "\t":
                escaped += "\\t";
                break;
            default: {
                const codePoint = char.codePointAt(0) ?? 0;
                if (codePoint < 0x20 || codePoint === 0x7f) {
                    escaped += `\\u${codePoint.toString(16).padStart(4, "0")}`;
                } else {
                    escaped += char;
                }
            }
        }
    }

    return `\`${escaped}\``;
}
