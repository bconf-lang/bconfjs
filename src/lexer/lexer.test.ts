import { describe, expect, test } from "vitest";
import { Lexer } from "./lexer.js";
import { getThrown } from "../../test/helpers.ts";
import type { LexerOpts, Token, TokenType } from "./index.d.ts";

function t(type: TokenType, literal: string, offset: number): Token {
    return { type, literal, offset };
}

function expectTokens(input: string, expected: Token[], opts: LexerOpts = { recover: true }): void {
    expect(new Lexer(input, opts).tokenize().tokens).toStrictEqual(expected);
}

describe("Basic tokens", () => {
    test("tokenizes EOF", () => {
        expectTokens("", [t("EOF", "", 0)]);
    });

    test("tokenizes newlines (LF)", () => {
        expectTokens("\n", [t("Newline", "\n", 0), t("EOF", "", 1)]);
    });

    test("tokenizes newlines (CRLF)", () => {
        expectTokens("\r\n", [t("Newline", "\r\n", 0), t("EOF", "", 2)]);
    });

    test("tokenizes symbols and operators", () => {
        expectTokens("= ?= . , { } [ ] ( ) ; ... | =>", [
            t("AssignOp", "=", 0),
            t("ConditionalAssignmentOp", "?=", 2),
            t("Dot", ".", 5),
            t("Comma", ",", 7),
            t("LeftCurlyBrace", "{", 9),
            t("RightCurlyBrace", "}", 11),
            t("LeftSquareBracket", "[", 13),
            t("RightSquareBracket", "]", 15),
            t("LeftParen", "(", 17),
            t("RightParen", ")", 19),
            t("Semicolon", ";", 21),
            t("Spread", "...", 23),
            t("Pipe", "|", 27),
            t("Arrow", "=>", 29),
            t("EOF", "", 31),
        ]);
    });

    test("tokenizes single < as illegal", () => {
        expectTokens("<", [t("Illegal", "<", 0), t("EOF", "", 1)]);
    });

    test("tokenizes << as two illegal < characters", () => {
        expectTokens("<<", [t("Illegal", "<", 0), t("Illegal", "<", 1), t("EOF", "", 2)]);
    });

    test("tokenizes standalone ? as illegal", () => {
        expectTokens("?", [t("Illegal", "?", 0), t("EOF", "", 1)]);
    });

    test("tokenizes single forward slash as illegal", () => {
        expectTokens("/", [t("Illegal", "/", 0), t("EOF", "", 1)]);
    });

    test("tokenizes standalone carriage return (CR) as illegal", () => {
        expectTokens("\r", [t("Illegal", "\r", 0), t("EOF", "", 1)]);
    });

    test("counts CRLF as two characters in the offsets after it", () => {
        expectTokens("line1\r\nline2", [
            t("Identifier", "line1", 0),
            t("Newline", "\r\n", 5),
            t("Identifier", "line2", 7),
            t("EOF", "", 12),
        ]);
    });

    test("skips whitespace", () => {
        expectTokens("   \t   ", [t("EOF", "", 7)]);
    });
});

describe("Identifiers", () => {
    test("reads unicode characters", () => {
        // JS offsets are UTF-16 code unit indexes, not UTF-8 byte offsets.
        expectTokens("日本語 你好 🌍", [
            t("Identifier", "日本語", 0),
            t("Identifier", "你好", 4),
            t("Identifier", "🌍", 7),
            t("EOF", "", 9),
        ]);
    });

    test("reads identifier until excluded or reserved characters", () => {
        expectTokens(
            'ident1$  ident2$  ident3(  ident4)  ident5,  ident6. ident7/  ident8;  ident9<  ident10=  ident11>  ident12?  ident13@  ident14[  ident15]  ident16`  ident17{  ident18|  ident19} ident20"',
            [
                t("Identifier", "ident1", 0),
                // Illegal since `$` is not a valid variable token on its own
                t("Illegal", "$", 6),
                t("Identifier", "ident2", 9),
                t("Illegal", "$", 15),
                t("Identifier", "ident3", 18),
                t("LeftParen", "(", 24),
                t("Identifier", "ident4", 27),
                t("RightParen", ")", 33),
                t("Identifier", "ident5", 36),
                t("Comma", ",", 42),
                t("Identifier", "ident6", 45),
                t("Dot", ".", 51),
                t("Identifier", "ident7", 53),
                t("Illegal", "/", 59),
                t("Identifier", "ident8", 62),
                t("Semicolon", ";", 68),
                t("Identifier", "ident9", 71),
                t("Illegal", "<", 77),
                t("Identifier", "ident10", 80),
                t("AssignOp", "=", 87),
                t("Identifier", "ident11", 90),
                t("Illegal", ">", 97),
                t("Identifier", "ident12", 100),
                // Illegal since `?` cannot be standalone and must have an `=` after it
                t("Illegal", "?", 107),
                t("Identifier", "ident13", 110),
                // Illegal since `@` is not a valid directive token on its own
                t("Illegal", "@", 117),
                t("Identifier", "ident14", 120),
                t("LeftSquareBracket", "[", 127),
                t("Identifier", "ident15", 130),
                t("RightSquareBracket", "]", 137),
                t("Identifier", "ident16", 140),
                t("Illegal", "`", 147),
                t("Identifier", "ident17", 150),
                t("LeftCurlyBrace", "{", 157),
                t("Identifier", "ident18", 160),
                t("Pipe", "|", 167),
                t("Identifier", "ident19", 170),
                t("RightCurlyBrace", "}", 177),
                t("Identifier", "ident20", 179),
                t("DoubleQuote", '"', 186),
                t("EOF", "", 187),
            ],
        );
    });

    test("ends identifiers at default ignorable characters", () => {
        expectTokens("a\u200bb\uFEFFc\u00ADd", [
            t("Identifier", "a", 0),
            t("Illegal", "\u200b", 1),
            t("Identifier", "b", 2),
            t("Illegal", "\uFEFF", 3),
            t("Identifier", "c", 4),
            t("Illegal", "\u00AD", 5),
            t("Identifier", "d", 6),
            t("EOF", "", 7),
        ]);
    });

    test("treats #, :, and backslash as reserved characters", () => {
        expectTokens("a#b:c\\d", [
            t("Identifier", "a", 0),
            t("Illegal", "#", 1),
            t("Identifier", "b", 2),
            t("Illegal", ":", 3),
            t("Identifier", "c", 4),
            t("Illegal", "\\", 5),
            t("Identifier", "d", 6),
            t("EOF", "", 7),
        ]);
    });

    test("consumes all whitespace (space and tab) as a separator between identifier tokens", () => {
        expectTokens("ident1 ident2             ident3        \t\t\t  ident4", [
            t("Identifier", "ident1", 0),
            t("Identifier", "ident2", 7),
            t("Identifier", "ident3", 26),
            t("Identifier", "ident4", 45),
            t("EOF", "", 51),
        ]);
    });

    test("uses newlines as a separator between identifiers", () => {
        expectTokens(
            "ident1\nident2\n\n\n\n\n\n\n\n               \t\t\t\t         ident3\t\t      \n\n\n\nident4\n\n\n\n",
            [
                t("Identifier", "ident1", 0),
                t("Newline", "\n", 6),
                t("Identifier", "ident2", 7),
                t("Newline", "\n", 13),
                t("Newline", "\n", 14),
                t("Newline", "\n", 15),
                t("Newline", "\n", 16),
                t("Newline", "\n", 17),
                t("Newline", "\n", 18),
                t("Newline", "\n", 19),
                t("Newline", "\n", 20),
                t("Identifier", "ident3", 49),
                t("Newline", "\n", 63),
                t("Newline", "\n", 64),
                t("Newline", "\n", 65),
                t("Newline", "\n", 66),
                t("Identifier", "ident4", 67),
                t("Newline", "\n", 73),
                t("Newline", "\n", 74),
                t("Newline", "\n", 75),
                t("Newline", "\n", 76),
                t("EOF", "", 77),
            ],
        );
    });

    test("tokenizes long identifiers", () => {
        const loremIdentifier =
            "Lorem_ipsum_dolor_sit_amet_consectetur_adipisicing_elit__Tenetur__quasi_excepturi_distinctio_nesciunt_voluptatibus_obcaecati_necessitatibus_ex_eveniet_aliquid_maxime_odit_iure_voluptatem_accusamus_commodi_debitis_sed_inventore_aspernatur_quae_";

        expectTokens(loremIdentifier, [t("Identifier", loremIdentifier, 0), t("EOF", "", 243)]);
    });
});

