import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BconfError, attachFilename, formatReason } from "./errors.js";
import { formatDiagnostic } from "./format.js";
import { describeToken, describeValue, quoteLiteral } from "./utils.js";
import { ErrorMessages } from "./messages.js";
import type { ErrorCode, ErrorParams, Diagnostic } from "./types.d.ts";
import type { Token, TokenType } from "../lexer/index.d.ts";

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

const sampleParams: { [C in ErrorCode]: ErrorParams[C] } = {
    "syntax.unexpected-character": { character: "x", context: "string" },
    "syntax.missing-name": { sigil: "$" },
    "syntax.expected-statement": { found: "identifier `a`" },
    "syntax.expected-statement-terminator": { found: "identifier `a`" },
    "syntax.expected-key": { found: "`.`" },
    "syntax.expected-value": { found: "end of input" },
    "syntax.expected-token": { expected: "`,` or `]`", found: "end of input" },
    "syntax.unexpected-whitespace": { position: "before `.`" },
    "syntax.missing-whitespace": {},
    "syntax.unclosed": { construct: "block", expected: "`}`" },
    "syntax.invalid-escape": { sequence: "\\q", detail: "unknown escape sequence" },
    "syntax.number-out-of-range": { literal: "1e999" },
    "syntax.empty-key": {},
    "syntax.invalid-embedded-value": {},
    "syntax.invalid-resolver-condition": {},
    "eval.invalid-syntax": {},
    "eval.invalid-node": { detail: "unexpected spread" },
    "eval.empty-key": {},
    "eval.undefined-variable": { name: "$missing" },
    "eval.undefined-key": { path: "a.b" },
    "eval.index-out-of-bounds": { index: 4, length: 2 },
    "eval.invalid-key-path": { path: "a..b", detail: "expected a key" },
    "eval.type-mismatch": { subject: "Assignment target", expected: "a block", actual: "an array" },
    "eval.argument-count": { name: "len()", expected: "1", actual: 2 },
    "eval.argument-type": {
        name: "len()",
        position: 1,
        expected: "a string",
        actual: "an array",
    },
    "eval.invalid-argument": { name: "clamp()", detail: "min must be less than or equal to max" },
    "eval.invalid-conversion": { value: "string `abc`", target: "a number" },
    "eval.missing-env": { name: "HOME" },
    "eval.constant-assignment": { name: "$$x" },
    "eval.duplicate-export": { name: "host" },
    "eval.not-exported": { name: "host", path: "./config.bconf" },
    "eval.unknown-modifier": { name: "nope" },
    "eval.unknown-directive": { name: "@nope" },
    "eval.invalid-result": {
        kind: "modifier",
        name: "nope",
        expected: "a value",
        actual: "no value",
    },
    "eval.function-threw": { kind: "directive", name: "@nope", message: "boom" },
    "eval.resolver-no-match": {},
    "eval.circular-file": { chain: ["/a", "/b", "/a"] },
    "eval.no-file-loader": { specifier: "./base.bconf" },
    "eval.file-load-failed": {
        specifier: "./base.bconf",
        from: "/main.bconf",
        message: "disk failure",
    },
    "eval.custom": { message: "custom failure" },
    "eval.internal": { message: "boom" },
};

const messages = ErrorMessages as unknown as Record<string, (params: never) => string>;

describe("ErrorMessages", () => {
    test("is frozen", () => {
        assert.equal(Object.isFrozen(ErrorMessages), true);
    });

    test("formats every code with representative params", () => {
        const codes = Object.keys(ErrorMessages) as ErrorCode[];

        assert.equal(codes.length, Object.keys(sampleParams).length);

        for (const code of codes) {
            const text = messages[code]?.(sampleParams[code] as never) ?? "";
            assert.ok(text.length > 0, `empty message for ${code}`);
            assert.ok(!text.includes("undefined"), `undefined in message for ${code}: ${text}`);
        }
    });
});

