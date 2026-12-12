import { describe, expect, test } from "vitest";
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
        expect(Object.isFrozen(ErrorMessages)).toBe(true);
    });

    test("formats every code with representative params", () => {
        const codes = Object.keys(ErrorMessages) as ErrorCode[];

        expect(codes.length).toBe(Object.keys(sampleParams).length);

        for (const code of codes) {
            const text = messages[code]?.(sampleParams[code] as never) ?? "";
            expect(text.length, `empty message for ${code}`).toBeGreaterThan(0);
            expect(text, `undefined in message for ${code}: ${text}`).not.toContain("undefined");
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

        expect(error.name).toBe("BconfError");
        expect(error.code).toBe("syntax.expected-value");
        expect(error.reason).toBe("Expected a value but found end of input");
        expect(error.message).toBe("Expected a value but found end of input at main.bconf:1:9");
        expect(error.loc).toStrictEqual(loc(8));
        expect(error.filename).toBe("main.bconf");
        expect(error.length).toBe(0);
    });

    test("omits the filename when none is provided", () => {
        const error = new BconfError(
            "syntax.expected-value",
            { found: "end of input" },
            {
                loc: loc(4),
            },
        );

        expect(error.message).toBe("Expected a value but found end of input at 1:5");
    });

    test("preserves the cause", () => {
        const cause = new Error("root cause");
        const error = new BconfError("eval.internal", { message: "boom" }, { cause });

        expect(error.cause).toBe(cause);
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

        expect(diagnostic).toStrictEqual({
            severity: "error",
            code: "syntax.unclosed",
            params: { construct: "block", expected: "`}`" },
            reason: "Unclosed block: expected `}` before end of input",
            loc: loc(5),
            filename: "main.bconf",
            related,
            length: 1,
        });
        expect(JSON.parse(JSON.stringify(diagnostic))).toStrictEqual(diagnostic);
    });

    test("attachFilename adds the filename once", () => {
        const error = new BconfError(
            "syntax.expected-value",
            { found: "end of input" },
            {
                loc: loc(2),
            },
        );

        expect(error.message).toBe("Expected a value but found end of input at 1:3");

        attachFilename(error, "main.bconf");
        expect(error.filename).toBe("main.bconf");
        expect(error.message).toBe("Expected a value but found end of input at main.bconf:1:3");

        attachFilename(error, "other.bconf");
        expect(error.filename).toBe("main.bconf");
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
        expect(error.filename).toBe(undefined);
    });

    test("formats unknown runtime codes without failing to construct the error", () => {
        const error = new BconfError("missing.code" as ErrorCode, {});

        expect(error.message).toBe("missing.code");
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

        expect(lexical).toBeInstanceOf(BconfError);
        expect(parse).toBeInstanceOf(BconfError);
        expect(evaluation).toBeInstanceOf(BconfError);
        expect(lexical.name).toBe("BconfError");
        expect(parse.name).toBe("BconfError");
        expect(evaluation.name).toBe("BconfError");
        expect(lexical.code).toBe("syntax.unexpected-character");
        expect(parse.params.found).toBe("identifier `bad`");
        expect(evaluation.code).toBe("eval.undefined-variable");
        expect(evaluation.message).toBe("Undefined variable `$missing` at main.bconf:1:9");
    });
});

describe("formatReason", () => {
    test("returns the reason without a location", () => {
        expect(formatReason("boom", undefined, undefined)).toBe("boom");
    });

    test("includes row and column", () => {
        expect(formatReason("boom", loc(4), undefined)).toBe("boom at 1:5");
    });

    test("includes the filename", () => {
        expect(formatReason("boom", loc(4), "main.bconf")).toBe("boom at main.bconf:1:5");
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

        expect(text).toMatch(/main\.bconf:1:11: error\[syntax\.expected-value\]/);
        expect(text).toMatch(/1 \| value = \$\{\}/);
        expect(text).toMatch(/\^/);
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

        expect(text).toMatch(/\^\^\^/);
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

        expect(text).toBe("1:1: error[syntax.expected-value]: bad");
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

        expect(text).toMatch(/  = note: block opened here \(main\.bconf:1:1\)/);
    });
});

describe("quoteLiteral", () => {
    test("wraps plain text in backticks", () => {
        expect(quoteLiteral("abc")).toBe("`abc`");
    });

    test("escapes control characters", () => {
        expect(quoteLiteral("\x00")).toBe("`\\u0000`");
        expect(quoteLiteral("\x7f")).toBe("`\\u007f`");
    });

    test("escapes newlines, carriage returns, and tabs", () => {
        expect(quoteLiteral("\n\r\t")).toBe("`\\n\\r\\t`");
    });

    test("escapes backslashes and backticks", () => {
        expect(quoteLiteral("\\`")).toBe("`\\\\\\``");
    });
});

describe("describeToken", () => {
    test("describes EOF and newlines", () => {
        expect(describeToken(token("EOF", "", 0))).toBe("end of input");
        expect(describeToken(token("Newline", "\n", 0))).toBe("a newline");
    });

    test("describes identifiers, variables, and directives", () => {
        expect(describeToken(token("Identifier", "foo", 0))).toBe("identifier `foo`");
        expect(describeToken(token("MutableVar", "$foo", 0))).toBe("variable `$foo`");
        expect(describeToken(token("Directive", "@foo", 0))).toBe("directive `@foo`");
    });

    test("describes punctuation", () => {
        expect(describeToken(token("Semicolon", ";", 0))).toBe("`;`");
        expect(describeToken(token("RightParen", ")", 0))).toBe("`)`");
    });

    test("describes illegal characters safely", () => {
        expect(describeToken(token("Illegal", "\x01", 0))).toBe("illegal character `\\u0001`");
    });

    test("handles missing tokens", () => {
        expect(describeToken(undefined)).toBe("end of input");
        expect(describeToken(null)).toBe("end of input");
    });
});

describe("describeValue", () => {
    test("describes primitive values", () => {
        expect(describeValue({ type: "string", chunks: [], isMulti: false, loc: loc(0) })).toBe(
            "a string",
        );
        expect(describeValue({ type: "int", value: 1, loc: loc(0) })).toBe("int (1)");
        expect(describeValue({ type: "float", value: 1.5, loc: loc(0) })).toBe("float (1.5)");
        expect(describeValue({ type: "boolean", value: true, loc: loc(0) })).toBe("boolean (true)");
        expect(describeValue({ type: "null", loc: loc(0) })).toBe("null");
    });

    test("describes composite values", () => {
        expect(describeValue({ type: "array", values: [], loc: loc(0) })).toBe("an array");
        expect(describeValue({ type: "block", body: [], loc: loc(0) })).toBe("a block");
    });

    test("handles missing values", () => {
        expect(describeValue(undefined)).toBe("no value");
        expect(describeValue(null)).toBe("null");
    });
});