describe("Keys", () => {
    test("tokenizes dotted keys as a token stream", () => {
        expectTokens("foo.bar.baz", [
            t("Identifier", "foo", 0),
            t("Dot", ".", 3),
            t("Identifier", "bar", 4),
            t("Dot", ".", 7),
            t("Identifier", "baz", 8),
            t("EOF", "", 11),
        ]);
    });

    test("skips whitespace between dots and identifiers in a dotted key", () => {
        expectTokens("foo    \t.\t\t\t\t\tbar\t  .        baz", [
            t("Identifier", "foo", 0),
            t("Dot", ".", 8),
            t("Identifier", "bar", 14),
            t("Dot", ".", 20),
            t("Identifier", "baz", 29),
            t("EOF", "", 32),
        ]);
    });

    test("tokenizes array index keys on identifiers as token stream", () => {
        expectTokens("foo[0] bar[0][1]", [
            t("Identifier", "foo", 0),
            t("LeftSquareBracket", "[", 3),
            t("Integer", "0", 4),
            t("RightSquareBracket", "]", 5),
            t("Identifier", "bar", 7),
            t("LeftSquareBracket", "[", 10),
            t("Integer", "0", 11),
            t("RightSquareBracket", "]", 12),
            t("LeftSquareBracket", "[", 13),
            t("Integer", "1", 14),
            t("RightSquareBracket", "]", 15),
            t("EOF", "", 16),
        ]);
    });

    test("skips whitespace between identifiers brackets, integers and identifiers for array indexes", () => {
        expectTokens("foo   [\t\t 0    \t] bar[0\t\t\t\t  ]   [   \t\t1  ]", [
            t("Identifier", "foo", 0),
            t("LeftSquareBracket", "[", 6),
            t("Integer", "0", 10),
            t("RightSquareBracket", "]", 16),
            t("Identifier", "bar", 18),
            t("LeftSquareBracket", "[", 21),
            t("Integer", "0", 22),
            t("RightSquareBracket", "]", 29),
            t("LeftSquareBracket", "[", 33),
            t("Integer", "1", 39),
            t("RightSquareBracket", "]", 42),
            t("EOF", "", 43),
        ]);
    });

    test("tokenizes integers in array indexes with prefixes", () => {
        expectTokens("foo[-1][+1]", [
            t("Identifier", "foo", 0),
            t("LeftSquareBracket", "[", 3),
            t("Integer", "-1", 4),
            t("RightSquareBracket", "]", 6),
            t("LeftSquareBracket", "[", 7),
            t("Integer", "+1", 8),
            t("RightSquareBracket", "]", 10),
            t("EOF", "", 11),
        ]);
    });

    test("tokenizes dotted keys with array indexes as token stream", () => {
        expectTokens("foo.bar[0].baz[0][0].key", [
            t("Identifier", "foo", 0),
            t("Dot", ".", 3),
            t("Identifier", "bar", 4),
            t("LeftSquareBracket", "[", 7),
            t("Integer", "0", 8),
            t("RightSquareBracket", "]", 9),
            t("Dot", ".", 10),
            t("Identifier", "baz", 11),
            t("LeftSquareBracket", "[", 14),
            t("Integer", "0", 15),
            t("RightSquareBracket", "]", 16),
            t("LeftSquareBracket", "[", 17),
            t("Integer", "0", 18),
            t("RightSquareBracket", "]", 19),
            t("Dot", ".", 20),
            t("Identifier", "key", 21),
            t("EOF", "", 24),
        ]);
    });
});

describe("Variables", () => {
    test("tokenizes mutable variable identifiers", () => {
        expectTokens("$var", [t("Variable", "$var", 0), t("EOF", "", 4)]);
    });

    test("tokenizes standalone `$` as illegal", () => {
        expectTokens("$", [t("Illegal", "$", 0), t("EOF", "", 1)]);
    });

    test("rejects constant variable identifiers", () => {
        expect(() => new Lexer("$$const").tokenize()).toThrow("Expected a name after `$` at 1:1");
    });

    test("tokenizes standalone `$$` as two illegal `$` characters", () => {
        expectTokens("$$", [t("Illegal", "$", 0), t("Illegal", "$", 1), t("EOF", "", 2)]);
    });

    test("creates separate identifier and mutable variable tokens based on the pos of the `$` even when whitespace is not used", () => {
        expectTokens("ident$var", [
            t("Identifier", "ident", 0),
            t("Variable", "$var", 5),
            t("EOF", "", 9),
        ]);
    });

    test("tokenizes extra `$` before a variable as illegal", () => {
        expectTokens("$$$var", [
            t("Illegal", "$", 0),
            t("Illegal", "$", 1),
            t("Variable", "$var", 2),
            t("EOF", "", 6),
        ]);
    });
});

describe("Numbers", () => {
    test.each([
        {
            name: "integers",
            input: "1234",
            expected: [t("Integer", "1234", 0), t("EOF", "", 4)],
        },
        {
            name: "integers with a negative prefix",
            input: "-42",
            expected: [t("Integer", "-42", 0), t("EOF", "", 3)],
        },
        {
            name: "integers with a positive prefix",
            input: "+42",
            expected: [t("Integer", "+42", 0), t("EOF", "", 3)],
        },
        {
            name: "integers with underscores",
            input: "1_000_000",
            expected: [t("Integer", "1_000_000", 0), t("EOF", "", 9)],
        },
    ])("tokenizes $name", ({ input, expected }) => {
        expectTokens(input, expected);
    });

    test.each([
        {
            name: "leading underscores",
            input: "_1_000_000",
            expected: [t("Identifier", "_1_000_000", 0), t("EOF", "", 10)],
        },
        {
            name: "trailing underscores",
            input: "1_000_000_",
            expected: [t("Identifier", "1_000_000_", 0), t("EOF", "", 10)],
        },
        {
            name: "consecutive underscores",
            input: "1___000_000",
            expected: [t("Identifier", "1___000_000", 0), t("EOF", "", 11)],
        },
    ])("tokenizes $name in an integer as an Identifier", ({ input, expected }) => {
        expectTokens(input, expected);
    });

    test("splits and tokenizes floats with decimal points", () => {
        expectTokens("123.4", [
            t("Integer", "123", 0),
            t("Dot", ".", 3),
            t("Integer", "4", 4),
            t("EOF", "", 5),
        ]);
    });

    test.each([
        { name: "e", input: "1e2", expected: [t("Float", "1e2", 0), t("EOF", "", 3)] },
        { name: "E", input: "1E2", expected: [t("Float", "1E2", 0), t("EOF", "", 3)] },
    ])("tokenizes floats with an exponent using $name", ({ input, expected }) => {
        expectTokens(input, expected);
    });

    test("allows leading zeros in an exponent but not in the integer part", () => {
        expectTokens("1e-07", [t("Float", "1e-07", 0), t("EOF", "", 5)]);
        expectTokens("1e0_0", [t("Float", "1e0_0", 0), t("EOF", "", 5)]);
        expectTokens("07e1", [t("Identifier", "07e1", 0), t("EOF", "", 4)]);
    });

    test.each([
        {
            name: "leading underscores",
            input: "_123_123e4",
            expected: [t("Identifier", "_123_123e4", 0), t("EOF", "", 10)],
        },
        {
            name: "trailing underscores",
            input: "123_123e4_",
            expected: [t("Identifier", "123_123e4_", 0), t("EOF", "", 10)],
        },
        {
            name: "consecutive underscores",
            input: "1___123e123",
            expected: [t("Identifier", "1___123e123", 0), t("EOF", "", 11)],
        },
    ])("tokenizes $name in a float with an exponent as an Identifier", ({ input, expected }) => {
        expectTokens(input, expected);
    });

    test("tokenizes floats with an exponent and underscores", () => {
        expectTokens("1_2_3e4_5", [t("Float", "1_2_3e4_5", 0), t("EOF", "", 9)]);
    });

    test("treats trailing or leading underscores at the exponent delimiter as an Identifier", () => {
        expectTokens("123_e_45", [t("Identifier", "123_e_45", 0), t("EOF", "", 8)]);
    });

    test("splits and tokenizes floats with decimal points and an exponent", () => {
        expectTokens("123.4e5", [
            t("Integer", "123", 0),
            t("Dot", ".", 3),
            t("Float", "4e5", 4),
            t("EOF", "", 7),
        ]);
    });
});

