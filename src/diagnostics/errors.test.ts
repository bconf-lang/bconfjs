import { describe, expect, test } from "vitest";
import { BconfError, attachFilename, formatReason } from "./errors.js";
import { describeToken, describeNode, quoteLiteral } from "./utils.js";
import type { Token, TokenType } from "../lexer/index.d.ts";

function loc(
    offset: number,
    row = 1,
    col = offset + 1,
): { offset: number; row: number; col: number } {
    return { offset, row, col };
}

function token(type: TokenType, literal: string, offset: number): Token {
    return { type, literal, offset };
}

describe("BconfError", () => {
    test("builds message, reason, and structured fields", () => {
        const error = new BconfError(
            "syntax.unexpected",
            "Expected a value but found end of input",
            {
                loc: loc(8),
                filename: "main.bconf",
            },
        );

        expect(error.name).toBe("BconfError");
        expect(error.code).toBe("syntax.unexpected");
        expect(error.reason).toBe("Expected a value but found end of input");
        expect(error.message).toBe("Expected a value but found end of input at main.bconf:1:9");
        expect(error.loc).toStrictEqual(loc(8));
        expect(error.filename).toBe("main.bconf");
    });

    test("omits the filename when none is provided", () => {
        const error = new BconfError(
            "syntax.unexpected",
            "Expected a value but found end of input",
            {
                loc: loc(4),
            },
        );

        expect(error.message).toBe("Expected a value but found end of input at 1:5");
    });

    test("preserves the cause", () => {
        const cause = new Error("root cause");
        const error = new BconfError("eval.internal", "Internal evaluation error: boom", { cause });

        expect(error.cause).toBe(cause);
    });

    test("toDiagnostic returns serializable diagnostic fields", () => {
        const related = [{ reason: "opened here", loc: loc(1) }];
        const error = new BconfError(
            "syntax.unclosed",
            "Unclosed block: expected `}` before end of input",
            {
                loc: loc(5),
                filename: "main.bconf",
                related,
            },
        );

        const diagnostic = error.toDiagnostic();

        expect(diagnostic).toStrictEqual({
            severity: "error",
            code: "syntax.unclosed",
            reason: "Unclosed block: expected `}` before end of input",
            loc: loc(5),
            filename: "main.bconf",
            related,
        });
        expect(JSON.parse(JSON.stringify(diagnostic))).toStrictEqual(diagnostic);
    });

    test("attachFilename adds the filename once", () => {
        const error = new BconfError(
            "syntax.unexpected",
            "Expected a value but found end of input",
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
            "syntax.unexpected",
            "Expected a value but found end of input",
            {
                loc: loc(2),
            },
        );

        attachFilename(error, undefined);
        expect(error.filename).toBe(undefined);
    });

    test("the code identifies the phase for all errors", () => {
        const lexical = new BconfError("syntax.unexpected", "Unexpected character `\\u0000`", {
            loc: loc(0),
        });
        const parse = new BconfError(
            "syntax.unexpected",
            "Expected a value but found identifier `bad`",
            {
                loc: loc(4),
            },
        );
        const evaluation = new BconfError(
            "eval.undefined-variable",
            "Undefined variable `$missing`",
            {
                loc: loc(8),
                filename: "main.bconf",
            },
        );

        expect(lexical).toBeInstanceOf(BconfError);
        expect(parse).toBeInstanceOf(BconfError);
        expect(evaluation).toBeInstanceOf(BconfError);
        expect(lexical.name).toBe("BconfError");
        expect(parse.name).toBe("BconfError");
        expect(evaluation.name).toBe("BconfError");
        expect(lexical.code).toBe("syntax.unexpected");
        expect(lexical.reason).toBe("Unexpected character `\\u0000`");
        expect(parse.reason).toBe("Expected a value but found identifier `bad`");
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

describe("quoteLiteral", () => {
    test("wraps plain text in backticks", () => {
        expect(quoteLiteral("abc")).toBe("`abc`");
    });

    test("escapes control characters", () => {
        expect(quoteLiteral("\x00")).toBe("`\\u0000`");
        expect(quoteLiteral("\x7f")).toBe("`\\u007f`");
        expect(quoteLiteral("\x80\x9f")).toBe("`\\u0080\\u009f`");
        expect(quoteLiteral("\xa0")).toBe("`\xa0`");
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
        expect(describeToken(token("Variable", "$foo", 0))).toBe("variable `$foo`");
        expect(describeToken(token("Directive", "@foo", 0))).toBe("directive `@foo`");
    });

    test("describes punctuation", () => {
        expect(describeToken(token("Semicolon", ";", 0))).toBe("`;`");
        expect(describeToken(token("RightParen", ")", 0))).toBe("`)`");
    });

    test("describes illegal characters safely", () => {
        expect(describeToken(token("Illegal", "\x01", 0))).toBe("illegal character `\\u0001`");
    });
});

test("describeNode describes nodes by their type", () => {
    expect(describeNode({ type: "string" })).toBe("a string");
    expect(describeNode({ type: "int", value: 1 })).toBe("int (1)");
    expect(describeNode({ type: "float", value: 1.5 })).toBe("float (1.5)");
    expect(describeNode({ type: "boolean", value: true })).toBe("boolean (true)");
    expect(describeNode({ type: "null" })).toBe("null");
    expect(describeNode({ type: "array" })).toBe("an array");
    expect(describeNode({ type: "block" })).toBe("a block");
    expect(describeNode({ type: "variable" })).toBe("a value of type `variable`");
});
