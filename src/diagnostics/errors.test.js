/**
 * @import {Diagnostic} from "../types/diagnostics.js"
 * @import {
 *   Token,
 *   TokenType
 * } from "../types/tokens.js"
 */
/** @import {ErrorCodeValue} from "./errors.js" */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    BconfError,
    ErrorCode,
    ErrorMessages,
    EvaluationError,
    LexError,
    ParseError,
    describeToken,
    describeValue,
    formatDiagnostic,
    formatReason,
    quoteLiteral,
} from "./errors.js";

/**
 * @param {number} offset
 * @param {number} [row]
 * @param {number} [col]
 * @returns {{ offset: number; row: number; col: number }}
 */
function loc(offset, row = 1, col = offset + 1) {
    return { offset, row, col };
}

/**
 * @param {TokenType} type
 * @param {string} literal
 * @param {number} offset
 * @returns {Token}
 */
function token(type, literal, offset) {
    return { type, literal, loc: loc(offset) };
}

describe("ErrorCode", () => {
    test("is frozen", () => {
        assert.equal(Object.isFrozen(ErrorCode), true);
    });

    test("has unique values", () => {
        const values = Object.values(ErrorCode);
        assert.equal(new Set(values).size, values.length);
    });
});

describe("ErrorMessages", () => {
    test("is frozen", () => {
        assert.equal(Object.isFrozen(ErrorMessages), true);
    });

    test("has a template for every error code", () => {
        for (const code of Object.values(ErrorCode)) {
            assert.equal(
                typeof ErrorMessages[code],
                "function",
                `missing message template for ${code}`,
            );
        }
    });

    test("produces strings for every template", () => {
        for (const code of Object.values(ErrorCode)) {
            const message = ErrorMessages[code]({});
            assert.equal(typeof message, "string", `template for ${code} did not return a string`);
            assert.ok(message.length > 0, `template for ${code} returned an empty string`);
        }
    });
});

describe("BconfError", () => {
    test("builds message, reason, and structured fields", () => {
        const error = new BconfError(
            ErrorCode.PARSE_EXPECTED_VALUE,
            { found: token("EOF", "", 8) },
            { loc: loc(8), filename: "main.bconf", length: 0 },
        );

        assert.equal(error.name, "BconfError");
        assert.equal(error.code, ErrorCode.PARSE_EXPECTED_VALUE);
        assert.equal(error.reason, "Expected a value but found end of input");
        assert.equal(error.message, "Expected a value but found end of input at main.bconf:1:9");
        assert.equal(error.severity, "error");
        assert.deepEqual(error.loc, loc(8));
        assert.equal(error.filename, "main.bconf");
        assert.equal(error.length, 0);
    });

    test("omits the filename when none is provided", () => {
        const error = new BconfError(ErrorCode.PARSE_EXPECTED_VALUE, {}, { loc: loc(4) });

        assert.equal(error.message, "Expected a value but found end of input at 1:5");
    });

    test("supports warning severity", () => {
        const error = new BconfError(
            ErrorCode.PARSE_INTERNAL,
            { message: "warning" },
            { severity: "warning" },
        );

        assert.equal(error.severity, "warning");
    });

    test("preserves the cause", () => {
        const cause = new Error("root cause");
        const error = new BconfError(ErrorCode.EVAL_INTERNAL, {}, { cause });

        assert.equal(error.cause, cause);
    });

    test("toDiagnostic returns only serializable diagnostic fields", () => {
        const related = [{ reason: "opened here", loc: loc(1) }];
        const error = new BconfError(
            ErrorCode.PARSE_UNTERMINATED_BLOCK,
            {},
            {
                loc: loc(5),
                filename: "main.bconf",
                hint: "add a closing brace",
                related,
                length: 1,
            },
        );

        assert.deepEqual(error.toDiagnostic(), {
            severity: "error",
            code: ErrorCode.PARSE_UNTERMINATED_BLOCK,
            reason: "Unclosed block: expected `}` before end of input",
            loc: loc(5),
            filename: "main.bconf",
            hint: "add a closing brace",
            related,
            length: 1,
        });
    });

    test("withFilename adds the filename once", () => {
        const error = new BconfError(ErrorCode.PARSE_EXPECTED_VALUE, {}, { loc: loc(2) });

        assert.equal(error.message, "Expected a value but found end of input at 1:3");

        error.withFilename("main.bconf");
        assert.equal(error.filename, "main.bconf");
        assert.equal(error.message, "Expected a value but found end of input at main.bconf:1:3");

        error.withFilename("other.bconf");
        assert.equal(error.filename, "main.bconf");
    });

    test("withFilename is a no-op when filename is undefined", () => {
        const error = new BconfError(ErrorCode.PARSE_EXPECTED_VALUE, {}, { loc: loc(2) });

        error.withFilename(undefined);
        assert.equal(error.filename, undefined);
    });

    test("throws when a code has no message template", () => {
        assert.throws(
            () => new BconfError(/** @type {ErrorCodeValue} */ ("missing.code")),
            /Missing error message template/,
        );
    });
});