describe("Booleans and null", () => {
    test("is case sensitive for `true` literal", () => {
        expectTokens("true TRUE", [
            t("Boolean", "true", 0),
            t("Identifier", "TRUE", 5),
            t("EOF", "", 9),
        ]);
    });

    test("is case sensitive for `false` literal", () => {
        expectTokens("false FALSE", [
            t("Boolean", "false", 0),
            t("Identifier", "FALSE", 6),
            t("EOF", "", 11),
        ]);
    });

    test("is case sensitive for `null` literal", () => {
        expectTokens("null NULL", [
            t("Null", "null", 0),
            t("Identifier", "NULL", 5),
            t("EOF", "", 9),
        ]);
    });
});

describe("Strings", () => {
    test("tokenizes single-line strings", () => {
        expectTokens('"hello"', [
            t("DoubleQuote", '"', 0),
            t("Text", "hello", 1),
            t("DoubleQuote", '"', 6),
            t("EOF", "", 7),
        ]);
    });

    test("tokenizes triple-quoted strings", () => {
        expectTokens('"""hello"""', [
            t("TripleQuote", '"""', 0),
            t("Text", "hello", 3),
            t("TripleQuote", '"""', 8),
            t("EOF", "", 11),
        ]);
    });

    test("accepts CRLF as one newline inside multi-line strings", () => {
        expectTokens('"""line one\r\nline two"""', [
            t("TripleQuote", '"""', 0),
            t("Text", "line one\r\nline two", 3),
            t("TripleQuote", '"""', 21),
            t("EOF", "", 24),
        ]);
    });

    test("still rejects CR in single-line strings", () => {
        expectTokens('"line\r\nbreak"', [
            t("DoubleQuote", '"', 0),
            t("Text", "line", 1),
            t("Illegal", "\r\n", 5),
            t("Text", "break", 7),
            t("DoubleQuote", '"', 12),
            t("EOF", "", 13),
        ]);
    });

    test("does not create empty text token at end of string when illegal character is the last char in string", () => {
        expectTokens('"string\b"', [
            t("DoubleQuote", '"', 0),
            // Should only be two tokens as the content in the string with the
            // illegal character being the only token before the closing quote
            t("Text", "string", 1),
            t("Illegal", "\b", 7),
            t("DoubleQuote", '"', 8),
            t("EOF", "", 9),
        ]);
    });

    test("does not create empty text token for empty single-line strings", () => {
        expectTokens('""', [t("DoubleQuote", '"', 0), t("DoubleQuote", '"', 1), t("EOF", "", 2)]);
    });

    test("does not create empty text token for empty multi-line strings", () => {
        expectTokens('""""""', [
            t("TripleQuote", '"""', 0),
            t("TripleQuote", '"""', 3),
            t("EOF", "", 6),
        ]);
    });

    test("treats unescaped quotation marks as a delimiter for single-line strings", () => {
        expectTokens('"unescaped " quotation"', [
            t("DoubleQuote", '"', 0),
            t("Text", "unescaped ", 1),
            t("DoubleQuote", '"', 11),
            // IDENTIFIER since the DOUBLE_QUOTE before hand should disable string mode,
            // skipping whitespace and only collecting identifiers
            t("Identifier", "quotation", 13),
            t("DoubleQuote", '"', 22),
            t("EOF", "", 23),
        ]);
    });

    test("treats an unescaped quote in a multi-line string as illegal and continues", () => {
        expectTokens('"""unescaped " quotation"""', [
            t("TripleQuote", '"""', 0),
            t("Text", "unescaped ", 3),
            t("Illegal", '"', 13),
            t("Text", " quotation", 14),
            t("TripleQuote", '"""', 24),
            t("EOF", "", 27),
        ]);
    });

    test("disallows all C0 control code characters in single-line strings", () => {
        let input = '"';
        const expected = [t("DoubleQuote", '"', 0)];

        for (let code = 0x00; code <= 0x1f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t("Illegal", literal, 1 + code));
        }

        input += '"';
        expected.push(t("DoubleQuote", '"', 33));
        expected.push(t("EOF", "", 34));
        expectTokens(input, expected);
    });

    test("disallows all C0 control code characters excluding newline and tab in multi-line strings", () => {
        let input = '"""';
        const expected = [t("TripleQuote", '"""', 0)];

        for (let code = 0x00; code <= 0x08; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t("Illegal", literal, 3 + code));
        }

        // Tab and newline are collected into a single `Text` token.
        input += "\t\n";
        expected.push(t("Text", "\t\n", 12));

        for (let code = 0x0b; code <= 0x1f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t("Illegal", literal, 3 + code));
        }

        input += '"""';
        expected.push(t("TripleQuote", '"""', 35));
        expected.push(t("EOF", "", 38));
        expectTokens(input, expected);
    });

    test("disallows all C1 control code characters in single-line strings", () => {
        let input = '"';
        const expected = [t("DoubleQuote", '"', 0)];

        for (let code = 0x80; code <= 0x9f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t("Illegal", literal, 1 + (code - 0x80)));
        }

        input += '"';
        expected.push(t("DoubleQuote", '"', 33));
        expected.push(t("EOF", "", 34));
        expectTokens(input, expected);
    });

    test("disallows all C1 control code characters in multi-line strings", () => {
        let input = '"""';
        const expected = [t("TripleQuote", '"""', 0)];

        for (let code = 0x80; code <= 0x9f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t("Illegal", literal, 3 + (code - 0x80)));
        }

        input += '"""';
        expected.push(t("TripleQuote", '"""', 35));
        expected.push(t("EOF", "", 38));
        expectTokens(input, expected);
    });

    test("disallows the DEL character in single-line strings", () => {
        expectTokens('"\x7F"', [
            t("DoubleQuote", '"', 0),
            t("Illegal", "\x7F", 1),
            t("DoubleQuote", '"', 2),
            t("EOF", "", 3),
        ]);
    });

    test("disallows the DEL character in multi-line strings", () => {
        expectTokens('"""\x7F"""', [
            t("TripleQuote", '"""', 0),
            t("Illegal", "\x7F", 3),
            t("TripleQuote", '"""', 4),
            t("EOF", "", 7),
        ]);
    });

    test("treats $ as part of the string content when not immediately followed by { for an embedded value", () => {
        expectTokens('"hello $world"; """$hello world"""', [
            t("DoubleQuote", '"', 0),
            t("Text", "hello $world", 1),
            t("DoubleQuote", '"', 13),
            t("Semicolon", ";", 14),
            t("TripleQuote", '"""', 16),
            t("Text", "$hello world", 19),
            t("TripleQuote", '"""', 31),
            t("EOF", "", 34),
        ]);
    });

    test("allows Unicode characters in strings", () => {
        // JS offsets are UTF-16 code unit indexes, not UTF-8 byte offsets.
        expectTokens('"日本語 你好 🌍"; """日本語 你好 🌍"""', [
            t("DoubleQuote", '"', 0),
            t("Text", "日本語 你好 🌍", 1),
            t("DoubleQuote", '"', 10),
            t("Semicolon", ";", 11),
            t("TripleQuote", '"""', 13),
            t("Text", "日本語 你好 🌍", 16),
            t("TripleQuote", '"""', 25),
            t("EOF", "", 28),
        ]);
    });

    test("captures all characters as string content when missing closing quotes for single-line strings", () => {
        expectTokens('"all string content { } [ ] = < // $', [
            t("DoubleQuote", '"', 0),
            t("Text", "all string content { } [ ] = < // $", 1),
            t("EOF", "", 36),
        ]);
    });

    test("continues to the end of input when the closing triple quotes are missing", () => {
        expectTokens('"""all string content { } [ ] = < // $ " after quotation', [
            t("TripleQuote", '"""', 0),
            t("Text", "all string content { } [ ] = < // $ ", 3),
            t("Illegal", '"', 39),
            t("Text", " after quotation", 40),
            t("EOF", "", 56),
        ]);
    });

    test("does not tokenize comment when delimiter appears inside string content", () => {
        expectTokens('comment = "//comment inside string"', [
            t("Identifier", "comment", 0),
            t("AssignOp", "=", 8),
            t("DoubleQuote", '"', 10),
            t("Text", "//comment inside string", 11),
            t("DoubleQuote", '"', 34),
            t("EOF", "", 35),
        ]);
    });

    test("keeps numbers inside strings as string content", () => {
        expectTokens('"123 +123 -123 123.1 123e1 123e-1 123_123"', [
            t("DoubleQuote", '"', 0),
            t("Text", "123 +123 -123 123.1 123e1 123e-1 123_123", 1),
            t("DoubleQuote", '"', 41),
            t("EOF", "", 42),
        ]);
    });

    describe("Escape sequences", () => {
        test("tokenizes control char escape sequences", () => {
            expectTokens(String.raw`"\b\f\n\r\t"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\b", 1),
                t("EscapeSequence", "\\f", 3),
                t("EscapeSequence", "\\n", 5),
                t("EscapeSequence", "\\r", 7),
                t("EscapeSequence", "\\t", 9),
                t("DoubleQuote", '"', 11),
                t("EOF", "", 12),
            ]);
        });

        test.each([
            {
                name: "quotes",
                input: String.raw`"\""`,
                expected: [
                    t("DoubleQuote", '"', 0),
                    t("EscapeSequence", '\\"', 1),
                    t("DoubleQuote", '"', 3),
                    t("EOF", "", 4),
                ],
            },
            {
                name: "dollar sign",
                input: String.raw`"\$"`,
                expected: [
                    t("DoubleQuote", '"', 0),
                    t("EscapeSequence", "\\$", 1),
                    t("DoubleQuote", '"', 3),
                    t("EOF", "", 4),
                ],
            },
            {
                name: "backslash",
                input: String.raw`"\\"`,
                expected: [
                    t("DoubleQuote", '"', 0),
                    t("EscapeSequence", "\\\\", 1),
                    t("DoubleQuote", '"', 3),
                    t("EOF", "", 4),
                ],
            },
        ])("tokenizes escaped $name", ({ input, expected }) => {
            expectTokens(input, expected);
        });

        test("consumes 4 hex-chars for short unicode escape sequence", () => {
            expectTokens(String.raw`"\u0abcdefgh"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\u0abc", 1),
                t("Text", "defgh", 7),
                t("DoubleQuote", '"', 12),
                t("EOF", "", 13),
            ]);
        });

        test("consumes chars until first non-hex character for short unicode escape sequence", () => {
            expectTokens(String.raw`"\u00other"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\u00", 1),
                t("Text", "other", 5),
                t("DoubleQuote", '"', 10),
                t("EOF", "", 11),
            ]);
        });

        test("consumes 8 hex-chars for long unicode escape sequence", () => {
            expectTokens(String.raw`"\U01abcdefghijkl"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\U01abcdef", 1),
                t("Text", "ghijkl", 11),
                t("DoubleQuote", '"', 17),
                t("EOF", "", 18),
            ]);
        });

        test("consumes chars until first non-hex character for long unicode escape sequence", () => {
            expectTokens(String.raw`"\U00other"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\U00", 1),
                t("Text", "other", 5),
                t("DoubleQuote", '"', 10),
                t("EOF", "", 11),
            ]);
        });

        test("tokenizes unknown escape sequences", () => {
            expectTokens(String.raw`"\q"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\q", 1),
                t("DoubleQuote", '"', 3),
                t("EOF", "", 4),
            ]);
        });

        test("does not greedily consume other characters for unknown escape sequences", () => {
            expectTokens(String.raw`"\q other chars"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\q", 1),
                t("Text", " other chars", 3),
                t("DoubleQuote", '"', 15),
                t("EOF", "", 16),
            ]);
        });

        test("splits string content around escape sequences", () => {
            expectTokens(String.raw`"hello\nworld"`, [
                t("DoubleQuote", '"', 0),
                t("Text", "hello", 1),
                t("EscapeSequence", "\\n", 6),
                t("Text", "world", 8),
                t("DoubleQuote", '"', 13),
                t("EOF", "", 14),
            ]);
        });
    });

    describe("Embedded values", () => {
        test("tokenizes identifiers in embedded values", () => {
            expectTokens('"hello ${world}"', [
                t("DoubleQuote", '"', 0),
                t("Text", "hello ", 1),
                t("DollarLeftCurlyBrace", "${", 7),
                t("Identifier", "world", 9),
                t("RightCurlyBrace", "}", 14),
                t("DoubleQuote", '"', 15),
                t("EOF", "", 16),
            ]);
        });

        test("tokenizes numbers in embedded values", () => {
            expectTokens('"${123} ${+123} ${-123} ${123e1} ${123e-1}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("Integer", "123", 3),
                t("RightCurlyBrace", "}", 6),
                t("Text", " ", 7),
                t("DollarLeftCurlyBrace", "${", 8),
                t("Integer", "+123", 10),
                t("RightCurlyBrace", "}", 14),
                t("Text", " ", 15),
                t("DollarLeftCurlyBrace", "${", 16),
                t("Integer", "-123", 18),
                t("RightCurlyBrace", "}", 22),
                t("Text", " ", 23),
                t("DollarLeftCurlyBrace", "${", 24),
                t("Float", "123e1", 26),
                t("RightCurlyBrace", "}", 31),
                t("Text", " ", 32),
                t("DollarLeftCurlyBrace", "${", 33),
                t("Float", "123e-1", 35),
                t("RightCurlyBrace", "}", 41),
                t("DoubleQuote", '"', 42),
                t("EOF", "", 43),
            ]);
        });

        test("tokenizes strings in embedded values", () => {
            expectTokens('"${"nested string"}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("DoubleQuote", '"', 3),
                t("Text", "nested string", 4),
                t("DoubleQuote", '"', 17),
                t("RightCurlyBrace", "}", 18),
                t("DoubleQuote", '"', 19),
                t("EOF", "", 20),
            ]);
        });

        test("tokenizes booleans in embedded values", () => {
            expectTokens('"${true} ${false}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("Boolean", "true", 3),
                t("RightCurlyBrace", "}", 7),
                t("Text", " ", 8),
                t("DollarLeftCurlyBrace", "${", 9),
                t("Boolean", "false", 11),
                t("RightCurlyBrace", "}", 16),
                t("DoubleQuote", '"', 17),
                t("EOF", "", 18),
            ]);
        });

        test("tokenizes null in embedded values", () => {
            expectTokens('"${null}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("Null", "null", 3),
                t("RightCurlyBrace", "}", 7),
                t("DoubleQuote", '"', 8),
                t("EOF", "", 9),
            ]);
        });

        test("tokenizes blocks in embedded values", () => {
            expectTokens('"${{ foo = "bar" }}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("LeftCurlyBrace", "{", 3),
                t("Identifier", "foo", 5),
                t("AssignOp", "=", 9),
                t("DoubleQuote", '"', 11),
                t("Text", "bar", 12),
                t("DoubleQuote", '"', 15),
                t("RightCurlyBrace", "}", 17),
                t("RightCurlyBrace", "}", 18),
                t("DoubleQuote", '"', 19),
                t("EOF", "", 20),
            ]);
        });

        test("tokenizes arrays in embedded values", () => {
            expectTokens('"${["hello", "world"]}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("LeftSquareBracket", "[", 3),
                t("DoubleQuote", '"', 4),
                t("Text", "hello", 5),
                t("DoubleQuote", '"', 10),
                t("Comma", ",", 11),
                t("DoubleQuote", '"', 13),
                t("Text", "world", 14),
                t("DoubleQuote", '"', 19),
                t("RightSquareBracket", "]", 20),
                t("RightCurlyBrace", "}", 21),
                t("DoubleQuote", '"', 22),
                t("EOF", "", 23),
            ]);
        });

        test("tokenizes spread expressions in embedded values", () => {
            expectTokens('"${...["hello", "world"]}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("Spread", "...", 3),
                t("LeftSquareBracket", "[", 6),
                t("DoubleQuote", '"', 7),
                t("Text", "hello", 8),
                t("DoubleQuote", '"', 13),
                t("Comma", ",", 14),
                t("DoubleQuote", '"', 16),
                t("Text", "world", 17),
                t("DoubleQuote", '"', 22),
                t("RightSquareBracket", "]", 23),
                t("RightCurlyBrace", "}", 24),
                t("DoubleQuote", '"', 25),
                t("EOF", "", 26),
            ]);
        });

        test("tokenizes resolvers in embedded values", () => {
            expectTokens('"${(true => "ok" | "not ok")}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("LeftParen", "(", 3),
                t("Boolean", "true", 4),
                t("Arrow", "=>", 9),
                t("DoubleQuote", '"', 12),
                t("Text", "ok", 13),
                t("DoubleQuote", '"', 15),
                t("Pipe", "|", 17),
                t("DoubleQuote", '"', 19),
                t("Text", "not ok", 20),
                t("DoubleQuote", '"', 26),
                t("RightParen", ")", 27),
                t("RightCurlyBrace", "}", 28),
                t("DoubleQuote", '"', 29),
                t("EOF", "", 30),
            ]);
        });

        test("tokenizes modifiers in embedded values", () => {
            expectTokens('"${string(true)}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("Identifier", "string", 3),
                t("LeftParen", "(", 9),
                t("Boolean", "true", 10),
                t("RightParen", ")", 14),
                t("RightCurlyBrace", "}", 15),
                t("DoubleQuote", '"', 16),
                t("EOF", "", 17),
            ]);
        });

        test("tokenizes variable keys in embedded values", () => {
            expectTokens(
                '"${$foo} ${$foo.bar} ${$foo.bar[0]} ${$foo[0]} ${$foo[0][1]} ${$foo.bar[0].baz}"',
                [
                    t("DoubleQuote", '"', 0),
                    t("DollarLeftCurlyBrace", "${", 1),
                    t("Variable", "$foo", 3),
                    t("RightCurlyBrace", "}", 7),
                    t("Text", " ", 8),
                    t("DollarLeftCurlyBrace", "${", 9),
                    t("Variable", "$foo", 11),
                    t("Dot", ".", 15),
                    t("Identifier", "bar", 16),
                    t("RightCurlyBrace", "}", 19),
                    t("Text", " ", 20),
                    t("DollarLeftCurlyBrace", "${", 21),
                    t("Variable", "$foo", 23),
                    t("Dot", ".", 27),
                    t("Identifier", "bar", 28),
                    t("LeftSquareBracket", "[", 31),
                    t("Integer", "0", 32),
                    t("RightSquareBracket", "]", 33),
                    t("RightCurlyBrace", "}", 34),
                    t("Text", " ", 35),
                    t("DollarLeftCurlyBrace", "${", 36),
                    t("Variable", "$foo", 38),
                    t("LeftSquareBracket", "[", 42),
                    t("Integer", "0", 43),
                    t("RightSquareBracket", "]", 44),
                    t("RightCurlyBrace", "}", 45),
                    t("Text", " ", 46),
                    t("DollarLeftCurlyBrace", "${", 47),
                    t("Variable", "$foo", 49),
                    t("LeftSquareBracket", "[", 53),
                    t("Integer", "0", 54),
                    t("RightSquareBracket", "]", 55),
                    t("LeftSquareBracket", "[", 56),
                    t("Integer", "1", 57),
                    t("RightSquareBracket", "]", 58),
                    t("RightCurlyBrace", "}", 59),
                    t("Text", " ", 60),
                    t("DollarLeftCurlyBrace", "${", 61),
                    t("Variable", "$foo", 63),
                    t("Dot", ".", 67),
                    t("Identifier", "bar", 68),
                    t("LeftSquareBracket", "[", 71),
                    t("Integer", "0", 72),
                    t("RightSquareBracket", "]", 73),
                    t("Dot", ".", 74),
                    t("Identifier", "baz", 75),
                    t("RightCurlyBrace", "}", 78),
                    t("DoubleQuote", '"', 79),
                    t("EOF", "", 80),
                ],
            );
        });

        test("tokenizes nested embedded values", () => {
            expectTokens('"left ${"""${"${"deeply nested"}"}"""} right"', [
                t("DoubleQuote", '"', 0),
                t("Text", "left ", 1),
                t("DollarLeftCurlyBrace", "${", 6),
                t("TripleQuote", '"""', 8),
                t("DollarLeftCurlyBrace", "${", 11),
                t("DoubleQuote", '"', 13),
                t("DollarLeftCurlyBrace", "${", 14),
                t("DoubleQuote", '"', 16),
                t("Text", "deeply nested", 17),
                t("DoubleQuote", '"', 30),
                t("RightCurlyBrace", "}", 31),
                t("DoubleQuote", '"', 32),
                t("RightCurlyBrace", "}", 33),
                t("TripleQuote", '"""', 34),
                t("RightCurlyBrace", "}", 37),
                t("Text", " right", 38),
                t("DoubleQuote", '"', 44),
                t("EOF", "", 45),
            ]);
        });

        test("handles embedded values in multi-line strings", () => {
            expectTokens('"""multi${"-line"}"""', [
                t("TripleQuote", '"""', 0),
                t("Text", "multi", 3),
                t("DollarLeftCurlyBrace", "${", 8),
                t("DoubleQuote", '"', 10),
                t("Text", "-line", 11),
                t("DoubleQuote", '"', 16),
                t("RightCurlyBrace", "}", 17),
                t("TripleQuote", '"""', 18),
                t("EOF", "", 21),
            ]);
        });

        test("handles embedded values surrounded by string content", () => {
            expectTokens('"outer ${$var} text"', [
                t("DoubleQuote", '"', 0),
                t("Text", "outer ", 1),
                t("DollarLeftCurlyBrace", "${", 7),
                t("Variable", "$var", 9),
                t("RightCurlyBrace", "}", 13),
                t("Text", " text", 14),
                t("DoubleQuote", '"', 19),
                t("EOF", "", 20),
            ]);
        });

        test("does not treat ${ with an escaped dollar sign as an embedded value", () => {
            expectTokens(String.raw`"\${not_embedded}"`, [
                t("DoubleQuote", '"', 0),
                t("EscapeSequence", "\\$", 1),
                t("Text", "{not_embedded}", 3),
                t("DoubleQuote", '"', 17),
                t("EOF", "", 18),
            ]);
        });

        test("continues as normal tokens when the closing brace of an embedded value is missing", () => {
            expectTokens('"string content ${{} [] = < , " technically inside another string', [
                t("DoubleQuote", '"', 0),
                t("Text", "string content ", 1),
                t("DollarLeftCurlyBrace", "${", 16),
                t("LeftCurlyBrace", "{", 18),
                t("RightCurlyBrace", "}", 19),
                t("LeftSquareBracket", "[", 21),
                t("RightSquareBracket", "]", 22),
                t("AssignOp", "=", 24),
                t("Illegal", "<", 26),
                t("Comma", ",", 28),
                t("DoubleQuote", '"', 30),
                t("Text", " technically inside another string", 31),
                t("EOF", "", 65),
            ]);
        });

        test("tokenizes deeply nested embedded values and blocks", () => {
            expectTokens('"${{ foo = { bar = """${{ baz = { key = "value" } }}""" } }}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("LeftCurlyBrace", "{", 3),
                t("Identifier", "foo", 5),
                t("AssignOp", "=", 9),
                t("LeftCurlyBrace", "{", 11),
                t("Identifier", "bar", 13),
                t("AssignOp", "=", 17),
                t("TripleQuote", '"""', 19),
                t("DollarLeftCurlyBrace", "${", 22),
                t("LeftCurlyBrace", "{", 24),
                t("Identifier", "baz", 26),
                t("AssignOp", "=", 30),
                t("LeftCurlyBrace", "{", 32),
                t("Identifier", "key", 34),
                t("AssignOp", "=", 38),
                t("DoubleQuote", '"', 40),
                t("Text", "value", 41),
                t("DoubleQuote", '"', 46),
                t("RightCurlyBrace", "}", 48),
                t("RightCurlyBrace", "}", 50),
                t("RightCurlyBrace", "}", 51),
                t("TripleQuote", '"""', 52),
                t("RightCurlyBrace", "}", 56),
                t("RightCurlyBrace", "}", 58),
                t("RightCurlyBrace", "}", 59),
                t("DoubleQuote", '"', 60),
                t("EOF", "", 61),
            ]);
        });

        test("tokenizes deeply nested blocks inside embedded values", () => {
            expectTokens('"${{ foo = { bar = { baz = { key = "value" } } } }}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("LeftCurlyBrace", "{", 3),
                t("Identifier", "foo", 5),
                t("AssignOp", "=", 9),
                t("LeftCurlyBrace", "{", 11),
                t("Identifier", "bar", 13),
                t("AssignOp", "=", 17),
                t("LeftCurlyBrace", "{", 19),
                t("Identifier", "baz", 21),
                t("AssignOp", "=", 25),
                t("LeftCurlyBrace", "{", 27),
                t("Identifier", "key", 29),
                t("AssignOp", "=", 33),
                t("DoubleQuote", '"', 35),
                t("Text", "value", 36),
                t("DoubleQuote", '"', 41),
                t("RightCurlyBrace", "}", 43),
                t("RightCurlyBrace", "}", 45),
                t("RightCurlyBrace", "}", 47),
                t("RightCurlyBrace", "}", 49),
                t("RightCurlyBrace", "}", 50),
                t("DoubleQuote", '"', 51),
                t("EOF", "", 52),
            ]);
        });

        test("tokenizes deeply nested arrays inside embedded values", () => {
            expectTokens('"${["foo", ["bar",], ["baz", [null]]]}"', [
                t("DoubleQuote", '"', 0),
                t("DollarLeftCurlyBrace", "${", 1),
                t("LeftSquareBracket", "[", 3),
                t("DoubleQuote", '"', 4),
                t("Text", "foo", 5),
                t("DoubleQuote", '"', 8),
                t("Comma", ",", 9),
                t("LeftSquareBracket", "[", 11),
                t("DoubleQuote", '"', 12),
                t("Text", "bar", 13),
                t("DoubleQuote", '"', 16),
                t("Comma", ",", 17),
                t("RightSquareBracket", "]", 18),
                t("Comma", ",", 19),
                t("LeftSquareBracket", "[", 21),
                t("DoubleQuote", '"', 22),
                t("Text", "baz", 23),
                t("DoubleQuote", '"', 26),
                t("Comma", ",", 27),
                t("LeftSquareBracket", "[", 29),
                t("Null", "null", 30),
                t("RightSquareBracket", "]", 34),
                t("RightSquareBracket", "]", 35),
                t("RightSquareBracket", "]", 36),
                t("RightCurlyBrace", "}", 37),
                t("DoubleQuote", '"', 38),
                t("EOF", "", 39),
            ]);
        });
    });
});

describe("Raw strings", () => {
    test("tokenizes single-line raw strings without escapes or embedded values", () => {
        expectTokens(String.raw`'C:\Users\me'`, [
            t("SingleQuote", "'", 0),
            t("Text", String.raw`C:\Users\me`, 1),
            t("SingleQuote", "'", 12),
            t("EOF", "", 13),
        ]);
        expectTokens("'Hello, ${name}!'", [
            t("SingleQuote", "'", 0),
            t("Text", "Hello, ${name}!", 1),
            t("SingleQuote", "'", 16),
            t("EOF", "", 17),
        ]);
    });

    test("tokenizes multi-line raw strings with apostrophes and newlines", () => {
        expectTokens("'''It's a\nraw string'''", [
            t("TripleSingleQuote", "'''", 0),
            t("Text", "It's a\nraw string", 3),
            t("TripleSingleQuote", "'''", 20),
            t("EOF", "", 23),
        ]);
    });

    test("accepts CRLF as one newline inside multi-line raw strings", () => {
        expectTokens("'''line one\r\nline two'''", [
            t("TripleSingleQuote", "'''", 0),
            t("Text", "line one\r\nline two", 3),
            t("TripleSingleQuote", "'''", 21),
            t("EOF", "", 24),
        ]);
    });

    test("rejects control characters in raw strings", () => {
        expectTokens("'a\x01b'", [
            t("SingleQuote", "'", 0),
            t("Text", "a", 1),
            t("Illegal", "\x01", 2),
            t("Text", "b", 3),
            t("SingleQuote", "'", 4),
            t("EOF", "", 5),
        ]);
        expectTokens("'''a\x7Fb'''", [
            t("TripleSingleQuote", "'''", 0),
            t("Text", "a", 3),
            t("Illegal", "\x7F", 4),
            t("Text", "b", 5),
            t("TripleSingleQuote", "'''", 6),
            t("EOF", "", 9),
        ]);
    });
});

describe("Comments", () => {
    test("consumes all characters until end of line (LF)", () => {
        expectTokens("foo\n// comment \nbar", [
            t("Identifier", "foo", 0),
            t("Newline", "\n", 3),
            t("Comment", "// comment ", 4),
            t("Newline", "\n", 15),
            t("Identifier", "bar", 16),
            t("EOF", "", 19),
        ]);
    });

    test("consumes all characters until end of line (CRLF)", () => {
        expectTokens("foo\r\n// comment \r\nbar", [
            t("Identifier", "foo", 0),
            t("Newline", "\r\n", 3),
            t("Comment", "// comment ", 5),
            t("Newline", "\r\n", 16),
            t("Identifier", "bar", 18),
            t("EOF", "", 21),
        ]);
    });

    test("keeps a second comment delimiter inside the comment", () => {
        expectTokens("//comment //comment", [
            t("Comment", "//comment //comment", 0),
            t("EOF", "", 19),
        ]);
    });

    test("does not create separate semicolon token if it appears after the comment delimiter", () => {
        expectTokens("foo//comment;", [
            t("Identifier", "foo", 0),
            t("Comment", "//comment;", 3),
            t("EOF", "", 13),
        ]);
    });

    test("tokenizes other tokens when comment is inline", () => {
        expectTokens('foo = "bar"// this comment should not affect the key/val pair before it', [
            t("Identifier", "foo", 0),
            t("AssignOp", "=", 4),
            t("DoubleQuote", '"', 6),
            t("Text", "bar", 7),
            t("DoubleQuote", '"', 10),
            t("Comment", "// this comment should not affect the key/val pair before it", 11),
            t("EOF", "", 71),
        ]);
    });

    test("allows Unicode characters in comment text", () => {
        // JS offsets are UTF-16 code unit indexes, not UTF-8 byte offsets.
        // Recovery would keep a rejected character in the comment, so this must not recover.
        expectTokens(
            "// 日本語 你好 🌍",
            [t("Comment", "// 日本語 你好 🌍", 0), t("EOF", "", 12)],
            { recover: false },
        );
    });

    test("keeps disallowed control characters in the comment and reports each one", () => {
        const c0 = Array.from({ length: 32 }, (_, code) => code);
        const c1 = Array.from({ length: 32 }, (_, index) => 0x80 + index);
        // Tabs are allowed, and a line feed ends the comment.
        const codes = [...c0, 0x7f, ...c1].filter((code) => code !== 0x09 && code !== 0x0a);
        const input = `//\t${codes.map((code) => ` c${String.fromCodePoint(code)}`).join("")}`;
        const { tokens, diagnostics } = new Lexer(input, { recover: true }).tokenize();

        expect(tokens).toStrictEqual([t("Comment", input, 0), t("EOF", "", input.length)]);
        expect(diagnostics.map(({ loc }) => loc?.offset)).toStrictEqual(
            codes.map((_, index) => 5 + index * 3),
        );
    });

    test("throws on a disallowed control character without recovery", () => {
        expect(() => new Lexer("// a\x07b").tokenize()).toThrow(/in a comment/);
    });
});

