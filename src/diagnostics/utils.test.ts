import { describe, expect, test } from "vitest";
import { describeNode, describeToken, quoteLiteral } from "./utils.js";
import type { Token, TokenType } from "../lexer/index.d.ts";

function token(type: TokenType, literal: string, offset: number): Token {
    return { type, literal, offset };
}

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

    test.each([
        ["Text", "abc", "text `abc`"],
        ["DoubleQuote", '"', "a string"],
        ["TripleQuote", '"""', "a string"],
        ["EscapeSequence", "\\n", "escape sequence `\\\\n`"],
        ["Boolean", "true", "boolean `true`"],
        ["Null", "null", "null"],
        ["Integer", "1", "number `1`"],
        ["Float", "1.5", "number `1.5`"],
    ] satisfies [TokenType, string, string][])(
        "describes the %s token %j",
        (type, literal, expected) => {
            expect(describeToken(token(type, literal, 0))).toBe(expected);
        },
    );
});

describe("describeNode", () => {
    test("describes nodes by their type", () => {
        expect(describeNode({ type: "string" })).toBe("a string");
        expect(describeNode({ type: "int", value: 1 })).toBe("int (1)");
        expect(describeNode({ type: "float", value: 1.5 })).toBe("float (1.5)");
        expect(describeNode({ type: "boolean", value: true })).toBe("boolean (true)");
        expect(describeNode({ type: "null" })).toBe("null");
        expect(describeNode({ type: "array" })).toBe("an array");
        expect(describeNode({ type: "block" })).toBe("a block");
        expect(describeNode({ type: "word", text: "foo" })).toBe("word `foo`");
        expect(describeNode({ type: "variable" })).toBe("a value of type `variable`");
    });
});
