import { describe, expect, test } from "vitest";
import { BconfError, type Diagnostic } from "../diagnostics/index.js";
import { Lexer } from "./lexer.js";
import type { LexerOpts, Token, TokenType } from "./types.d.ts";

function getThrown(run: () => unknown): BconfError {
    try {
        run();
    } catch (error) {
        expect(error).toBeInstanceOf(BconfError);
        return error as BconfError;
    }

    throw new Error("Expected the callback to throw");
}

type ExpectedToken = {
    type: TokenType;
    literal: string;
    offset: number;
};

function t(type: TokenType, literal: string, offset: number): ExpectedToken {
    return { type, literal, offset };
}

function assertTokens(actual: Token[] | { tokens: Token[] }, expected: ExpectedToken[]): void {
    const tokens = Array.isArray(actual) ? actual : actual.tokens;
    expect(tokens.length, `expected ${expected.length} token(s), got ${tokens.length}`).toBe(
        expected.length,
    );

    expected.forEach((want, i) => {
        const got = tokens[i];
        const tokenNum = i + 1;

        expect(got, `missing token #${tokenNum}`).toBeDefined();
        expect(got!.type, `mismatch between token #${tokenNum} type`).toBe(want.type);
        expect(got!.literal, `mismatch between token #${tokenNum} literal`).toBe(want.literal);
        expect(got!.offset, `mismatch between token #${tokenNum} offset`).toBe(want.offset);
    });
}

function expectTokens(
    input: string,
    expected: ExpectedToken[],
    opts: LexerOpts = { recover: true },
): void {
    assertTokens(new Lexer(input, opts).tokenize(), expected);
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
        expectTokens("= << ?= . , { } [ ] ( ) ; ... | =>", [
            t("AssignOp", "=", 0),
            t("AppendOp", "<<", 2),
            t("ConditionalAssignmentOp", "?=", 5),
            t("Dot", ".", 8),
            t("Comma", ",", 10),
            t("LeftCurlyBrace", "{", 12),
            t("RightCurlyBrace", "}", 14),
            t("LeftSquareBracket", "[", 16),
            t("RightSquareBracket", "]", 18),
            t("LeftParen", "(", 20),
            t("RightParen", ")", 22),
            t("Semicolon", ";", 24),
            t("Spread", "...", 26),
            t("Pipe", "|", 30),
            t("Arrow", "=>", 32),
            t("EOF", "", 34),
        ]);
    });

    test("tokenizes single < as illegal", () => {
        expectTokens("<", [t("Illegal", "<", 0), t("EOF", "", 1)]);
    });

    test("tokenizes standalone ? as illegal", () => {
        expectTokens("?", [t("Illegal", "?", 0), t("EOF", "", 1)]);
    });

    test("tokenizes standalone @ as illegal", () => {
        expectTokens("@", [t("Illegal", "@", 0), t("EOF", "", 1)]);
    });

    test("tokenizes standalone $ as illegal", () => {
        expectTokens("$", [t("Illegal", "$", 0), t("EOF", "", 1)]);
    });

    test("tokenizes standalone $$ as illegal", () => {
        expectTokens("$$", [t("Illegal", "$$", 0), t("EOF", "", 2)]);
    });

    test("tokenizes single forward slash as illegal", () => {
        expectTokens("/", [t("Illegal", "/", 0), t("EOF", "", 1)]);
    });

    test("tokenizes standalone carriage return (CR) as illegal", () => {
        expectTokens("\r", [t("Illegal", "\r", 0), t("EOF", "", 1)]);
    });
});