describe("Blocks", () => {
    test("tokenizes blocks", () => {
        expectTokens('{ foo = "bar" }', [
            t("LeftCurlyBrace", "{", 0),
            t("Identifier", "foo", 2),
            t("AssignOp", "=", 6),
            t("DoubleQuote", '"', 8),
            t("Text", "bar", 9),
            t("DoubleQuote", '"', 12),
            t("RightCurlyBrace", "}", 14),
            t("EOF", "", 15),
        ]);
    });

    test("tokenizes semicolons and trailing semicolons", () => {
        expectTokens('{ foo = "bar"; bar = "baz"; }', [
            t("LeftCurlyBrace", "{", 0),
            t("Identifier", "foo", 2),
            t("AssignOp", "=", 6),
            t("DoubleQuote", '"', 8),
            t("Text", "bar", 9),
            t("DoubleQuote", '"', 12),
            t("Semicolon", ";", 13),
            t("Identifier", "bar", 15),
            t("AssignOp", "=", 19),
            t("DoubleQuote", '"', 21),
            t("Text", "baz", 22),
            t("DoubleQuote", '"', 25),
            t("Semicolon", ";", 26),
            t("RightCurlyBrace", "}", 28),
            t("EOF", "", 29),
        ]);
    });

    test("tokenizes nested blocks", () => {
        expectTokens('x = { foo = { bar = { baz = "value" } } }', [
            t("Identifier", "x", 0),
            t("AssignOp", "=", 2),
            t("LeftCurlyBrace", "{", 4),
            t("Identifier", "foo", 6),
            t("AssignOp", "=", 10),
            t("LeftCurlyBrace", "{", 12),
            t("Identifier", "bar", 14),
            t("AssignOp", "=", 18),
            t("LeftCurlyBrace", "{", 20),
            t("Identifier", "baz", 22),
            t("AssignOp", "=", 26),
            t("DoubleQuote", '"', 28),
            t("Text", "value", 29),
            t("DoubleQuote", '"', 34),
            t("RightCurlyBrace", "}", 36),
            t("RightCurlyBrace", "}", 38),
            t("RightCurlyBrace", "}", 40),
            t("EOF", "", 41),
        ]);
    });
});