describe("BconfError", () => {
    test("builds message, reason, and structured fields", () => {
        const error = new BconfError(
            "syntax.expected-value",
            { found: "end of input" },
            { loc: loc(8), filename: "main.bconf", length: 0 },
        );

        assert.equal(error.name, "BconfError");
        assert.equal(error.code, "syntax.expected-value");
        assert.equal(error.reason, "Expected a value but found end of input");
        assert.equal(error.message, "Expected a value but found end of input at main.bconf:1:9");
        assert.deepEqual(error.loc, loc(8));
        assert.equal(error.filename, "main.bconf");
        assert.equal(error.length, 0);
    });

    test("omits the filename when none is provided", () => {
        const error = new BconfError(
            "syntax.expected-value",
            { found: "end of input" },
            {
                loc: loc(4),
            },
        );

        assert.equal(error.message, "Expected a value but found end of input at 1:5");
    });

    test("preserves the cause", () => {
        const cause = new Error("root cause");
        const error = new BconfError("eval.internal", { message: "boom" }, { cause });

        assert.equal(error.cause, cause);
    });

    test("toDiagnostic returns serializable diagnostic fields including params", () => {
        const related = [{ reason: "opened here", loc: loc(1) }];
        const error = new BconfError(
            "syntax.unclosed",
            { construct: "block", expected: "`}`" },
            {
                loc: loc(5),
                filename: "main.bconf",
                related,
                length: 1,
            },
        );

        const diagnostic = error.toDiagnostic();

        assert.deepEqual(diagnostic, {
            severity: "error",
            code: "syntax.unclosed",
            params: { construct: "block", expected: "`}`" },
            reason: "Unclosed block: expected `}` before end of input",
            loc: loc(5),
            filename: "main.bconf",
            related,
            length: 1,
        });
        assert.deepEqual(JSON.parse(JSON.stringify(diagnostic)), diagnostic);
    });

    test("attachFilename adds the filename once", () => {
        const error = new BconfError(
            "syntax.expected-value",
            { found: "end of input" },
            {
                loc: loc(2),
            },
        );

        assert.equal(error.message, "Expected a value but found end of input at 1:3");

        attachFilename(error, "main.bconf");
        assert.equal(error.filename, "main.bconf");
        assert.equal(error.message, "Expected a value but found end of input at main.bconf:1:3");

        attachFilename(error, "other.bconf");
        assert.equal(error.filename, "main.bconf");
    });

    test("attachFilename is a no-op when filename is undefined", () => {
        const error = new BconfError(
            "syntax.expected-value",
            { found: "end of input" },
            {
                loc: loc(2),
            },
        );

        attachFilename(error, undefined);
        assert.equal(error.filename, undefined);
    });

    test("formats unknown runtime codes without failing to construct the error", () => {
        const error = new BconfError("missing.code" as ErrorCode, {});

        assert.equal(error.message, "missing.code");
    });

    test("the code identifies the phase for all errors", () => {
        const lexical = new BconfError(
            "syntax.unexpected-character",
            { character: "\x00" },
            { loc: loc(0), length: 1 },
        );
        const parse = new BconfError(
            "syntax.expected-value",
            { found: "identifier `bad`" },
            { loc: loc(4) },
        );
        const evaluation = new BconfError(
            "eval.undefined-variable",
            { name: "$missing" },
            { loc: loc(8), filename: "main.bconf" },
        );

        assert.ok(lexical instanceof BconfError);
        assert.ok(parse instanceof BconfError);
        assert.ok(evaluation instanceof BconfError);
        assert.equal(lexical.name, "BconfError");
        assert.equal(parse.name, "BconfError");
        assert.equal(evaluation.name, "BconfError");
        assert.equal(lexical.code, "syntax.unexpected-character");
        assert.equal(parse.params.found, "identifier `bad`");
        assert.equal(evaluation.code, "eval.undefined-variable");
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
            code: "syntax.expected-value",
            params: { found: "`}`" },
            reason: "Expected a value but found `}`",
            loc: loc(10),
            filename: "main.bconf",
            length: 1,
        };

        const text = formatDiagnostic(diagnostic, source);

        assert.match(text, /main\.bconf:1:11: error\[syntax\.expected-value\]/);
        assert.match(text, /1 \| value = \$\{\}/);
        assert.match(text, /\^/);
    });

    test("underlines the requested span", () => {
        const diagnostic: Diagnostic = {
            severity: "error",
            code: "syntax.expected-value",
            params: { found: "end of input" },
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
            code: "syntax.expected-value",
            params: { found: "end of input" },
            reason: "bad",
            loc: loc(0),
        };

        const text = formatDiagnostic(diagnostic);

        assert.equal(text, "1:1: error[syntax.expected-value]: bad");
    });

    test("renders related information", () => {
        const diagnostic: Diagnostic = {
            severity: "error",
            code: "syntax.unclosed",
            params: { construct: "block", expected: "`}`" },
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