describe("Identifiers", () => {
    test("correctly reads unicode characters", () => {
        // JS offsets are UTF-16 code unit indexes, not UTF-8 byte offsets.
        expectTokens("日本語 你好 🌍", [
            t("Identifier", "日本語", 0),
            t("Identifier", "你好", 4),
            t("Identifier", "🌍", 7),
            t("EOF", "", 9),
        ]);
    });

    test("reads identifiers until disallowed C0 control chars (excluding tab and newline)", () => {
        const codes = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
            0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d,
            0x1e, 0x1f,
        ];

        let input = "ident";
        let offset = 5;
        const expected = [t("Identifier", "ident", 0)];

        codes.forEach((code, i) => {
            const literal = String.fromCodePoint(code);
            const ident = `${i + 1}ident`;

            input += literal + ident;
            expected.push(t("Illegal", literal, offset));
            offset++;
            expected.push(t("Identifier", ident, offset));
            offset += ident.length;
        });

        expected.push(t("EOF", "", offset));
        expectTokens(input, expected);
    });

    test("reads identifiers until disallowed C1 control chars", () => {
        const codes = Array.from({ length: 32 }, (_, i) => 0x80 + i);

        let input = "ident";
        let offset = 5;
        const expected = [t("Identifier", "ident", 0)];

        codes.forEach((code, i) => {
            const literal = String.fromCodePoint(code);
            const ident = `${i + 1}ident`;

            input += literal + ident;
            expected.push(t("Illegal", literal, offset));
            offset++;
            expected.push(t("Identifier", ident, offset));
            offset += ident.length;
        });

        expected.push(t("EOF", "", offset));
        expectTokens(input, expected);
    });

    test("reads identifier until disallowed DEL control char", () => {
        expectTokens("ident\x7F1ident", [
            t("Identifier", "ident", 0),
            t("Illegal", "\x7F", 5),
            t("Identifier", "1ident", 6),
            t("EOF", "", 12),
        ]);
    });

    test("reads identifier until excluded or reserved characters", () => {
        expectTokens(
            "ident1$  ident2'  ident3(  ident4)  ident5,  ident6. ident7/  ident8;  ident9<  ident10=  ident11>  ident12?  ident13@  ident14[  ident15]  ident16`  ident17{  ident18|  ident19} ident20\"",
            [
                t("Identifier", "ident1", 0),
                // Illegal since `$` is not a valid variable token on its own
                t("Illegal", "$", 6),
                t("Identifier", "ident2", 9),
                t("Illegal", "'", 15),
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

    test("rejects Unicode whitespace between identifiers", () => {
        for (const whitespace of [
            "\u0085",
            "\u00a0",
            "\u1680",
            "\u2000",
            "\u200a",
            "\u2028",
            "\u2029",
            "\u202f",
            "\u205f",
            "\u3000",
        ]) {
            expectTokens(`a${whitespace}b`, [
                t("Identifier", "a", 0),
                t("Illegal", whitespace, 1),
                t("Identifier", "b", 2),
                t("EOF", "", 3),
            ]);
        }

        // Zero-width characters do not have the White_Space property.
        expectTokens("a\u200bb", [t("Identifier", "a\u200bb", 0), t("EOF", "", 3)]);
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

    test("should use newlines as a separator between identifiers", () => {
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

    test("correctly tokenizes long identifiers", () => {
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

describe("Directives", () => {
    test("tokenizes directive identifiers correctly", () => {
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

describe("Variables", () => {
    test("tokenizes mutable variable identifiers correctly", () => {
        expectTokens("$var", [t("Variable", "$var", 0), t("EOF", "", 4)]);
    });

    test("tokenizes standalone `$` as illegal", () => {
        expectTokens("$", [t("Illegal", "$", 0), t("EOF", "", 1)]);
    });

    test("tokenizes constant variable identifiers correctly", () => {
        expectTokens("$$const", [t("Variable", "$$const", 0), t("EOF", "", 7)]);
    });

    test("tokenizes standalone `$$` as illegal", () => {
        expectTokens("$$", [t("Illegal", "$$", 0), t("EOF", "", 2)]);
    });

    test("creates separate identifier and mutable variable tokens based on the pos of the `$` even when whitespace is not used", () => {
        expectTokens("ident$var", [
            t("Identifier", "ident", 0),
            t("Variable", "$var", 5),
            t("EOF", "", 9),
        ]);
    });

    test("creates separate identifier and constant variable tokens based on the pos of the `$$` even when whitespace is not used", () => {
        expectTokens("ident$$const", [
            t("Identifier", "ident", 0),
            t("Variable", "$$const", 5),
            t("EOF", "", 12),
        ]);
    });

    test("tokenizes first few `$` as illegal if more than 2 `$` prefix a variable identifier", () => {
        expectTokens("$$$var", [t("Illegal", "$$", 0), t("Variable", "$var", 2), t("EOF", "", 6)]);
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

    test("tokenizes nested resolvers correctly", () => {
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

    test("tokenizes resolvers inside embedded value", () => {
        expectTokens('"${(false => a | true => b | c)}"', [
            t("DoubleQuote", '"', 0),
            t("DollarLeftCurlyBrace", "${", 1),
            t("LeftParen", "(", 3),
            t("Boolean", "false", 4),
            t("Arrow", "=>", 10),
            t("Identifier", "a", 13),
            t("Pipe", "|", 15),
            t("Boolean", "true", 17),
            t("Arrow", "=>", 22),
            t("Identifier", "b", 25),
            t("Pipe", "|", 27),
            t("Identifier", "c", 29),
            t("RightParen", ")", 30),
            t("RightCurlyBrace", "}", 31),
            t("DoubleQuote", '"', 32),
            t("EOF", "", 33),
        ]);
    });

    test("tokenizes resolvers inside modifiers", () => {
        expectTokens("modifier((false => a | true => b | c))", [
            t("Identifier", "modifier", 0),
            t("LeftParen", "(", 8),
            t("LeftParen", "(", 9),
            t("Boolean", "false", 10),
            t("Arrow", "=>", 16),
            t("Identifier", "a", 19),
            t("Pipe", "|", 21),
            t("Boolean", "true", 23),
            t("Arrow", "=>", 28),
            t("Identifier", "b", 31),
            t("Pipe", "|", 33),
            t("Identifier", "c", 35),
            t("RightParen", ")", 36),
            t("RightParen", ")", 37),
            t("EOF", "", 38),
        ]);
    });

    test("tokenizes resolvers next to spread operator", () => {
        expectTokens("...(false => [] | true => [true] | [false])", [
            t("Spread", "...", 0),
            t("LeftParen", "(", 3),
            t("Boolean", "false", 4),
            t("Arrow", "=>", 10),
            t("LeftSquareBracket", "[", 13),
            t("RightSquareBracket", "]", 14),
            t("Pipe", "|", 16),
            t("Boolean", "true", 18),
            t("Arrow", "=>", 23),
            t("LeftSquareBracket", "[", 26),
            t("Boolean", "true", 27),
            t("RightSquareBracket", "]", 31),
            t("Pipe", "|", 33),
            t("LeftSquareBracket", "[", 35),
            t("Boolean", "false", 36),
            t("RightSquareBracket", "]", 41),
            t("RightParen", ")", 42),
            t("EOF", "", 43),
        ]);
    });

    test("tokenizes resolvers inside arrays", () => {
        expectTokens("[null, (false => 321 | true => 123 | 456)]", [
            t("LeftSquareBracket", "[", 0),
            t("Null", "null", 1),
            t("Comma", ",", 5),
            t("LeftParen", "(", 7),
            t("Boolean", "false", 8),
            t("Arrow", "=>", 14),
            t("Integer", "321", 17),
            t("Pipe", "|", 21),
            t("Boolean", "true", 23),
            t("Arrow", "=>", 28),
            t("Integer", "123", 31),
            t("Pipe", "|", 35),
            t("Integer", "456", 37),
            t("RightParen", ")", 40),
            t("RightSquareBracket", "]", 41),
            t("EOF", "", 42),
        ]);
    });

    test("tokenizes resolvers inside blocks", () => {
        expectTokens("{ key = (false => 321 | true => 123 | 456) }", [
            t("LeftCurlyBrace", "{", 0),
            t("Identifier", "key", 2),
            t("AssignOp", "=", 6),
            t("LeftParen", "(", 8),
            t("Boolean", "false", 9),
            t("Arrow", "=>", 15),
            t("Integer", "321", 18),
            t("Pipe", "|", 22),
            t("Boolean", "true", 24),
            t("Arrow", "=>", 29),
            t("Integer", "123", 32),
            t("Pipe", "|", 36),
            t("Integer", "456", 38),
            t("RightParen", ")", 41),
            t("RightCurlyBrace", "}", 43),
            t("EOF", "", 44),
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

    test("tokenizes commas inside parentheses", () => {
        expectTokens("modifier(123, false)", [
            t("Identifier", "modifier", 0),
            t("LeftParen", "(", 8),
            t("Integer", "123", 9),
            t("Comma", ",", 12),
            t("Boolean", "false", 14),
            t("RightParen", ")", 19),
            t("EOF", "", 20),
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

    test("tokenizes modifiers inside resolvers", () => {
        expectTokens('(eq($var, 123) => "ok" | lt($var, 321))', [
            t("LeftParen", "(", 0),
            t("Identifier", "eq", 1),
            t("LeftParen", "(", 3),
            t("Variable", "$var", 4),
            t("Comma", ",", 8),
            t("Integer", "123", 10),
            t("RightParen", ")", 13),
            t("Arrow", "=>", 15),
            t("DoubleQuote", '"', 18),
            t("Text", "ok", 19),
            t("DoubleQuote", '"', 21),
            t("Pipe", "|", 23),
            t("Identifier", "lt", 25),
            t("LeftParen", "(", 27),
            t("Variable", "$var", 28),
            t("Comma", ",", 32),
            t("Integer", "321", 34),
            t("RightParen", ")", 37),
            t("RightParen", ")", 38),
            t("EOF", "", 39),
        ]);
    });

    test("tokenizes modifiers inside arrays", () => {
        expectTokens("[eq($var, 123), lt($var, 321), false]", [
            t("LeftSquareBracket", "[", 0),
            t("Identifier", "eq", 1),
            t("LeftParen", "(", 3),
            t("Variable", "$var", 4),
            t("Comma", ",", 8),
            t("Integer", "123", 10),
            t("RightParen", ")", 13),
            t("Comma", ",", 14),
            t("Identifier", "lt", 16),
            t("LeftParen", "(", 18),
            t("Variable", "$var", 19),
            t("Comma", ",", 23),
            t("Integer", "321", 25),
            t("RightParen", ")", 28),
            t("Comma", ",", 29),
            t("Boolean", "false", 31),
            t("RightSquareBracket", "]", 36),
            t("EOF", "", 37),
        ]);
    });

    test("tokenize modifiers inside blocks", () => {
        expectTokens("{ ok = eq($var, 123) }", [
            t("LeftCurlyBrace", "{", 0),
            t("Identifier", "ok", 2),
            t("AssignOp", "=", 5),
            t("Identifier", "eq", 7),
            t("LeftParen", "(", 9),
            t("Variable", "$var", 10),
            t("Comma", ",", 14),
            t("Integer", "123", 16),
            t("RightParen", ")", 19),
            t("RightCurlyBrace", "}", 21),
            t("EOF", "", 22),
        ]);
    });

    test("tokenize modifiers inside embedded values", () => {
        expectTokens('"${eq($var, { foo=123 })}"', [
            t("DoubleQuote", '"', 0),
            t("DollarLeftCurlyBrace", "${", 1),
            t("Identifier", "eq", 3),
            t("LeftParen", "(", 5),
            t("Variable", "$var", 6),
            t("Comma", ",", 10),
            t("LeftCurlyBrace", "{", 12),
            t("Identifier", "foo", 14),
            t("AssignOp", "=", 17),
            t("Integer", "123", 18),
            t("RightCurlyBrace", "}", 22),
            t("RightParen", ")", 23),
            t("RightCurlyBrace", "}", 24),
            t("DoubleQuote", '"', 25),
            t("EOF", "", 26),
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

    test("multiple inline comments are collected as a single comment", () => {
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

    test("should not tokenize comment when delimiter appears inside string content", () => {
        expectTokens('comment = "//comment inside string"', [
            t("Identifier", "comment", 0),
            t("AssignOp", "=", 8),
            t("DoubleQuote", '"', 10),
            t("Text", "//comment inside string", 11),
            t("DoubleQuote", '"', 34),
            t("EOF", "", 35),
        ]);
    });

    test("tokenizes other tokens correctly when comment is inline", () => {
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
        expectTokens("// 日本語 你好 🌍", [t("Comment", "// 日本語 你好 🌍", 0), t("EOF", "", 12)]);
    });

    test("keeps disallowed control characters in the comment and reports each one", () => {
        const c0 = Array.from({ length: 32 }, (_, code) => code);
        const c1 = Array.from({ length: 32 }, (_, index) => 0x80 + index);
        // Tabs are allowed, and a line feed ends the comment.
        const codes = [...c0, 0x7f, ...c1].filter((code) => code !== 0x09 && code !== 0x0a);
        const input = `//\t${codes.map((code) => ` c${String.fromCodePoint(code)}`).join("")}`;
        const { tokens, diagnostics } = new Lexer(input, { recover: true }).tokenize();

        assertTokens(tokens, [t("Comment", input, 0), t("EOF", "", input.length)]);
        expect(diagnostics.map(({ loc }) => loc?.offset)).toStrictEqual(
            codes.map((_, index) => 5 + index * 3),
        );
    });

    test("throws on a disallowed control character without recovery", () => {
        expect(() => new Lexer("// a\x07b").tokenize()).toThrow(/in a comment/);
    });
});

describe("Spreads", () => {
    test("should correctly tokenize three consecutive dots as SPREAD token", () => {
        expectTokens("...", [t("Spread", "...", 0), t("EOF", "", 3)]);
    });

    test("should tokenize two consecutive dots as separate DOT tokens", () => {
        expectTokens("..", [t("Dot", ".", 0), t("Dot", ".", 1), t("EOF", "", 2)]);
    });

    test("should not tokenize three dots separated by a space a a spread token", () => {
        expectTokens(". . .", [
            t("Dot", ".", 0),
            t("Dot", ".", 2),
            t("Dot", ".", 4),
            t("EOF", "", 5),
        ]);
    });

    test("should tokenize spread syntax in arrays", () => {
        expectTokens("[...$var]", [
            t("LeftSquareBracket", "[", 0),
            t("Spread", "...", 1),
            t("Variable", "$var", 4),
            t("RightSquareBracket", "]", 8),
            t("EOF", "", 9),
        ]);
    });

    test("should tokenize spread syntax in blocks", () => {
        expectTokens("{ ...$var }", [
            t("LeftCurlyBrace", "{", 0),
            t("Spread", "...", 2),
            t("Variable", "$var", 5),
            t("RightCurlyBrace", "}", 10),
            t("EOF", "", 11),
        ]);
    });
});

describe("Strings", () => {
    test("should tokenize single-line strings", () => {
        expectTokens('"hello"', [
            t("DoubleQuote", '"', 0),
            t("Text", "hello", 1),
            t("DoubleQuote", '"', 6),
            t("EOF", "", 7),
        ]);
    });

    test("should tokenize triple-quoted strings", () => {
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

    test("should always treat unescaped quotation marks as a delimiter for single-line strings", () => {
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

    test("should continue to tokenize unescaped closing quote as a DOUBLE_QUOTE token in multi-line strings", () => {
        expectTokens('"""unescaped " quotation"""', [
            t("TripleQuote", '"""', 0),
            t("Text", "unescaped ", 3),
            t("Illegal", '"', 13),
            t("Text", " quotation", 14),
            t("TripleQuote", '"""', 24),
            t("EOF", "", 27),
        ]);
    });

    test("should disallow all C0 control code characters in single-line strings", () => {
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

    test("should disallow all C0 control code characters excluding newline and tab in multi-line strings", () => {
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

    test("should disallow all C1 control code characters in single-line strings", () => {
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

    test("should disallow all C1 control code characters in multi-line strings", () => {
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

    test("should disallow DEL character in single line strings", () => {
        expectTokens('"\x7F"', [
            t("DoubleQuote", '"', 0),
            t("Illegal", "\x7F", 1),
            t("DoubleQuote", '"', 2),
            t("EOF", "", 3),
        ]);
    });

    test("should disallow DEL character in multi-line strings", () => {
        expectTokens('"""\x7F"""', [
            t("TripleQuote", '"""', 0),
            t("Illegal", "\x7F", 3),
            t("TripleQuote", '"""', 4),
            t("EOF", "", 7),
        ]);
    });

    test("should treat $ as part of the string content when not immediately followed by { for an embedded value", () => {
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

    test("should allow Unicode characters in strings", () => {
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
});

describe("Numbers", () => {
    test("should correctly tokenize integers", () => {
        expectTokens("1234", [t("Integer", "1234", 0), t("EOF", "", 4)]);
    });

    test("should correctly tokenize integers with negative prefix", () => {
        expectTokens("-42", [t("Integer", "-42", 0), t("EOF", "", 3)]);
    });

    test("should correctly tokenize integers with positive prefix", () => {
        expectTokens("+42", [t("Integer", "+42", 0), t("EOF", "", 3)]);
    });

    test("should correctly tokenize integers with underscores", () => {
        expectTokens("1_000_000", [t("Integer", "1_000_000", 0), t("EOF", "", 9)]);
    });

    test("leading underscores in integers should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("_1_000_000", [t("Identifier", "_1_000_000", 0), t("EOF", "", 10)]);
    });

    test("trailing underscores in integers should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("1_000_000_", [t("Identifier", "1_000_000_", 0), t("EOF", "", 10)]);
    });

    test("consecutive underscores in integers should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("1___000_000", [t("Identifier", "1___000_000", 0), t("EOF", "", 11)]);
    });

    test("should correctly split and tokenize floats with decimal points", () => {
        expectTokens("123.4", [
            t("Integer", "123", 0),
            t("Dot", ".", 3),
            t("Integer", "4", 4),
            t("EOF", "", 5),
        ]);
    });

    test("should correctly tokenize floats with an exponent", () => {
        expectTokens("1e2", [t("Float", "1e2", 0), t("EOF", "", 3)]);
    });

    test("allows leading zeros in an exponent but not in the integer part", () => {
        expectTokens("1e-07", [t("Float", "1e-07", 0), t("EOF", "", 5)]);
        expectTokens("1e0_0", [t("Float", "1e0_0", 0), t("EOF", "", 5)]);
        expectTokens("07e1", [t("Identifier", "07e1", 0), t("EOF", "", 4)]);
    });

    test("should correctly tokenize floats with an exponent using E", () => {
        expectTokens("1E2", [t("Float", "1E2", 0), t("EOF", "", 3)]);
    });

    test("leading underscores in floats with exponents should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("_123_123e4", [t("Identifier", "_123_123e4", 0), t("EOF", "", 10)]);
    });

    test("trailing underscores in floats with exponents should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("123_123e4_", [t("Identifier", "123_123e4_", 0), t("EOF", "", 10)]);
    });

    test("consecutive underscores in floats with exponents should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("1___123e123", [t("Identifier", "1___123e123", 0), t("EOF", "", 11)]);
    });

    test("should correctly tokenize floats with an exponent and underscores", () => {
        expectTokens("1_2_3e4_5", [t("Float", "1_2_3e4_5", 0), t("EOF", "", 9)]);
    });

    test("trailing or leading underscores for the exponent delimiter should be considered an IDENTIFIER", () => {
        expectTokens("123_e_45", [t("Identifier", "123_e_45", 0), t("EOF", "", 8)]);
    });

    test("should correctly split and tokenize floats with decimal points and an exponent", () => {
        expectTokens("123.4e5", [
            t("Integer", "123", 0),
            t("Dot", ".", 3),
            t("Float", "4e5", 4),
            t("EOF", "", 7),
        ]);
    });

    test("numbers inside strings should always be string content and never INTEGER or FLOAT", () => {
        expectTokens('"123 +123 -123 123.1 123e1 123e-1 123_123"', [
            t("DoubleQuote", '"', 0),
            t("Text", "123 +123 -123 123.1 123e1 123e-1 123_123", 1),
            t("DoubleQuote", '"', 41),
            t("EOF", "", 42),
        ]);
    });
});

describe("Booleans", () => {
    test("should correctly tokenize `true` literal", () => {
        expectTokens("true", [t("Boolean", "true", 0), t("EOF", "", 4)]);
    });

    test("is case sensitive for `true` literal", () => {
        expectTokens("true TRUE", [
            t("Boolean", "true", 0),
            t("Identifier", "TRUE", 5),
            t("EOF", "", 9),
        ]);
    });

    test("should correctly tokenize `false` literal", () => {
        expectTokens("false", [t("Boolean", "false", 0), t("EOF", "", 5)]);
    });

    test("is case sensitive for `false` literal", () => {
        expectTokens("false FALSE", [
            t("Boolean", "false", 0),
            t("Identifier", "FALSE", 6),
            t("EOF", "", 11),
        ]);
    });
});

describe("Null", () => {
    test("should correctly tokenize `null` literal", () => {
        expectTokens("null", [t("Null", "null", 0), t("EOF", "", 4)]);
    });

    test("is case sensitive for `null` literal", () => {
        expectTokens("null NULL", [
            t("Null", "null", 0),
            t("Identifier", "NULL", 5),
            t("EOF", "", 9),
        ]);
    });
});

describe("Escape sequences", () => {
    test("should tokenize control char escape sequences", () => {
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

    test("should tokenize escaped quotes", () => {
        expectTokens(String.raw`"\""`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", '\\"', 1),
            t("DoubleQuote", '"', 3),
            t("EOF", "", 4),
        ]);
    });

    test("should tokenize escaped dollar sign", () => {
        expectTokens(String.raw`"\$"`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", "\\$", 1),
            t("DoubleQuote", '"', 3),
            t("EOF", "", 4),
        ]);
    });

    test("should tokenize escaped backslash", () => {
        expectTokens(String.raw`"\\"`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", "\\\\", 1),
            t("DoubleQuote", '"', 3),
            t("EOF", "", 4),
        ]);
    });

    test("should tokenize unicode short escape", () => {
        expectTokens(String.raw`"\u0041"`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", "\\u0041", 1),
            t("DoubleQuote", '"', 7),
            t("EOF", "", 8),
        ]);
    });

    test("should tokenize unicode long escape", () => {
        expectTokens(String.raw`"\U00000041"`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", "\\U00000041", 1),
            t("DoubleQuote", '"', 11),
            t("EOF", "", 12),
        ]);
    });

    test("should consume 4 hex-chars for short unicode escape sequence", () => {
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

    test("should consume 8 hex-chars for long unicode escape sequence", () => {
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

    test("should tokenize unknown escape sequences", () => {
        expectTokens(String.raw`"\q"`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", "\\q", 1),
            t("DoubleQuote", '"', 3),
            t("EOF", "", 4),
        ]);
    });

    test("should not greedily consume other characters for unknown escape sequences", () => {
        expectTokens(String.raw`"\q other chars"`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", "\\q", 1),
            t("Text", " other chars", 3),
            t("DoubleQuote", '"', 15),
            t("EOF", "", 16),
        ]);
    });

    test("should split string content around escape sequences", () => {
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
    test("should tokenize identifiers in embedded values", () => {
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

    test("should tokenize numbers in embedded values", () => {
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

    test("should tokenize strings in embedded values", () => {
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

    test("should tokenize booleans in embedded values", () => {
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

    test("should tokenize null in embedded values", () => {
        expectTokens('"${null}"', [
            t("DoubleQuote", '"', 0),
            t("DollarLeftCurlyBrace", "${", 1),
            t("Null", "null", 3),
            t("RightCurlyBrace", "}", 7),
            t("DoubleQuote", '"', 8),
            t("EOF", "", 9),
        ]);
    });

    test("should tokenize blocks in embedded values", () => {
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

    test("should tokenize arrays in embedded values", () => {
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

    test("should tokenize spread expressions in embedded values", () => {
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

    test("should tokenize alternatives expressions in embedded values", () => {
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

    test("should tokenize modifiers in embedded values", () => {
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

    test("should tokenize variable keys in embedded values", () => {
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

    test("should tokenize nested embedded values", () => {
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

    test("should handle embedded values in multi-line strings", () => {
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

    test("should handle embedded values surrounded by string content", () => {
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

    test("should not treat ${ with an escaped dollar sign as an embedded value", () => {
        expectTokens(String.raw`"\${not_embedded}"`, [
            t("DoubleQuote", '"', 0),
            t("EscapeSequence", "\\$", 1),
            t("Text", "{not_embedded}", 3),
            t("DoubleQuote", '"', 17),
            t("EOF", "", 18),
        ]);
    });
});

describe("Complex scenarios", () => {
    test("should handle comment at end of line", () => {
        expectTokens('key = "value" // comment', [
            t("Identifier", "key", 0),
            t("AssignOp", "=", 4),
            t("DoubleQuote", '"', 6),
            t("Text", "value", 7),
            t("DoubleQuote", '"', 12),
            t("Comment", "// comment", 14),
            t("EOF", "", 24),
        ]);
    });

    test("should capture all characters as string content when missing closing quotes for single line strings", () => {
        expectTokens('"all string content { } [ ] = << < // $', [
            t("DoubleQuote", '"', 0),
            t("Text", "all string content { } [ ] = << < // $", 1),
            t("EOF", "", 39),
        ]);
    });

    test("should capture all characters as string content when missing closing triple quotes for multi line strings", () => {
        expectTokens('"""all string content { } [ ] = << < // $ " after quotation', [
            t("TripleQuote", '"""', 0),
            t("Text", "all string content { } [ ] = << < // $ ", 3),
            t("Illegal", '"', 42),
            t("Text", " after quotation", 43),
            t("EOF", "", 59),
        ]);
    });

    test("should attempt to tokenize all characters as their actual type instead of string content when the closing brace is missing for embedded values", () => {
        expectTokens('"string content ${{} [] = << , " technically inside another string', [
            t("DoubleQuote", '"', 0),
            t("Text", "string content ", 1),
            t("DollarLeftCurlyBrace", "${", 16),
            t("LeftCurlyBrace", "{", 18),
            t("RightCurlyBrace", "}", 19),
            t("LeftSquareBracket", "[", 21),
            t("RightSquareBracket", "]", 22),
            t("AssignOp", "=", 24),
            t("AppendOp", "<<", 26),
            t("Comma", ",", 29),
            t("DoubleQuote", '"', 31),
            t("Text", " technically inside another string", 32),
            t("EOF", "", 66),
        ]);
    });

    test("should correctly tokenize deeply nested embedded values and blocks", () => {
        expectTokens('"${{ foo { bar = """${{ baz { key = "value" } }}""" } }}"', [
            t("DoubleQuote", '"', 0),
            t("DollarLeftCurlyBrace", "${", 1),
            t("LeftCurlyBrace", "{", 3),
            t("Identifier", "foo", 5),
            t("LeftCurlyBrace", "{", 9),
            t("Identifier", "bar", 11),
            t("AssignOp", "=", 15),
            t("TripleQuote", '"""', 17),
            t("DollarLeftCurlyBrace", "${", 20),
            t("LeftCurlyBrace", "{", 22),
            t("Identifier", "baz", 24),
            t("LeftCurlyBrace", "{", 28),
            t("Identifier", "key", 30),
            t("AssignOp", "=", 34),
            t("DoubleQuote", '"', 36),
            t("Text", "value", 37),
            t("DoubleQuote", '"', 42),
            t("RightCurlyBrace", "}", 44),
            t("RightCurlyBrace", "}", 46),
            t("RightCurlyBrace", "}", 47),
            t("TripleQuote", '"""', 48),
            t("RightCurlyBrace", "}", 52),
            t("RightCurlyBrace", "}", 54),
            t("RightCurlyBrace", "}", 55),
            t("DoubleQuote", '"', 56),
            t("EOF", "", 57),
        ]);
    });
});

describe("Blocks", () => {
    test("should tokenize blocks", () => {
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

    test("should tokenize semi colons and trailing semi colons", () => {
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

    test("should tokenize nested blocks", () => {
        expectTokens('{ foo { bar { baz = "value" } } }', [
            t("LeftCurlyBrace", "{", 0),
            t("Identifier", "foo", 2),
            t("LeftCurlyBrace", "{", 6),
            t("Identifier", "bar", 8),
            t("LeftCurlyBrace", "{", 12),
            t("Identifier", "baz", 14),
            t("AssignOp", "=", 18),
            t("DoubleQuote", '"', 20),
            t("Text", "value", 21),
            t("DoubleQuote", '"', 26),
            t("RightCurlyBrace", "}", 28),
            t("RightCurlyBrace", "}", 30),
            t("RightCurlyBrace", "}", 32),
            t("EOF", "", 33),
        ]);
    });

    test("should correctly tokenize blocks inside modifiers", () => {
        expectTokens('modifier({ foo = "bar" })', [
            t("Identifier", "modifier", 0),
            t("LeftParen", "(", 8),
            t("LeftCurlyBrace", "{", 9),
            t("Identifier", "foo", 11),
            t("AssignOp", "=", 15),
            t("DoubleQuote", '"', 17),
            t("Text", "bar", 18),
            t("DoubleQuote", '"', 21),
            t("RightCurlyBrace", "}", 23),
            t("RightParen", ")", 24),
            t("EOF", "", 25),
        ]);
    });

    test("should correctly tokenize blocks inside alternatives", () => {
        expectTokens('({ foo = "bar" } | true)', [
            t("LeftParen", "(", 0),
            t("LeftCurlyBrace", "{", 1),
            t("Identifier", "foo", 3),
            t("AssignOp", "=", 7),
            t("DoubleQuote", '"', 9),
            t("Text", "bar", 10),
            t("DoubleQuote", '"', 13),
            t("RightCurlyBrace", "}", 15),
            t("Pipe", "|", 17),
            t("Boolean", "true", 19),
            t("RightParen", ")", 23),
            t("EOF", "", 24),
        ]);
    });

    test("should correctly tokenize blocks inside embedded values", () => {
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

    test("should correctly tokenize deeply nested blocks inside embedded values", () => {
        expectTokens('"${{ foo { bar { baz { key = "value" } } } }}"', [
            t("DoubleQuote", '"', 0),
            t("DollarLeftCurlyBrace", "${", 1),
            t("LeftCurlyBrace", "{", 3),
            t("Identifier", "foo", 5),
            t("LeftCurlyBrace", "{", 9),
            t("Identifier", "bar", 11),
            t("LeftCurlyBrace", "{", 15),
            t("Identifier", "baz", 17),
            t("LeftCurlyBrace", "{", 21),
            t("Identifier", "key", 23),
            t("AssignOp", "=", 27),
            t("DoubleQuote", '"', 29),
            t("Text", "value", 30),
            t("DoubleQuote", '"', 35),
            t("RightCurlyBrace", "}", 37),
            t("RightCurlyBrace", "}", 39),
            t("RightCurlyBrace", "}", 41),
            t("RightCurlyBrace", "}", 43),
            t("RightCurlyBrace", "}", 44),
            t("DoubleQuote", '"', 45),
            t("EOF", "", 46),
        ]);
    });
});

describe("Arrays", () => {
    test("should tokenize arrays", () => {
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

    test("should tokenize nested arrays", () => {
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

    test("should tokenize trailing commas", () => {
        expectTokens('["value",]', [
            t("LeftSquareBracket", "[", 0),
            t("DoubleQuote", '"', 1),
            t("Text", "value", 2),
            t("DoubleQuote", '"', 7),
            t("Comma", ",", 8),
            t("RightSquareBracket", "]", 9),
            t("EOF", "", 10),
        ]);
    });

    test("should correctly tokenize arrays inside modifiers", () => {
        expectTokens('modifier(["foo", "bar"])', [
            t("Identifier", "modifier", 0),
            t("LeftParen", "(", 8),
            t("LeftSquareBracket", "[", 9),
            t("DoubleQuote", '"', 10),
            t("Text", "foo", 11),
            t("DoubleQuote", '"', 14),
            t("Comma", ",", 15),
            t("DoubleQuote", '"', 17),
            t("Text", "bar", 18),
            t("DoubleQuote", '"', 21),
            t("RightSquareBracket", "]", 22),
            t("RightParen", ")", 23),
            t("EOF", "", 24),
        ]);
    });

    test("should correctly tokenize arrays inside alternatives", () => {
        expectTokens('(["foo", "bar"] | true)', [
            t("LeftParen", "(", 0),
            t("LeftSquareBracket", "[", 1),
            t("DoubleQuote", '"', 2),
            t("Text", "foo", 3),
            t("DoubleQuote", '"', 6),
            t("Comma", ",", 7),
            t("DoubleQuote", '"', 9),
            t("Text", "bar", 10),
            t("DoubleQuote", '"', 13),
            t("RightSquareBracket", "]", 14),
            t("Pipe", "|", 16),
            t("Boolean", "true", 18),
            t("RightParen", ")", 22),
            t("EOF", "", 23),
        ]);
    });

    test("should correctly tokenize arrays inside embedded values", () => {
        expectTokens('"${["foo"]}"', [
            t("DoubleQuote", '"', 0),
            t("DollarLeftCurlyBrace", "${", 1),
            t("LeftSquareBracket", "[", 3),
            t("DoubleQuote", '"', 4),
            t("Text", "foo", 5),
            t("DoubleQuote", '"', 8),
            t("RightSquareBracket", "]", 9),
            t("RightCurlyBrace", "}", 10),
            t("DoubleQuote", '"', 11),
            t("EOF", "", 12),
        ]);
    });

    test("should correctly tokenize deeply nested arrays inside embedded values", () => {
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

describe("Position tracking", () => {
    test("should track row and column for single line", () => {
        expectTokens("abc = 123", [
            t("Identifier", "abc", 0),
            t("AssignOp", "=", 4),
            t("Integer", "123", 6),
            t("EOF", "", 9),
        ]);
    });

    test("should track row across newlines", () => {
        expectTokens("line1\nline2", [
            t("Identifier", "line1", 0),
            t("Newline", "\n", 5),
            t("Identifier", "line2", 6),
            t("EOF", "", 11),
        ]);
    });

    test("should reset column after newline", () => {
        expectTokens("abc\ndef", [
            t("Identifier", "abc", 0),
            t("Newline", "\n", 3),
            t("Identifier", "def", 4),
            t("EOF", "", 7),
        ]);
    });

    test("should handle CRLF properly in position tracking", () => {
        expectTokens("line1\r\nline2", [
            t("Identifier", "line1", 0),
            t("Newline", "\r\n", 5),
            t("Identifier", "line2", 7),
            t("EOF", "", 12),
        ]);
    });
});

describe("Edge cases", () => {
    test("should handle empty input", () => {
        expectTokens("", [t("EOF", "", 0)]);
    });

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

    test("should handle only whitespace", () => {
        expectTokens("   \t   ", [t("EOF", "", 7)]);
    });

    test("should handle only comments", () => {
        expectTokens("// just a comment\n// and another comment", [
            t("Comment", "// just a comment", 0),
            t("Newline", "\n", 17),
            t("Comment", "// and another comment", 18),
            t("EOF", "", 40),
        ]);
    });
});

describe("Lexer options", () => {
    test("throws on an illegal token by default", () => {
        expect(() => new Lexer("\x00").tokenize()).toThrow(/Unexpected character/);
        expect(() => new Lexer("\x00").nextToken()).toThrow(/Unexpected character/);
    });

    test("collects illegal tokens when recover is true", () => {
        expectTokens("\x00", [t("Illegal", "\x00", 0), t("EOF", "", 1)], {
            recover: true,
        });
    });

    test("throws on the illegal token after earlier tokens have been returned via nextToken", () => {
        const lexer = new Lexer("ident \x00");

        assertTokens([lexer.nextToken()], [t("Identifier", "ident", 0)]);
        expect(() => lexer.nextToken()).toThrow(/Unexpected character/);
    });

    test("collects illegal tokens when recover is true even when using nextToken", () => {
        const lexer = new Lexer("\x00", { recover: true });

        assertTokens(
            [lexer.nextToken(), lexer.nextToken()],
            [t("Illegal", "\x00", 0), t("EOF", "", 1)],
        );
    });
});

describe("Lexer diagnostics", () => {
    test("reports token offsets", () => {
        const { tokens } = new Lexer("a = 1").tokenize();

        expect(tokens[0]?.offset).toBe(0);
        expect(tokens[1]?.offset).toBe(2);
        expect(tokens[2]?.offset).toBe(4);
    });

    test("throws a BconfError with structured location and filename", () => {
        const lexer = new Lexer("\x00", { filename: "main.bconf" });

        const error = getThrown(() => lexer.nextToken());
        expect(error).toBeDefined();
        const failure = error as BconfError<"syntax.unexpected-character">;
        expect(failure).toBeInstanceOf(BconfError);
        expect(failure.code).toBe("syntax.unexpected-character");
        expect(failure.loc).toStrictEqual({ offset: 0, row: 1, col: 1 });
        expect(failure.params.character).toBe("\x00");
        expect(failure.filename).toBe("main.bconf");
    });

    test("collects diagnostics without throwing", () => {
        const { diagnostics } = new Lexer("ident \x01", {
            recover: true,
            filename: "main.bconf",
        }).tokenize();

        expect(diagnostics.length).toBe(1);
        expect(diagnostics[0]?.code).toBe("syntax.unexpected-character");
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

        expect(tokens.some((token) => token.type === "Illegal")).toBe(true);
        expect(lexer.diagnostics.length).toBe(1);
        expect(lexer.diagnostics[0]?.code).toBe("syntax.unexpected-character");
        expect(lexer.diagnostics[0]?.params).toStrictEqual({
            character: "\x01",
            context: "string",
        });
    });

    test("distinguishes string and comment contexts", () => {
        const { diagnostics: stringDiagnostics } = new Lexer('"a\x01b"', {
            recover: true,
        }).tokenize();
        const { diagnostics: commentDiagnostics } = new Lexer("// a\x7Fb", {
            recover: true,
        }).tokenize();

        const stringDiagnostic = stringDiagnostics[0] as
            | Diagnostic<"syntax.unexpected-character">
            | undefined;
        const commentDiagnostic = commentDiagnostics[0] as
            | Diagnostic<"syntax.unexpected-character">
            | undefined;

        expect(stringDiagnostic?.code).toBe("syntax.unexpected-character");
        expect(stringDiagnostic?.params.context).toBe("string");
        expect(commentDiagnostic?.code).toBe("syntax.unexpected-character");
        expect(commentDiagnostic?.params.context).toBe("comment");
    });

    test("uses syntax.missing-name for invalid sigils", () => {
        const { diagnostics: variableDiagnostics } = new Lexer("$", { recover: true }).tokenize();
        const { diagnostics: directiveDiagnostics } = new Lexer("@", {
            recover: true,
        }).tokenize();

        const variableDiagnostic = variableDiagnostics[0] as
            | Diagnostic<"syntax.missing-name">
            | undefined;
        const directiveDiagnostic = directiveDiagnostics[0] as
            | Diagnostic<"syntax.missing-name">
            | undefined;

        expect(variableDiagnostic?.code).toBe("syntax.missing-name");
        expect(variableDiagnostic?.params.sigil).toBe("$");
        expect(directiveDiagnostic?.code).toBe("syntax.missing-name");
        expect(directiveDiagnostic?.params.sigil).toBe("@");
    });
});