describe("Arrays", () => {
    test("tokenizes arrays", () => {
        expectTokens("[1, true, null]", [
            t("LeftSquareBracket", "[", 0),
            t("Integer", "1", 1),
            t("Comma", ",", 2),
            t("Boolean", "true", 4),
            t("Comma", ",", 8),
            t("Null", "null", 10),
            t("RightSquareBracket", "]", 14),
            t("EOF", "", 15),
        ]);
    });

    test("tokenizes nested arrays", () => {
        expectTokens('[[[["first"], "second"], "third"], true, [false, ["inside", "nested"]]]', [
            t("LeftSquareBracket", "[", 0),
            t("LeftSquareBracket", "[", 1),
            t("LeftSquareBracket", "[", 2),
            t("LeftSquareBracket", "[", 3),
            t("DoubleQuote", '"', 4),
            t("Text", "first", 5),
            t("DoubleQuote", '"', 10),
            t("RightSquareBracket", "]", 11),
            t("Comma", ",", 12),
            t("DoubleQuote", '"', 14),
            t("Text", "second", 15),
            t("DoubleQuote", '"', 21),
            t("RightSquareBracket", "]", 22),
            t("Comma", ",", 23),
            t("DoubleQuote", '"', 25),
            t("Text", "third", 26),
            t("DoubleQuote", '"', 31),
            t("RightSquareBracket", "]", 32),
            t("Comma", ",", 33),
            t("Boolean", "true", 35),
            t("Comma", ",", 39),
            t("LeftSquareBracket", "[", 41),
            t("Boolean", "false", 42),
            t("Comma", ",", 47),
            t("LeftSquareBracket", "[", 49),
            t("DoubleQuote", '"', 50),
            t("Text", "inside", 51),
            t("DoubleQuote", '"', 57),
            t("Comma", ",", 58),
            t("DoubleQuote", '"', 60),
            t("Text", "nested", 61),
            t("DoubleQuote", '"', 67),
            t("RightSquareBracket", "]", 68),
            t("RightSquareBracket", "]", 69),
            t("RightSquareBracket", "]", 70),
            t("EOF", "", 71),
        ]);
    });
});