describe("Error subclasses", () => {
    test("LexError is a BconfError with a Lex code", () => {
        const error = new LexError(
            ErrorCode.LEX_UNEXPECTED_CHARACTER,
            { literal: "\x00" },
            { loc: loc(0), length: 1 },
        );

        assert.ok(error instanceof LexError);
        assert.ok(error instanceof BconfError);
        assert.equal(error.name, "LexError");
        assert.equal(error.code, ErrorCode.LEX_UNEXPECTED_CHARACTER);
        assert.equal(error.reason, "Unexpected character `\\u0000`");
    });

    test("ParseError exposes found and expected", () => {
        const found = token("Identifier", "bad", 4);
        const error = new ParseError(
            ErrorCode.PARSE_EXPECTED_VALUE,
            { found, expectedTypes: ["Integer", "Boolean"] },
            { loc: found.loc },
        );

        assert.ok(error instanceof ParseError);
        assert.equal(error.name, "ParseError");
        assert.equal(error.found, found);
        assert.deepEqual(error.expected, ["Integer", "Boolean"]);
    });

    test("EvaluationError is a BconfError", () => {
        const error = new EvaluationError(
            ErrorCode.EVAL_UNDEFINED_VARIABLE,
            { name: "$missing" },
            { loc: loc(8), filename: "main.bconf" },
        );

        assert.ok(error instanceof EvaluationError);
        assert.ok(error instanceof BconfError);
        assert.equal(error.name, "EvaluationError");
        assert.equal(error.message, "Undefined variable `$missing` at main.bconf:1:9");
    });
});

describe("formatReason", () => {
    test("returns the reason without a location", () => {
        assert.equal(formatReason("boom", undefined, undefined), "boom");
    });

    test("includes row and column", () => {
        assert.equal(formatReason("boom", loc(4), undefined), "boom at 1:5");
    });

    test("includes the filename", () => {
        assert.equal(formatReason("boom", loc(4), "main.bconf"), "boom at main.bconf:1:5");
    });
});

