import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BconfError, formatReason } from "./errors.js";
import { formatDiagnostic } from "./format.js";
import { describeToken, describeValue, quoteLiteral } from "./utils.js";
import { ErrorCode, ErrorMessages, type ErrorCodeValue } from "./constants.js";
import type { Token, TokenType } from "../lexer/index.d.ts";
import type { Diagnostic } from "./types.d.ts";

function loc(
    offset: number,
    row = 1,
    col = offset + 1,
): { offset: number; row: number; col: number } {
    return { offset, row, col };
}

function token(type: TokenType, literal: string, offset: number): Token {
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
    test("has a message formatter for every error code", () => {
        assert.equal(Object.isFrozen(ErrorMessages), true);

        for (const code of Object.values(ErrorCode)) {
            assert.equal(typeof ErrorMessages[code], "function", `missing ${code}`);
            assert.ok(ErrorMessages[code]({}).length > 0, `empty message for ${code}`);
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
        assert.deepEqual(error.loc, loc(8));
        assert.equal(error.filename, "main.bconf");
        assert.equal(error.length, 0);
    });

    test("omits the filename when none is provided", () => {
        const error = new BconfError(ErrorCode.PARSE_EXPECTED_VALUE, {}, { loc: loc(4) });

        assert.equal(error.message, "Expected a value but found end of input at 1:5");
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

    test("formats unknown runtime codes without failing to construct the error", () => {
        const error = new BconfError("missing.code" as ErrorCodeValue);

        assert.equal(error.message, "missing.code");
    });

    test("the code identifies the phase for all errors", () => {
        const lexical = new BconfError(
            ErrorCode.LEX_UNEXPECTED_CHARACTER,
            { literal: "\x00" },
            { loc: loc(0), length: 1 },
        );
        const found = token("Identifier", "bad", 4);
        const parse = new BconfError(ErrorCode.PARSE_EXPECTED_VALUE, { found }, { loc: found.loc });
        const evaluation = new BconfError(
            ErrorCode.EVAL_UNDEFINED_VARIABLE,
            { name: "$missing" },
            { loc: loc(8), filename: "main.bconf" },
        );

        assert.ok(lexical instanceof BconfError);
        assert.ok(parse instanceof BconfError);
        assert.ok(evaluation instanceof BconfError);
        assert.equal(lexical.name, "BconfError");
        assert.equal(parse.name, "BconfError");
        assert.equal(evaluation.name, "BconfError");
        assert.equal(lexical.code, ErrorCode.LEX_UNEXPECTED_CHARACTER);
        assert.equal(parse.params.found, found);
        assert.equal(evaluation.code, ErrorCode.EVAL_UNDEFINED_VARIABLE);
        assert.equal(evaluation.message, "Undefined variable `$missing` at main.bconf:1:9");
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
        const diagnostic: Diagnostic = {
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
        const diagnostic: Diagnostic = {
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
        const diagnostic: Diagnostic = {
            severity: "error",
            code: ErrorCode.PARSE_EXPECTED_VALUE,
            reason: "bad",
            loc: loc(0),
        };

        const text = formatDiagnostic(diagnostic);

        assert.equal(text, "1:1: error[parse.expected-value]: bad");
    });

    test("renders related information", () => {
        const diagnostic: Diagnostic = {
            severity: "error",
            code: ErrorCode.PARSE_UNTERMINATED_BLOCK,
            reason: "Unclosed block: expected `}` before end of input",
            loc: loc(4),
            related: [{ reason: "block opened here", loc: loc(0), filename: "main.bconf" }],
        };

        const text = formatDiagnostic(diagnostic);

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