describe("Modifiers", () => {
    test("tokenizes modifier names separately from parentheses", () => {
        expectTokens("modifier()", [
            t("Identifier", "modifier", 0),
            t("LeftParen", "(", 8),
            t("RightParen", ")", 9),
            t("EOF", "", 10),
        ]);
    });

    test("tokenizes deeply nested modifiers", () => {
        expectTokens("mod1(mod2(mod3(false), true), null)", [
            t("Identifier", "mod1", 0),
            t("LeftParen", "(", 4),
            t("Identifier", "mod2", 5),
            t("LeftParen", "(", 9),
            t("Identifier", "mod3", 10),
            t("LeftParen", "(", 14),
            t("Boolean", "false", 15),
            t("RightParen", ")", 20),
            t("Comma", ",", 21),
            t("Boolean", "true", 23),
            t("RightParen", ")", 27),
            t("Comma", ",", 28),
            t("Null", "null", 30),
            t("RightParen", ")", 34),
            t("EOF", "", 35),
        ]);
    });

    test("tokenizes trailing commas inside parentheses", () => {
        expectTokens("modifier(123, false,)", [
            t("Identifier", "modifier", 0),
            t("LeftParen", "(", 8),
            t("Integer", "123", 9),
            t("Comma", ",", 12),
            t("Boolean", "false", 14),
            t("Comma", ",", 19),
            t("RightParen", ")", 20),
            t("EOF", "", 21),
        ]);
    });
});