describe("formatDiagnostic", () => {
    test("renders a source frame with a caret", () => {
        const source = "value = ${}";
        /** @type {Diagnostic} */
        const diagnostic = {
            severity: "error",
            code: ErrorCode.PARSE_EXPECTED_VALUE,
            reason: "Expected a value but found `}`",
            loc: loc(10),
            filename: "main.bconf",
            length: 1,
        };

        const text = formatDiagnostic(diagnostic, source);

        assert.match(text, /main\.bconf:1:11: error\[parse\.expected-value\]/);
        assert.match(text, /1 \| value = \$\{\}/);
        assert.match(text, /\^/);
    });

    test("underlines the requested span", () => {
        /** @type {Diagnostic} */
        const diagnostic = {
            severity: "error",
            code: ErrorCode.PARSE_EXPECTED_VALUE,
            reason: "bad",
            loc: loc(0),
            length: 3,
        };

        const text = formatDiagnostic(diagnostic, "abc");

        assert.match(text, /\^\^\^/);
    });

    test("omits the source frame when no source is provided", () => {
        /** @type {Diagnostic} */
        const diagnostic = {
            severity: "error",
            code: ErrorCode.PARSE_EXPECTED_VALUE,
            reason: "bad",
            loc: loc(0),
        };

        const text = formatDiagnostic(diagnostic);

        assert.equal(text, "1:1: error[parse.expected-value]: bad");
    });

    test("renders hints and related information", () => {
        /** @type {Diagnostic} */
        const diagnostic = {
            severity: "error",
            code: ErrorCode.PARSE_UNTERMINATED_BLOCK,
            reason: "Unclosed block",
            loc: loc(4),
            hint: "add a closing brace",
            related: [{ reason: "block opened here", loc: loc(0), filename: "main.bconf" }],
        };

        const text = formatDiagnostic(diagnostic);

        assert.match(text, /  = help: add a closing brace/);
        assert.match(text, /  = note: block opened here \(main\.bconf:1:1\)/);
    });
});

describe("quoteLiteral", () => {
    test("wraps plain text in backticks", () => {
        assert.equal(quoteLiteral("abc"), "`abc`");
    });

    test("escapes control characters", () => {
        assert.equal(quoteLiteral("\x00"), "`\\u0000`");
        assert.equal(quoteLiteral("\x7f"), "`\\u007f`");
    });

    test("escapes newlines, carriage returns, and tabs", () => {
        assert.equal(quoteLiteral("\n\r\t"), "`\\n\\r\\t`");
    });

    test("escapes backslashes and backticks", () => {
        assert.equal(quoteLiteral("\\`"), "`\\\\\\``");
    });
});

describe("describeToken", () => {
    test("describes EOF and newlines", () => {
        assert.equal(describeToken(token("EOF", "", 0)), "end of input");
        assert.equal(describeToken(token("Newline", "\n", 0)), "a newline");
    });

    test("describes identifiers, variables, and directives", () => {
        assert.equal(describeToken(token("Identifier", "foo", 0)), "identifier `foo`");
        assert.equal(describeToken(token("MutableVar", "$foo", 0)), "variable `$foo`");
        assert.equal(describeToken(token("Directive", "@foo", 0)), "directive `@foo`");
    });

    test("describes punctuation", () => {
        assert.equal(describeToken(token("Semicolon", ";", 0)), "`;`");
        assert.equal(describeToken(token("RightParen", ")", 0)), "`)`");
    });

    test("describes illegal characters safely", () => {
        assert.equal(describeToken(token("Illegal", "\x01", 0)), "illegal character `\\u0001`");
    });

    test("handles missing tokens", () => {
        assert.equal(describeToken(undefined), "end of input");
        assert.equal(describeToken(null), "end of input");
    });
});

describe("describeValue", () => {
    test("describes primitive values", () => {
        assert.equal(
            describeValue({ type: "string", chunks: [], isMulti: false, loc: loc(0) }),
            "a string",
        );
        assert.equal(describeValue({ type: "int", value: 1, loc: loc(0) }), "int (1)");
        assert.equal(describeValue({ type: "float", value: 1.5, loc: loc(0) }), "float (1.5)");
        assert.equal(
            describeValue({ type: "boolean", value: true, loc: loc(0) }),
            "boolean (true)",
        );
        assert.equal(describeValue({ type: "null", loc: loc(0) }), "null");
    });

    test("describes composite values", () => {
        assert.equal(describeValue({ type: "array", values: [], loc: loc(0) }), "an array");
        assert.equal(describeValue({ type: "block", body: [], loc: loc(0) }), "a block");
    });

    test("handles missing values", () => {
        assert.equal(describeValue(undefined), "no value");
        assert.equal(describeValue(null), "null");
    });
});