describe("Resolvers", () => {
    test("tokenizes resolvers with branches that have no conditions as token stream", () => {
        expectTokens("(a | b)", [
            t("LeftParen", "(", 0),
            t("Identifier", "a", 1),
            t("Pipe", "|", 3),
            t("Identifier", "b", 5),
            t("RightParen", ")", 6),
            t("EOF", "", 7),
        ]);
    });

    test("tokenizes resolver with branches that have conditions as token stream", () => {
        expectTokens("(false => a | true => b)", [
            t("LeftParen", "(", 0),
            t("Boolean", "false", 1),
            t("Arrow", "=>", 7),
            t("Identifier", "a", 10),
            t("Pipe", "|", 12),
            t("Boolean", "true", 14),
            t("Arrow", "=>", 19),
            t("Identifier", "b", 22),
            t("RightParen", ")", 23),
            t("EOF", "", 24),
        ]);
    });

    test("tokenizes nested resolvers", () => {
        expectTokens("((true => (false => 123 | 321)) | (a | b))", [
            t("LeftParen", "(", 0),
            t("LeftParen", "(", 1),
            t("Boolean", "true", 2),
            t("Arrow", "=>", 7),
            t("LeftParen", "(", 10),
            t("Boolean", "false", 11),
            t("Arrow", "=>", 17),
            t("Integer", "123", 20),
            t("Pipe", "|", 24),
            t("Integer", "321", 26),
            t("RightParen", ")", 29),
            t("RightParen", ")", 30),
            t("Pipe", "|", 32),
            t("LeftParen", "(", 34),
            t("Identifier", "a", 35),
            t("Pipe", "|", 37),
            t("Identifier", "b", 39),
            t("RightParen", ")", 40),
            t("RightParen", ")", 41),
            t("EOF", "", 42),
        ]);
    });
});

describe("Directives", () => {
    test("tokenizes directive identifiers", () => {
        expectTokens("@directive", [t("Directive", "@directive", 0), t("EOF", "", 10)]);
    });

    test("tokenizes standalone `@` as illegal", () => {
        expectTokens("@", [t("Illegal", "@", 0), t("EOF", "", 1)]);
    });

    test("creates separate identifier and directive tokens based on the pos of the `@` even when whitespace is not used", () => {
        expectTokens("ident@directive", [
            t("Identifier", "ident", 0),
            t("Directive", "@directive", 5),
            t("EOF", "", 15),
        ]);
    });

    test("tokenizes directive arguments as a token stream", () => {
        expectTokens("@directive arg1 123 arg3 {enabled = true} [123, false]", [
            t("Directive", "@directive", 0),
            t("Identifier", "arg1", 11),
            t("Integer", "123", 16),
            t("Identifier", "arg3", 20),
            t("LeftCurlyBrace", "{", 25),
            t("Identifier", "enabled", 26),
            t("AssignOp", "=", 34),
            t("Boolean", "true", 36),
            t("RightCurlyBrace", "}", 40),
            t("LeftSquareBracket", "[", 42),
            t("Integer", "123", 43),
            t("Comma", ",", 46),
            t("Boolean", "false", 48),
            t("RightSquareBracket", "]", 53),
            t("EOF", "", 54),
        ]);
    });
});

describe("Spreads", () => {
    test("tokenizes two consecutive dots as separate Dot tokens", () => {
        expectTokens("..", [t("Dot", ".", 0), t("Dot", ".", 1), t("EOF", "", 2)]);
    });

    test("does not tokenize three dots separated by a space as a Spread token", () => {
        expectTokens(". . .", [
            t("Dot", ".", 0),
            t("Dot", ".", 2),
            t("Dot", ".", 4),
            t("EOF", "", 5),
        ]);
    });

    test("tokenizes spread syntax in arrays", () => {
        expectTokens("[...$var]", [
            t("LeftSquareBracket", "[", 0),
            t("Spread", "...", 1),
            t("Variable", "$var", 4),
            t("RightSquareBracket", "]", 8),
            t("EOF", "", 9),
        ]);
    });
});

describe("Allowed characters", () => {
    // Every Unicode scalar value.
    const characters: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
        if (codePoint < 0xd800 || codePoint > 0xdfff) {
            characters.push(String.fromCodePoint(codePoint));
        }
    }

    // The rules as the spec words them, so they do not repeat the ranges in the lexer.
    const notInIdentifiers =
        /[\p{Cc}\p{White_Space}\p{Default_Ignorable_Code_Point}"#$'(),./:;<=>?@[\\\]`{|}]/u;
    const notInWords = /[\p{Cc}\p{White_Space}\p{Default_Ignorable_Code_Point}"$'(),;[\\\]`{|}]/u;
    const notInStrings = /[\p{Cc}"\\]/u;
    const notInRawSingle = /[\p{Cc}']/u;
    const notInComments = /[^\P{Cc}\t]/u;

    test("an identifier allows every character the spec does not exclude", () => {
        const name = characters.filter((char) => !notInIdentifiers.test(char)).join("");

        expectTokens(name, [t("Identifier", name, 0), t("EOF", "", name.length)]);
    });

    test("an identifier ends at every control, whitespace, and default ignorable character", () => {
        // Spaces, tabs and newlines separate tokens instead of being illegal.
        const rejected = characters.filter(
            (char) =>
                /[\p{Cc}\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(char) &&
                !" \t\n".includes(char),
        );
        /** @type {Token[]} */
        const expected = [];
        let offset = 0;

        for (const char of rejected) {
            expected.push(t("Identifier", "a", offset));
            offset += 1;
            expected.push(t("Illegal", char, offset));
            offset += char.length;
        }

        expected.push(t("EOF", "", offset));
        expectTokens(rejected.map((char) => `a${char}`).join(""), expected);
    });

    test("a word allows every character the spec does not exclude", () => {
        // Put `>` first so the `=` before it cannot form `=>` in the middle.
        const content = `>${characters
            .filter((char) => !notInWords.test(char) && char !== ">")
            .join("")}`;
        const lexer = new Lexer(content, { recover: false });

        expect(lexer.nextArgumentToken()).toStrictEqual(t("Word", content, 0));
        expect(lexer.nextToken()).toStrictEqual(t("EOF", "", content.length));
    });

    test("a word ends before =>", () => {
        const lexer = new Lexer("a=>b", { recover: false });

        expect(lexer.nextArgumentToken()).toStrictEqual(t("Word", "a", 0));
        expect(lexer.nextToken()).toStrictEqual(t("Arrow", "=>", 1));
        expect(lexer.nextToken()).toStrictEqual(t("Identifier", "b", 3));
    });

    test("a string allows every character except control characters, quotes and backslashes", () => {
        const content = characters.filter((char) => !notInStrings.test(char)).join("");

        expectTokens(`"${content}"`, [
            t("DoubleQuote", '"', 0),
            t("Text", content, 1),
            t("DoubleQuote", '"', content.length + 1),
            t("EOF", "", content.length + 2),
        ]);
    });

    test("a raw single-line string allows every character except control characters and apostrophes", () => {
        const content = characters.filter((char) => !notInRawSingle.test(char)).join("");

        expectTokens(`'${content}'`, [
            t("SingleQuote", "'", 0),
            t("Text", content, 1),
            t("SingleQuote", "'", content.length + 1),
            t("EOF", "", content.length + 2),
        ]);
    });

    test("a raw multi-line string allows every character except other control characters", () => {
        const content = characters
            .filter((char) => {
                if (char === "\t" || char === "\n") {
                    return true;
                }
                return !/\p{Cc}/u.test(char);
            })
            .join("");

        expectTokens(`'''${content}'''`, [
            t("TripleSingleQuote", "'''", 0),
            t("Text", content, 3),
            t("TripleSingleQuote", "'''", content.length + 3),
            t("EOF", "", content.length + 6),
        ]);
    });

    test("a comment allows every character except control characters", () => {
        const comment = `//${characters.filter((char) => !notInComments.test(char)).join("")}`;

        // Recovery would keep a rejected character in the comment, so this must not recover.
        expectTokens(comment, [t("Comment", comment, 0), t("EOF", "", comment.length)], {
            recover: false,
        });
    });
});

describe("Byte order marks", () => {
    test("skips one leading byte order mark", () => {
        expectTokens("\uFEFFhost", [t("Identifier", "host", 1), t("EOF", "", 5)]);
    });

    test("rejects a byte order mark outside strings and comments", () => {
        expectTokens("a=\uFEFF1", [
            t("Identifier", "a", 0),
            t("AssignOp", "=", 1),
            t("Illegal", "\uFEFF", 2),
            t("Integer", "1", 3),
            t("EOF", "", 4),
        ]);
    });

    test("allows a byte order mark inside strings and comments", () => {
        expectTokens('"a\uFEFFb"', [
            t("DoubleQuote", '"', 0),
            t("Text", "a\uFEFFb", 1),
            t("DoubleQuote", '"', 4),
            t("EOF", "", 5),
        ]);
        expectTokens("// a\uFEFFb", [t("Comment", "// a\uFEFFb", 0), t("EOF", "", 6)]);
    });
});

describe("Lexer options", () => {
    test("throws on an illegal token by default", () => {
        expect(() => new Lexer("\x00").tokenize()).toThrow(/Unexpected character/);
        expect(() => new Lexer("\x00").nextToken()).toThrow(/Unexpected character/);
    });

    test("throws on the illegal token after earlier tokens have been returned via nextToken", () => {
        const lexer = new Lexer("ident \x00");

        expect(lexer.nextToken()).toStrictEqual(t("Identifier", "ident", 0));
        expect(() => lexer.nextToken()).toThrow(/Unexpected character/);
    });

    test("collects illegal tokens when recover is true even when using nextToken", () => {
        const lexer = new Lexer("\x00", { recover: true });

        expect(lexer.nextToken()).toStrictEqual(t("Illegal", "\x00", 0));
        expect(lexer.nextToken()).toStrictEqual(t("EOF", "", 1));
    });
});

describe("Lexer diagnostics", () => {
    test("throws a BconfError with structured location and filename", () => {
        const lexer = new Lexer("\x00", { filename: "main.bconf" });

        const error = getThrown(() => lexer.nextToken());
        expect(error.code).toBe("syntax.unexpected");
        expect(error.loc).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(error.reason).toBe("Unexpected character `\\u0000`");
        expect(error.filename).toBe("main.bconf");
    });

    test("collects diagnostics without throwing", () => {
        const { diagnostics } = new Lexer("ident \x01", {
            recover: true,
            filename: "main.bconf",
        }).tokenize();

        expect(diagnostics.length).toBe(1);
        expect(diagnostics[0]?.code).toBe("syntax.unexpected");
        expect(diagnostics[0]?.reason).toBe("Unexpected character `\\u0001`");
        expect(diagnostics[0]?.filename).toBe("main.bconf");
        expect(diagnostics[0]?.loc).toStrictEqual({ offset: 6, row: 1, col: 7 });
    });

    test("keeps diagnostics readable after tokenize", () => {
        const lexer = new Lexer("ident \x01", { recover: true });
        const { diagnostics } = lexer.tokenize();

        expect(diagnostics).toStrictEqual(lexer.diagnostics);
        expect(lexer.diagnostics.length).toBe(1);

        lexer.diagnostics.length = 0;
        expect(lexer.diagnostics.length).toBe(1);
    });

    test("collects diagnostics while iterating with nextToken", () => {
        const lexer = new Lexer('value = "a\x01b"', { recover: true });
        const tokens: Token[] = [];

        while (true) {
            const token = lexer.nextToken();
            tokens.push(token);
            if (token.type === "EOF") {
                break;
            }
        }

        expect(tokens).toStrictEqual([
            t("Identifier", "value", 0),
            t("AssignOp", "=", 6),
            t("DoubleQuote", '"', 8),
            t("Text", "a", 9),
            t("Illegal", "\x01", 10),
            t("Text", "b", 11),
            t("DoubleQuote", '"', 12),
            t("EOF", "", 13),
        ]);
        expect(lexer.diagnostics.length).toBe(1);
        expect(lexer.diagnostics[0]?.code).toBe("syntax.unexpected");
        expect(lexer.diagnostics[0]?.reason).toBe("Unexpected character `\\u0001` in a string");
    });

    test("distinguishes string and comment contexts", () => {
        const { diagnostics: stringDiagnostics } = new Lexer('"a\x01b"', {
            recover: true,
        }).tokenize();
        const { diagnostics: commentDiagnostics } = new Lexer("// a\x7Fb", {
            recover: true,
        }).tokenize();

        const stringDiagnostic = stringDiagnostics[0];
        const commentDiagnostic = commentDiagnostics[0];

        expect(stringDiagnostic?.code).toBe("syntax.unexpected");
        expect(stringDiagnostic?.reason).toBe("Unexpected character `\\u0001` in a string");
        expect(commentDiagnostic?.code).toBe("syntax.unexpected");
        expect(commentDiagnostic?.reason).toBe("Unexpected character `\\u007f` in a comment");
    });

    test("uses syntax.unexpected for invalid sigils", () => {
        const { diagnostics: variableDiagnostics } = new Lexer("$", { recover: true }).tokenize();
        const { diagnostics: directiveDiagnostics } = new Lexer("@", {
            recover: true,
        }).tokenize();

        const variableDiagnostic = variableDiagnostics[0];
        const directiveDiagnostic = directiveDiagnostics[0];

        expect(variableDiagnostic?.code).toBe("syntax.unexpected");
        expect(variableDiagnostic?.reason).toBe("Expected a name after `$`");
        expect(directiveDiagnostic?.code).toBe("syntax.unexpected");
        expect(directiveDiagnostic?.reason).toBe("Expected a name after `@`");
    });
});
