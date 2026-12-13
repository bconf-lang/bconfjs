import { describe, expect, test } from "vitest";
import { BconfError, type Diagnostic } from "../diagnostics/index.js";
import { Lexer, TokenTypes } from "./lexer.js";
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
    opts: LexerOpts = { recover: true, comments: true },
): void {
    assertTokens(new Lexer(input, opts).tokenize(), expected);
}

describe("Basic tokens", () => {
    test("tokenizes EOF", () => {
        expectTokens("", [t(TokenTypes.EOF, "", 0)]);
    });

    test("tokenizes newlines (LF)", () => {
        expectTokens("\n", [t(TokenTypes.Newline, "\n", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("tokenizes newlines (CRLF)", () => {
        expectTokens("\r\n", [t(TokenTypes.Newline, "\r\n", 0), t(TokenTypes.EOF, "", 2)]);
    });

    test("tokenizes symbols and operators", () => {
        expectTokens("= << ?= . , { } [ ] ( ) ; ... | =>", [
            t(TokenTypes.AssignOp, "=", 0),
            t(TokenTypes.AppendOp, "<<", 2),
            t(TokenTypes.ConditionalAssignmentOp, "?=", 5),
            t(TokenTypes.Dot, ".", 8),
            t(TokenTypes.Comma, ",", 10),
            t(TokenTypes.LeftCurlyBrace, "{", 12),
            t(TokenTypes.RightCurlyBrace, "}", 14),
            t(TokenTypes.LeftSquareBracket, "[", 16),
            t(TokenTypes.RightSquareBracket, "]", 18),
            t(TokenTypes.LeftParen, "(", 20),
            t(TokenTypes.RightParen, ")", 22),
            t(TokenTypes.Semicolon, ";", 24),
            t(TokenTypes.Spread, "...", 26),
            t(TokenTypes.Pipe, "|", 30),
            t(TokenTypes.Arrow, "=>", 32),
            t(TokenTypes.EOF, "", 34),
        ]);
    });

    test("tokenizes single < as illegal", () => {
        expectTokens("<", [t(TokenTypes.Illegal, "<", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("tokenizes standalone ? as illegal", () => {
        expectTokens("?", [t(TokenTypes.Illegal, "?", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("tokenizes standalone @ as illegal", () => {
        expectTokens("@", [t(TokenTypes.Illegal, "@", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("tokenizes standalone $ as illegal", () => {
        expectTokens("$", [t(TokenTypes.Illegal, "$", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("tokenizes standalone $$ as illegal", () => {
        expectTokens("$$", [t(TokenTypes.Illegal, "$$", 0), t(TokenTypes.EOF, "", 2)]);
    });

    test("tokenizes single forward slash as illegal", () => {
        expectTokens("/", [t(TokenTypes.Illegal, "/", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("tokenizes standalone carriage return (CR) as illegal", () => {
        expectTokens("\r", [t(TokenTypes.Illegal, "\r", 0), t(TokenTypes.EOF, "", 1)]);
    });
});

describe("Identifiers", () => {
    test("correctly reads unicode characters", () => {
        // JS offsets are UTF-16 code unit indexes, not UTF-8 byte offsets.
        expectTokens("日本語 你好 🌍", [
            t(TokenTypes.Identifier, "日本語", 0),
            t(TokenTypes.Identifier, "你好", 4),
            t(TokenTypes.Identifier, "🌍", 7),
            t(TokenTypes.EOF, "", 9),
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
        const expected = [t(TokenTypes.Identifier, "ident", 0)];

        codes.forEach((code, i) => {
            const literal = String.fromCodePoint(code);
            const ident = `${i + 1}ident`;

            input += literal + ident;
            expected.push(t(TokenTypes.Illegal, literal, offset));
            offset++;
            expected.push(t(TokenTypes.Identifier, ident, offset));
            offset += ident.length;
        });

        expected.push(t(TokenTypes.EOF, "", offset));
        expectTokens(input, expected);
    });

    test("reads identifiers until disallowed C1 control chars", () => {
        const codes = Array.from({ length: 32 }, (_, i) => 0x80 + i);

        let input = "ident";
        let offset = 5;
        const expected = [t(TokenTypes.Identifier, "ident", 0)];

        codes.forEach((code, i) => {
            const literal = String.fromCodePoint(code);
            const ident = `${i + 1}ident`;

            input += literal + ident;
            expected.push(t(TokenTypes.Illegal, literal, offset));
            offset++;
            expected.push(t(TokenTypes.Identifier, ident, offset));
            offset += ident.length;
        });

        expected.push(t(TokenTypes.EOF, "", offset));
        expectTokens(input, expected);
    });

    test("reads identifier until disallowed DEL control char", () => {
        expectTokens("ident\x7F1ident", [
            t(TokenTypes.Identifier, "ident", 0),
            t(TokenTypes.Illegal, "\x7F", 5),
            t(TokenTypes.Identifier, "1ident", 6),
            t(TokenTypes.EOF, "", 12),
        ]);
    });

    test("reads identifier until excluded or reserved characters", () => {
        expectTokens(
            "ident1$  ident2'  ident3(  ident4)  ident5,  ident6. ident7/  ident8;  ident9<  ident10=  ident11>  ident12?  ident13@  ident14[  ident15]  ident16`  ident17{  ident18|  ident19} ident20\"",
            [
                t(TokenTypes.Identifier, "ident1", 0),
                // Illegal since `$` is not a valid variable token on its own
                t(TokenTypes.Illegal, "$", 6),
                t(TokenTypes.Identifier, "ident2", 9),
                t(TokenTypes.Illegal, "'", 15),
                t(TokenTypes.Identifier, "ident3", 18),
                t(TokenTypes.LeftParen, "(", 24),
                t(TokenTypes.Identifier, "ident4", 27),
                t(TokenTypes.RightParen, ")", 33),
                t(TokenTypes.Identifier, "ident5", 36),
                t(TokenTypes.Comma, ",", 42),
                t(TokenTypes.Identifier, "ident6", 45),
                t(TokenTypes.Dot, ".", 51),
                t(TokenTypes.Identifier, "ident7", 53),
                t(TokenTypes.Illegal, "/", 59),
                t(TokenTypes.Identifier, "ident8", 62),
                t(TokenTypes.Semicolon, ";", 68),
                t(TokenTypes.Identifier, "ident9", 71),
                t(TokenTypes.Illegal, "<", 77),
                t(TokenTypes.Identifier, "ident10", 80),
                t(TokenTypes.AssignOp, "=", 87),
                t(TokenTypes.Identifier, "ident11", 90),
                t(TokenTypes.Illegal, ">", 97),
                t(TokenTypes.Identifier, "ident12", 100),
                // Illegal since `?` cannot be standalone and must have an `=` after it
                t(TokenTypes.Illegal, "?", 107),
                t(TokenTypes.Identifier, "ident13", 110),
                // Illegal since `@` is not a valid directive token on its own
                t(TokenTypes.Illegal, "@", 117),
                t(TokenTypes.Identifier, "ident14", 120),
                t(TokenTypes.LeftSquareBracket, "[", 127),
                t(TokenTypes.Identifier, "ident15", 130),
                t(TokenTypes.RightSquareBracket, "]", 137),
                t(TokenTypes.Identifier, "ident16", 140),
                t(TokenTypes.Illegal, "`", 147),
                t(TokenTypes.Identifier, "ident17", 150),
                t(TokenTypes.LeftCurlyBrace, "{", 157),
                t(TokenTypes.Identifier, "ident18", 160),
                t(TokenTypes.Pipe, "|", 167),
                t(TokenTypes.Identifier, "ident19", 170),
                t(TokenTypes.RightCurlyBrace, "}", 177),
                t(TokenTypes.Identifier, "ident20", 179),
                t(TokenTypes.DoubleQuote, '"', 186),
                t(TokenTypes.EOF, "", 187),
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
                t(TokenTypes.Identifier, "a", 0),
                t(TokenTypes.Illegal, whitespace, 1),
                t(TokenTypes.Identifier, "b", 2),
                t(TokenTypes.EOF, "", 3),
            ]);
        }

        // Zero-width characters do not have the White_Space property.
        expectTokens("a\u200bb", [
            t(TokenTypes.Identifier, "a\u200bb", 0),
            t(TokenTypes.EOF, "", 3),
        ]);
    });

    test("consumes all whitespace (space and tab) as a separator between identifier tokens", () => {
        expectTokens("ident1 ident2             ident3        \t\t\t  ident4", [
            t(TokenTypes.Identifier, "ident1", 0),
            t(TokenTypes.Identifier, "ident2", 7),
            t(TokenTypes.Identifier, "ident3", 26),
            t(TokenTypes.Identifier, "ident4", 45),
            t(TokenTypes.EOF, "", 51),
        ]);
    });

    test("should use newlines as a separator between identifiers", () => {
        expectTokens(
            "ident1\nident2\n\n\n\n\n\n\n\n               \t\t\t\t         ident3\t\t      \n\n\n\nident4\n\n\n\n",
            [
                t(TokenTypes.Identifier, "ident1", 0),
                t(TokenTypes.Newline, "\n", 6),
                t(TokenTypes.Identifier, "ident2", 7),
                t(TokenTypes.Newline, "\n", 13),
                t(TokenTypes.Newline, "\n", 14),
                t(TokenTypes.Newline, "\n", 15),
                t(TokenTypes.Newline, "\n", 16),
                t(TokenTypes.Newline, "\n", 17),
                t(TokenTypes.Newline, "\n", 18),
                t(TokenTypes.Newline, "\n", 19),
                t(TokenTypes.Newline, "\n", 20),
                t(TokenTypes.Identifier, "ident3", 49),
                t(TokenTypes.Newline, "\n", 63),
                t(TokenTypes.Newline, "\n", 64),
                t(TokenTypes.Newline, "\n", 65),
                t(TokenTypes.Newline, "\n", 66),
                t(TokenTypes.Identifier, "ident4", 67),
                t(TokenTypes.Newline, "\n", 73),
                t(TokenTypes.Newline, "\n", 74),
                t(TokenTypes.Newline, "\n", 75),
                t(TokenTypes.Newline, "\n", 76),
                t(TokenTypes.EOF, "", 77),
            ],
        );
    });

    test("correctly tokenizes long identifiers", () => {
        const loremIdentifier =
            "Lorem_ipsum_dolor_sit_amet_consectetur_adipisicing_elit__Tenetur__quasi_excepturi_distinctio_nesciunt_voluptatibus_obcaecati_necessitatibus_ex_eveniet_aliquid_maxime_odit_iure_voluptatem_accusamus_commodi_debitis_sed_inventore_aspernatur_quae_";

        expectTokens(loremIdentifier, [
            t(TokenTypes.Identifier, loremIdentifier, 0),
            t(TokenTypes.EOF, "", 243),
        ]);
    });
});

describe("Keys", () => {
    test("tokenizes dotted keys as a token stream", () => {
        expectTokens("foo.bar.baz", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.Dot, ".", 3),
            t(TokenTypes.Identifier, "bar", 4),
            t(TokenTypes.Dot, ".", 7),
            t(TokenTypes.Identifier, "baz", 8),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("skips whitespace between dots and identifiers in a dotted key", () => {
        expectTokens("foo    \t.\t\t\t\t\tbar\t  .        baz", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.Dot, ".", 8),
            t(TokenTypes.Identifier, "bar", 14),
            t(TokenTypes.Dot, ".", 20),
            t(TokenTypes.Identifier, "baz", 29),
            t(TokenTypes.EOF, "", 32),
        ]);
    });

    test("tokenizes array index keys on identifiers as token stream", () => {
        expectTokens("foo[0] bar[0][1]", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.LeftSquareBracket, "[", 3),
            t(TokenTypes.Integer, "0", 4),
            t(TokenTypes.RightSquareBracket, "]", 5),
            t(TokenTypes.Identifier, "bar", 7),
            t(TokenTypes.LeftSquareBracket, "[", 10),
            t(TokenTypes.Integer, "0", 11),
            t(TokenTypes.RightSquareBracket, "]", 12),
            t(TokenTypes.LeftSquareBracket, "[", 13),
            t(TokenTypes.Integer, "1", 14),
            t(TokenTypes.RightSquareBracket, "]", 15),
            t(TokenTypes.EOF, "", 16),
        ]);
    });

    test("skips whitespace between identifiers brackets, integers and identifiers for array indexes", () => {
        expectTokens("foo   [\t\t 0    \t] bar[0\t\t\t\t  ]   [   \t\t1  ]", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.LeftSquareBracket, "[", 6),
            t(TokenTypes.Integer, "0", 10),
            t(TokenTypes.RightSquareBracket, "]", 16),
            t(TokenTypes.Identifier, "bar", 18),
            t(TokenTypes.LeftSquareBracket, "[", 21),
            t(TokenTypes.Integer, "0", 22),
            t(TokenTypes.RightSquareBracket, "]", 29),
            t(TokenTypes.LeftSquareBracket, "[", 33),
            t(TokenTypes.Integer, "1", 39),
            t(TokenTypes.RightSquareBracket, "]", 42),
            t(TokenTypes.EOF, "", 43),
        ]);
    });

    test("tokenizes integers in array indexes with prefixes", () => {
        expectTokens("foo[-1][+1]", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.LeftSquareBracket, "[", 3),
            t(TokenTypes.Integer, "-1", 4),
            t(TokenTypes.RightSquareBracket, "]", 6),
            t(TokenTypes.LeftSquareBracket, "[", 7),
            t(TokenTypes.Integer, "+1", 8),
            t(TokenTypes.RightSquareBracket, "]", 10),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("tokenizes dotted keys with array indexes as token stream", () => {
        expectTokens("foo.bar[0].baz[0][0].key", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.Dot, ".", 3),
            t(TokenTypes.Identifier, "bar", 4),
            t(TokenTypes.LeftSquareBracket, "[", 7),
            t(TokenTypes.Integer, "0", 8),
            t(TokenTypes.RightSquareBracket, "]", 9),
            t(TokenTypes.Dot, ".", 10),
            t(TokenTypes.Identifier, "baz", 11),
            t(TokenTypes.LeftSquareBracket, "[", 14),
            t(TokenTypes.Integer, "0", 15),
            t(TokenTypes.RightSquareBracket, "]", 16),
            t(TokenTypes.LeftSquareBracket, "[", 17),
            t(TokenTypes.Integer, "0", 18),
            t(TokenTypes.RightSquareBracket, "]", 19),
            t(TokenTypes.Dot, ".", 20),
            t(TokenTypes.Identifier, "key", 21),
            t(TokenTypes.EOF, "", 24),
        ]);
    });
});

describe("Directives", () => {
    test("tokenizes directive identifiers correctly", () => {
        expectTokens("@directive", [
            t(TokenTypes.Directive, "@directive", 0),
            t(TokenTypes.EOF, "", 10),
        ]);
    });

    test("tokenizes standalone `@` as illegal", () => {
        expectTokens("@", [t(TokenTypes.Illegal, "@", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("creates separate identifier and directive tokens based on the pos of the `@` even when whitespace is not used", () => {
        expectTokens("ident@directive", [
            t(TokenTypes.Identifier, "ident", 0),
            t(TokenTypes.Directive, "@directive", 5),
            t(TokenTypes.EOF, "", 15),
        ]);
    });

    test("tokenizes directive arguments as a token stream", () => {
        expectTokens("@directive arg1 123 arg3 {enabled = true} [123, false]", [
            t(TokenTypes.Directive, "@directive", 0),
            t(TokenTypes.Identifier, "arg1", 11),
            t(TokenTypes.Integer, "123", 16),
            t(TokenTypes.Identifier, "arg3", 20),
            t(TokenTypes.LeftCurlyBrace, "{", 25),
            t(TokenTypes.Identifier, "enabled", 26),
            t(TokenTypes.AssignOp, "=", 34),
            t(TokenTypes.Boolean, "true", 36),
            t(TokenTypes.RightCurlyBrace, "}", 40),
            t(TokenTypes.LeftSquareBracket, "[", 42),
            t(TokenTypes.Integer, "123", 43),
            t(TokenTypes.Comma, ",", 46),
            t(TokenTypes.Boolean, "false", 48),
            t(TokenTypes.RightSquareBracket, "]", 53),
            t(TokenTypes.EOF, "", 54),
        ]);
    });
});

describe("Variables", () => {
    test("tokenizes mutable variable identifiers correctly", () => {
        expectTokens("$var", [t(TokenTypes.MutableVar, "$var", 0), t(TokenTypes.EOF, "", 4)]);
    });

    test("tokenizes standalone `$` as illegal", () => {
        expectTokens("$", [t(TokenTypes.Illegal, "$", 0), t(TokenTypes.EOF, "", 1)]);
    });

    test("tokenizes constant variable identifiers correctly", () => {
        expectTokens("$$const", [
            t(TokenTypes.ConstantVar, "$$const", 0),
            t(TokenTypes.EOF, "", 7),
        ]);
    });

    test("tokenizes standalone `$$` as illegal", () => {
        expectTokens("$$", [t(TokenTypes.Illegal, "$$", 0), t(TokenTypes.EOF, "", 2)]);
    });

    test("creates separate identifier and mutable variable tokens based on the pos of the `$` even when whitespace is not used", () => {
        expectTokens("ident$var", [
            t(TokenTypes.Identifier, "ident", 0),
            t(TokenTypes.MutableVar, "$var", 5),
            t(TokenTypes.EOF, "", 9),
        ]);
    });

    test("creates separate identifier and constant variable tokens based on the pos of the `$$` even when whitespace is not used", () => {
        expectTokens("ident$$const", [
            t(TokenTypes.Identifier, "ident", 0),
            t(TokenTypes.ConstantVar, "$$const", 5),
            t(TokenTypes.EOF, "", 12),
        ]);
    });

    test("tokenizes first few `$` as illegal if more than 2 `$` prefix a variable identifier", () => {
        expectTokens("$$$var", [
            t(TokenTypes.Illegal, "$$", 0),
            t(TokenTypes.MutableVar, "$var", 2),
            t(TokenTypes.EOF, "", 6),
        ]);
    });
});

describe("Resolvers", () => {
    test("tokenizes resolvers with branches that have no conditions as token stream", () => {
        expectTokens("(a | b)", [
            t(TokenTypes.LeftParen, "(", 0),
            t(TokenTypes.Identifier, "a", 1),
            t(TokenTypes.Pipe, "|", 3),
            t(TokenTypes.Identifier, "b", 5),
            t(TokenTypes.RightParen, ")", 6),
            t(TokenTypes.EOF, "", 7),
        ]);
    });

    test("tokenizes resolver with branches that have conditions as token stream", () => {
        expectTokens("(false => a | true => b)", [
            t(TokenTypes.LeftParen, "(", 0),
            t(TokenTypes.Boolean, "false", 1),
            t(TokenTypes.Arrow, "=>", 7),
            t(TokenTypes.Identifier, "a", 10),
            t(TokenTypes.Pipe, "|", 12),
            t(TokenTypes.Boolean, "true", 14),
            t(TokenTypes.Arrow, "=>", 19),
            t(TokenTypes.Identifier, "b", 22),
            t(TokenTypes.RightParen, ")", 23),
            t(TokenTypes.EOF, "", 24),
        ]);
    });

    test("tokenizes nested resolvers correctly", () => {
        expectTokens("((true => (false => 123 | 321)) | (a | b))", [
            t(TokenTypes.LeftParen, "(", 0),
            t(TokenTypes.LeftParen, "(", 1),
            t(TokenTypes.Boolean, "true", 2),
            t(TokenTypes.Arrow, "=>", 7),
            t(TokenTypes.LeftParen, "(", 10),
            t(TokenTypes.Boolean, "false", 11),
            t(TokenTypes.Arrow, "=>", 17),
            t(TokenTypes.Integer, "123", 20),
            t(TokenTypes.Pipe, "|", 24),
            t(TokenTypes.Integer, "321", 26),
            t(TokenTypes.RightParen, ")", 29),
            t(TokenTypes.RightParen, ")", 30),
            t(TokenTypes.Pipe, "|", 32),
            t(TokenTypes.LeftParen, "(", 34),
            t(TokenTypes.Identifier, "a", 35),
            t(TokenTypes.Pipe, "|", 37),
            t(TokenTypes.Identifier, "b", 39),
            t(TokenTypes.RightParen, ")", 40),
            t(TokenTypes.RightParen, ")", 41),
            t(TokenTypes.EOF, "", 42),
        ]);
    });

    test("tokenizes resolvers inside embedded value", () => {
        expectTokens('"${(false => a | true => b | c)}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftParen, "(", 3),
            t(TokenTypes.Boolean, "false", 4),
            t(TokenTypes.Arrow, "=>", 10),
            t(TokenTypes.Identifier, "a", 13),
            t(TokenTypes.Pipe, "|", 15),
            t(TokenTypes.Boolean, "true", 17),
            t(TokenTypes.Arrow, "=>", 22),
            t(TokenTypes.Identifier, "b", 25),
            t(TokenTypes.Pipe, "|", 27),
            t(TokenTypes.Identifier, "c", 29),
            t(TokenTypes.RightParen, ")", 30),
            t(TokenTypes.RightCurlyBrace, "}", 31),
            t(TokenTypes.DoubleQuote, '"', 32),
            t(TokenTypes.EOF, "", 33),
        ]);
    });

    test("tokenizes resolvers inside modifiers", () => {
        expectTokens("modifier((false => a | true => b | c))", [
            t(TokenTypes.Identifier, "modifier", 0),
            t(TokenTypes.LeftParen, "(", 8),
            t(TokenTypes.LeftParen, "(", 9),
            t(TokenTypes.Boolean, "false", 10),
            t(TokenTypes.Arrow, "=>", 16),
            t(TokenTypes.Identifier, "a", 19),
            t(TokenTypes.Pipe, "|", 21),
            t(TokenTypes.Boolean, "true", 23),
            t(TokenTypes.Arrow, "=>", 28),
            t(TokenTypes.Identifier, "b", 31),
            t(TokenTypes.Pipe, "|", 33),
            t(TokenTypes.Identifier, "c", 35),
            t(TokenTypes.RightParen, ")", 36),
            t(TokenTypes.RightParen, ")", 37),
            t(TokenTypes.EOF, "", 38),
        ]);
    });

    test("tokenizes resolvers next to spread operator", () => {
        expectTokens("...(false => [] | true => [true] | [false])", [
            t(TokenTypes.Spread, "...", 0),
            t(TokenTypes.LeftParen, "(", 3),
            t(TokenTypes.Boolean, "false", 4),
            t(TokenTypes.Arrow, "=>", 10),
            t(TokenTypes.LeftSquareBracket, "[", 13),
            t(TokenTypes.RightSquareBracket, "]", 14),
            t(TokenTypes.Pipe, "|", 16),
            t(TokenTypes.Boolean, "true", 18),
            t(TokenTypes.Arrow, "=>", 23),
            t(TokenTypes.LeftSquareBracket, "[", 26),
            t(TokenTypes.Boolean, "true", 27),
            t(TokenTypes.RightSquareBracket, "]", 31),
            t(TokenTypes.Pipe, "|", 33),
            t(TokenTypes.LeftSquareBracket, "[", 35),
            t(TokenTypes.Boolean, "false", 36),
            t(TokenTypes.RightSquareBracket, "]", 41),
            t(TokenTypes.RightParen, ")", 42),
            t(TokenTypes.EOF, "", 43),
        ]);
    });

    test("tokenizes resolvers inside arrays", () => {
        expectTokens("[null, (false => 321 | true => 123 | 456)]", [
            t(TokenTypes.LeftSquareBracket, "[", 0),
            t(TokenTypes.Null, "null", 1),
            t(TokenTypes.Comma, ",", 5),
            t(TokenTypes.LeftParen, "(", 7),
            t(TokenTypes.Boolean, "false", 8),
            t(TokenTypes.Arrow, "=>", 14),
            t(TokenTypes.Integer, "321", 17),
            t(TokenTypes.Pipe, "|", 21),
            t(TokenTypes.Boolean, "true", 23),
            t(TokenTypes.Arrow, "=>", 28),
            t(TokenTypes.Integer, "123", 31),
            t(TokenTypes.Pipe, "|", 35),
            t(TokenTypes.Integer, "456", 37),
            t(TokenTypes.RightParen, ")", 40),
            t(TokenTypes.RightSquareBracket, "]", 41),
            t(TokenTypes.EOF, "", 42),
        ]);
    });

    test("tokenizes resolvers inside blocks", () => {
        expectTokens("{ key = (false => 321 | true => 123 | 456) }", [
            t(TokenTypes.LeftCurlyBrace, "{", 0),
            t(TokenTypes.Identifier, "key", 2),
            t(TokenTypes.AssignOp, "=", 6),
            t(TokenTypes.LeftParen, "(", 8),
            t(TokenTypes.Boolean, "false", 9),
            t(TokenTypes.Arrow, "=>", 15),
            t(TokenTypes.Integer, "321", 18),
            t(TokenTypes.Pipe, "|", 22),
            t(TokenTypes.Boolean, "true", 24),
            t(TokenTypes.Arrow, "=>", 29),
            t(TokenTypes.Integer, "123", 32),
            t(TokenTypes.Pipe, "|", 36),
            t(TokenTypes.Integer, "456", 38),
            t(TokenTypes.RightParen, ")", 41),
            t(TokenTypes.RightCurlyBrace, "}", 43),
            t(TokenTypes.EOF, "", 44),
        ]);
    });
});

describe("Modifiers", () => {
    test("tokenizes modifier names separately from parentheses", () => {
        expectTokens("modifier()", [
            t(TokenTypes.Identifier, "modifier", 0),
            t(TokenTypes.LeftParen, "(", 8),
            t(TokenTypes.RightParen, ")", 9),
            t(TokenTypes.EOF, "", 10),
        ]);
    });

    test("tokenizes deeply nested modifiers", () => {
        expectTokens("mod1(mod2(mod3(false), true), null)", [
            t(TokenTypes.Identifier, "mod1", 0),
            t(TokenTypes.LeftParen, "(", 4),
            t(TokenTypes.Identifier, "mod2", 5),
            t(TokenTypes.LeftParen, "(", 9),
            t(TokenTypes.Identifier, "mod3", 10),
            t(TokenTypes.LeftParen, "(", 14),
            t(TokenTypes.Boolean, "false", 15),
            t(TokenTypes.RightParen, ")", 20),
            t(TokenTypes.Comma, ",", 21),
            t(TokenTypes.Boolean, "true", 23),
            t(TokenTypes.RightParen, ")", 27),
            t(TokenTypes.Comma, ",", 28),
            t(TokenTypes.Null, "null", 30),
            t(TokenTypes.RightParen, ")", 34),
            t(TokenTypes.EOF, "", 35),
        ]);
    });

    test("tokenizes commas inside parentheses", () => {
        expectTokens("modifier(123, false)", [
            t(TokenTypes.Identifier, "modifier", 0),
            t(TokenTypes.LeftParen, "(", 8),
            t(TokenTypes.Integer, "123", 9),
            t(TokenTypes.Comma, ",", 12),
            t(TokenTypes.Boolean, "false", 14),
            t(TokenTypes.RightParen, ")", 19),
            t(TokenTypes.EOF, "", 20),
        ]);
    });

    test("tokenizes trailing commas inside parentheses", () => {
        expectTokens("modifier(123, false,)", [
            t(TokenTypes.Identifier, "modifier", 0),
            t(TokenTypes.LeftParen, "(", 8),
            t(TokenTypes.Integer, "123", 9),
            t(TokenTypes.Comma, ",", 12),
            t(TokenTypes.Boolean, "false", 14),
            t(TokenTypes.Comma, ",", 19),
            t(TokenTypes.RightParen, ")", 20),
            t(TokenTypes.EOF, "", 21),
        ]);
    });

    test("tokenizes modifiers inside resolvers", () => {
        expectTokens('(eq($var, 123) => "ok" | lt($var, 321))', [
            t(TokenTypes.LeftParen, "(", 0),
            t(TokenTypes.Identifier, "eq", 1),
            t(TokenTypes.LeftParen, "(", 3),
            t(TokenTypes.MutableVar, "$var", 4),
            t(TokenTypes.Comma, ",", 8),
            t(TokenTypes.Integer, "123", 10),
            t(TokenTypes.RightParen, ")", 13),
            t(TokenTypes.Arrow, "=>", 15),
            t(TokenTypes.DoubleQuote, '"', 18),
            t(TokenTypes.Text, "ok", 19),
            t(TokenTypes.DoubleQuote, '"', 21),
            t(TokenTypes.Pipe, "|", 23),
            t(TokenTypes.Identifier, "lt", 25),
            t(TokenTypes.LeftParen, "(", 27),
            t(TokenTypes.MutableVar, "$var", 28),
            t(TokenTypes.Comma, ",", 32),
            t(TokenTypes.Integer, "321", 34),
            t(TokenTypes.RightParen, ")", 37),
            t(TokenTypes.RightParen, ")", 38),
            t(TokenTypes.EOF, "", 39),
        ]);
    });

    test("tokenizes modifiers inside arrays", () => {
        expectTokens("[eq($var, 123), lt($var, 321), false]", [
            t(TokenTypes.LeftSquareBracket, "[", 0),
            t(TokenTypes.Identifier, "eq", 1),
            t(TokenTypes.LeftParen, "(", 3),
            t(TokenTypes.MutableVar, "$var", 4),
            t(TokenTypes.Comma, ",", 8),
            t(TokenTypes.Integer, "123", 10),
            t(TokenTypes.RightParen, ")", 13),
            t(TokenTypes.Comma, ",", 14),
            t(TokenTypes.Identifier, "lt", 16),
            t(TokenTypes.LeftParen, "(", 18),
            t(TokenTypes.MutableVar, "$var", 19),
            t(TokenTypes.Comma, ",", 23),
            t(TokenTypes.Integer, "321", 25),
            t(TokenTypes.RightParen, ")", 28),
            t(TokenTypes.Comma, ",", 29),
            t(TokenTypes.Boolean, "false", 31),
            t(TokenTypes.RightSquareBracket, "]", 36),
            t(TokenTypes.EOF, "", 37),
        ]);
    });

    test("tokenize modifiers inside blocks", () => {
        expectTokens("{ ok = eq($var, 123) }", [
            t(TokenTypes.LeftCurlyBrace, "{", 0),
            t(TokenTypes.Identifier, "ok", 2),
            t(TokenTypes.AssignOp, "=", 5),
            t(TokenTypes.Identifier, "eq", 7),
            t(TokenTypes.LeftParen, "(", 9),
            t(TokenTypes.MutableVar, "$var", 10),
            t(TokenTypes.Comma, ",", 14),
            t(TokenTypes.Integer, "123", 16),
            t(TokenTypes.RightParen, ")", 19),
            t(TokenTypes.RightCurlyBrace, "}", 21),
            t(TokenTypes.EOF, "", 22),
        ]);
    });

    test("tokenize modifiers inside embedded values", () => {
        expectTokens('"${eq($var, { foo=123 })}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.Identifier, "eq", 3),
            t(TokenTypes.LeftParen, "(", 5),
            t(TokenTypes.MutableVar, "$var", 6),
            t(TokenTypes.Comma, ",", 10),
            t(TokenTypes.LeftCurlyBrace, "{", 12),
            t(TokenTypes.Identifier, "foo", 14),
            t(TokenTypes.AssignOp, "=", 17),
            t(TokenTypes.Integer, "123", 18),
            t(TokenTypes.RightCurlyBrace, "}", 22),
            t(TokenTypes.RightParen, ")", 23),
            t(TokenTypes.RightCurlyBrace, "}", 24),
            t(TokenTypes.DoubleQuote, '"', 25),
            t(TokenTypes.EOF, "", 26),
        ]);
    });
});

describe("Comments", () => {
    test("consumes all characters until end of line (LF)", () => {
        expectTokens("foo\n// comment \nbar", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.Newline, "\n", 3),
            t(TokenTypes.Comment, "//", 4),
            t(TokenTypes.Text, " comment ", 6),
            t(TokenTypes.Newline, "\n", 15),
            t(TokenTypes.Identifier, "bar", 16),
            t(TokenTypes.EOF, "", 19),
        ]);
    });

    test("consumes all characters until end of line (CRLF)", () => {
        expectTokens("foo\r\n// comment \r\nbar", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.Newline, "\r\n", 3),
            t(TokenTypes.Comment, "//", 5),
            t(TokenTypes.Text, " comment ", 7),
            t(TokenTypes.Newline, "\r\n", 16),
            t(TokenTypes.Identifier, "bar", 18),
            t(TokenTypes.EOF, "", 21),
        ]);
    });

    test("multiple inline comments are collected as a single comment", () => {
        expectTokens("//comment //comment", [
            t(TokenTypes.Comment, "//", 0),
            t(TokenTypes.Text, "comment //comment", 2),
            t(TokenTypes.EOF, "", 19),
        ]);
    });

    test("does not create separate semicolon token if it appears after the comment delimiter", () => {
        expectTokens("foo//comment;", [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.Comment, "//", 3),
            t(TokenTypes.Text, "comment;", 5),
            t(TokenTypes.EOF, "", 13),
        ]);
    });

    test("should not tokenize comment when delimiter appears inside string content", () => {
        expectTokens('comment = "//comment inside string"', [
            t(TokenTypes.Identifier, "comment", 0),
            t(TokenTypes.AssignOp, "=", 8),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.Text, "//comment inside string", 11),
            t(TokenTypes.DoubleQuote, '"', 34),
            t(TokenTypes.EOF, "", 35),
        ]);
    });

    test("tokenizes other tokens correctly when comment is inline", () => {
        expectTokens('foo = "bar"// this comment should not affect the key/val pair before it', [
            t(TokenTypes.Identifier, "foo", 0),
            t(TokenTypes.AssignOp, "=", 4),
            t(TokenTypes.DoubleQuote, '"', 6),
            t(TokenTypes.Text, "bar", 7),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.Comment, "//", 11),
            t(TokenTypes.Text, " this comment should not affect the key/val pair before it", 13),
            t(TokenTypes.EOF, "", 71),
        ]);
    });

    test("allows Unicode characters in comment text", () => {
        // JS offsets are UTF-16 code unit indexes, not UTF-8 byte offsets.
        expectTokens("// 日本語 你好 🌍", [
            t(TokenTypes.Comment, "//", 0),
            t(TokenTypes.Text, " 日本語 你好 🌍", 2),
            t(TokenTypes.EOF, "", 12),
        ]);
    });

    test("reads comment text until disallowed C0 control chars (excluding tab and newline is a delimiter)", () => {
        const codes = [
            0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0b, 0x0c, 0x0d, 0x0e,
            0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c,
            0x1d, 0x1e, 0x1f,
        ];

        let input = "//";
        let textStart = 2;
        let pendingText = "";
        const expected = [t(TokenTypes.Comment, "//", 0)];

        for (const code of codes) {
            const literal = String.fromCodePoint(code);

            input += ` c${literal}`;
            pendingText += " c";

            // Tab is the only allowed control character in the set being tested.
            if (code === 0x09) {
                pendingText += literal;
                continue;
            }

            if (pendingText !== "") {
                expected.push(t(TokenTypes.Text, pendingText, textStart));
            }

            expected.push(t(TokenTypes.Illegal, literal, textStart + pendingText.length));
            textStart += pendingText.length + 1;
            pendingText = "";
        }

        if (pendingText !== "") {
            expected.push(t(TokenTypes.Text, pendingText, textStart));
        }

        expected.push(t(TokenTypes.EOF, "", input.length));
        expectTokens(input, expected);
    });

    test("reads comment text until disallowed DEL control char", () => {
        expectTokens("// com\x7Fment", [
            t(TokenTypes.Comment, "//", 0),
            t(TokenTypes.Text, " com", 2),
            t(TokenTypes.Illegal, "\x7F", 6),
            t(TokenTypes.Text, "ment", 7),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("reads comment text until disallowed C1 control chars", () => {
        const codes = Array.from({ length: 32 }, (_, i) => 0x80 + i);

        let input = "//";
        let offset = 2;
        const expected = [t(TokenTypes.Comment, "//", 0)];

        for (const code of codes) {
            const literal = String.fromCodePoint(code);

            input += ` c${literal}`;
            expected.push(t(TokenTypes.Text, " c", offset));
            offset += 2;
            expected.push(t(TokenTypes.Illegal, literal, offset));
            offset++;
        }

        expected.push(t(TokenTypes.EOF, "", offset));
        expectTokens(input, expected);
    });
});

describe("Spreads", () => {
    test("should correctly tokenize three consecutive dots as SPREAD token", () => {
        expectTokens("...", [t(TokenTypes.Spread, "...", 0), t(TokenTypes.EOF, "", 3)]);
    });

    test("should tokenize two consecutive dots as separate DOT tokens", () => {
        expectTokens("..", [
            t(TokenTypes.Dot, ".", 0),
            t(TokenTypes.Dot, ".", 1),
            t(TokenTypes.EOF, "", 2),
        ]);
    });

    test("should not tokenize three dots separated by a space a a spread token", () => {
        expectTokens(". . .", [
            t(TokenTypes.Dot, ".", 0),
            t(TokenTypes.Dot, ".", 2),
            t(TokenTypes.Dot, ".", 4),
            t(TokenTypes.EOF, "", 5),
        ]);
    });

    test("should tokenize spread syntax in arrays", () => {
        expectTokens("[...$var]", [
            t(TokenTypes.LeftSquareBracket, "[", 0),
            t(TokenTypes.Spread, "...", 1),
            t(TokenTypes.MutableVar, "$var", 4),
            t(TokenTypes.RightSquareBracket, "]", 8),
            t(TokenTypes.EOF, "", 9),
        ]);
    });

    test("should tokenize spread syntax in blocks", () => {
        expectTokens("{ ...$var }", [
            t(TokenTypes.LeftCurlyBrace, "{", 0),
            t(TokenTypes.Spread, "...", 2),
            t(TokenTypes.MutableVar, "$var", 5),
            t(TokenTypes.RightCurlyBrace, "}", 10),
            t(TokenTypes.EOF, "", 11),
        ]);
    });
});

describe("Strings", () => {
    test("should tokenize single-line strings", () => {
        expectTokens('"hello"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "hello", 1),
            t(TokenTypes.DoubleQuote, '"', 6),
            t(TokenTypes.EOF, "", 7),
        ]);
    });

    test("should tokenize triple-quoted strings", () => {
        expectTokens('"""hello"""', [
            t(TokenTypes.TripleQuote, '"""', 0),
            t(TokenTypes.Text, "hello", 3),
            t(TokenTypes.TripleQuote, '"""', 8),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("accepts CRLF as one newline inside multi-line strings", () => {
        expectTokens('"""line one\r\nline two"""', [
            t(TokenTypes.TripleQuote, '"""', 0),
            t(TokenTypes.Text, "line one\r\nline two", 3),
            t(TokenTypes.TripleQuote, '"""', 21),
            t(TokenTypes.EOF, "", 24),
        ]);
    });

    test("still rejects CR in single-line strings", () => {
        expectTokens('"line\r\nbreak"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "line", 1),
            t(TokenTypes.Illegal, "\r\n", 5),
            t(TokenTypes.Text, "break", 7),
            t(TokenTypes.DoubleQuote, '"', 12),
            t(TokenTypes.EOF, "", 13),
        ]);
    });

    test("does not create empty text token at end of string when illegal character is the last char in string", () => {
        expectTokens('"string\b"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            // Should only be two tokens as the content in the string with the
            // illegal character being the only token before the closing quote
            t(TokenTypes.Text, "string", 1),
            t(TokenTypes.Illegal, "\b", 7),
            t(TokenTypes.DoubleQuote, '"', 8),
            t(TokenTypes.EOF, "", 9),
        ]);
    });

    test("does not create empty text token for empty single-line strings", () => {
        expectTokens('""', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DoubleQuote, '"', 1),
            t(TokenTypes.EOF, "", 2),
        ]);
    });

    test("does not create empty text token for empty multi-line strings", () => {
        expectTokens('""""""', [
            t(TokenTypes.TripleQuote, '"""', 0),
            t(TokenTypes.TripleQuote, '"""', 3),
            t(TokenTypes.EOF, "", 6),
        ]);
    });

    test("should always treat unescaped quotation marks as a delimiter for single-line strings", () => {
        expectTokens('"unescaped " quotation"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "unescaped ", 1),
            t(TokenTypes.DoubleQuote, '"', 11),
            // IDENTIFIER since the DOUBLE_QUOTE before hand should disable string mode,
            // skipping whitespace and only collecting identifiers
            t(TokenTypes.Identifier, "quotation", 13),
            t(TokenTypes.DoubleQuote, '"', 22),
            t(TokenTypes.EOF, "", 23),
        ]);
    });

    test("should continue to tokenize unescaped closing quote as a DOUBLE_QUOTE token in multi-line strings", () => {
        expectTokens('"""unescaped " quotation"""', [
            t(TokenTypes.TripleQuote, '"""', 0),
            t(TokenTypes.Text, "unescaped ", 3),
            t(TokenTypes.Illegal, '"', 13),
            t(TokenTypes.Text, " quotation", 14),
            t(TokenTypes.TripleQuote, '"""', 24),
            t(TokenTypes.EOF, "", 27),
        ]);
    });

    test("should disallow all C0 control code characters in single-line strings", () => {
        let input = '"';
        const expected = [t(TokenTypes.DoubleQuote, '"', 0)];

        for (let code = 0x00; code <= 0x1f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t(TokenTypes.Illegal, literal, 1 + code));
        }

        input += '"';
        expected.push(t(TokenTypes.DoubleQuote, '"', 33));
        expected.push(t(TokenTypes.EOF, "", 34));
        expectTokens(input, expected);
    });

    test("should disallow all C0 control code characters excluding newline and tab in multi-line strings", () => {
        let input = '"""';
        const expected = [t(TokenTypes.TripleQuote, '"""', 0)];

        for (let code = 0x00; code <= 0x08; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t(TokenTypes.Illegal, literal, 3 + code));
        }

        // Tab and newline are collected into a single `Text` token.
        input += "\t\n";
        expected.push(t(TokenTypes.Text, "\t\n", 12));

        for (let code = 0x0b; code <= 0x1f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t(TokenTypes.Illegal, literal, 3 + code));
        }

        input += '"""';
        expected.push(t(TokenTypes.TripleQuote, '"""', 35));
        expected.push(t(TokenTypes.EOF, "", 38));
        expectTokens(input, expected);
    });

    test("should disallow all C1 control code characters in single-line strings", () => {
        let input = '"';
        const expected = [t(TokenTypes.DoubleQuote, '"', 0)];

        for (let code = 0x80; code <= 0x9f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t(TokenTypes.Illegal, literal, 1 + (code - 0x80)));
        }

        input += '"';
        expected.push(t(TokenTypes.DoubleQuote, '"', 33));
        expected.push(t(TokenTypes.EOF, "", 34));
        expectTokens(input, expected);
    });

    test("should disallow all C1 control code characters in multi-line strings", () => {
        let input = '"""';
        const expected = [t(TokenTypes.TripleQuote, '"""', 0)];

        for (let code = 0x80; code <= 0x9f; code++) {
            const literal = String.fromCodePoint(code);

            input += literal;
            expected.push(t(TokenTypes.Illegal, literal, 3 + (code - 0x80)));
        }

        input += '"""';
        expected.push(t(TokenTypes.TripleQuote, '"""', 35));
        expected.push(t(TokenTypes.EOF, "", 38));
        expectTokens(input, expected);
    });

    test("should disallow DEL character in single line strings", () => {
        expectTokens('"\x7F"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Illegal, "\x7F", 1),
            t(TokenTypes.DoubleQuote, '"', 2),
            t(TokenTypes.EOF, "", 3),
        ]);
    });

    test("should disallow DEL character in multi-line strings", () => {
        expectTokens('"""\x7F"""', [
            t(TokenTypes.TripleQuote, '"""', 0),
            t(TokenTypes.Illegal, "\x7F", 3),
            t(TokenTypes.TripleQuote, '"""', 4),
            t(TokenTypes.EOF, "", 7),
        ]);
    });

    test("should treat $ as part of the string content when not immediately followed by { for an embedded value", () => {
        expectTokens('"hello $world"; """$hello world"""', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "hello $world", 1),
            t(TokenTypes.DoubleQuote, '"', 13),
            t(TokenTypes.Semicolon, ";", 14),
            t(TokenTypes.TripleQuote, '"""', 16),
            t(TokenTypes.Text, "$hello world", 19),
            t(TokenTypes.TripleQuote, '"""', 31),
            t(TokenTypes.EOF, "", 34),
        ]);
    });

    test("should allow Unicode characters in strings", () => {
        // JS offsets are UTF-16 code unit indexes, not UTF-8 byte offsets.
        expectTokens('"日本語 你好 🌍"; """日本語 你好 🌍"""', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "日本語 你好 🌍", 1),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.Semicolon, ";", 11),
            t(TokenTypes.TripleQuote, '"""', 13),
            t(TokenTypes.Text, "日本語 你好 🌍", 16),
            t(TokenTypes.TripleQuote, '"""', 25),
            t(TokenTypes.EOF, "", 28),
        ]);
    });
});

describe("Numbers", () => {
    test("should correctly tokenize integers", () => {
        expectTokens("1234", [t(TokenTypes.Integer, "1234", 0), t(TokenTypes.EOF, "", 4)]);
    });

    test("should correctly tokenize integers with negative prefix", () => {
        expectTokens("-42", [t(TokenTypes.Integer, "-42", 0), t(TokenTypes.EOF, "", 3)]);
    });

    test("should correctly tokenize integers with positive prefix", () => {
        expectTokens("+42", [t(TokenTypes.Integer, "+42", 0), t(TokenTypes.EOF, "", 3)]);
    });

    test("should correctly tokenize integers with underscores", () => {
        expectTokens("1_000_000", [
            t(TokenTypes.Integer, "1_000_000", 0),
            t(TokenTypes.EOF, "", 9),
        ]);
    });

    test("leading underscores in integers should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("_1_000_000", [
            t(TokenTypes.Identifier, "_1_000_000", 0),
            t(TokenTypes.EOF, "", 10),
        ]);
    });

    test("trailing underscores in integers should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("1_000_000_", [
            t(TokenTypes.Identifier, "1_000_000_", 0),
            t(TokenTypes.EOF, "", 10),
        ]);
    });

    test("consecutive underscores in integers should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("1___000_000", [
            t(TokenTypes.Identifier, "1___000_000", 0),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("should correctly split and tokenize floats with decimal points", () => {
        expectTokens("123.4", [
            t(TokenTypes.Integer, "123", 0),
            t(TokenTypes.Dot, ".", 3),
            t(TokenTypes.Integer, "4", 4),
            t(TokenTypes.EOF, "", 5),
        ]);
    });

    test("should correctly tokenize floats with an exponent", () => {
        expectTokens("1e2", [t(TokenTypes.Float, "1e2", 0), t(TokenTypes.EOF, "", 3)]);
    });

    test("should correctly tokenize floats with an exponent using E", () => {
        expectTokens("1E2", [t(TokenTypes.Float, "1E2", 0), t(TokenTypes.EOF, "", 3)]);
    });

    test("leading underscores in floats with exponents should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("_123_123e4", [
            t(TokenTypes.Identifier, "_123_123e4", 0),
            t(TokenTypes.EOF, "", 10),
        ]);
    });

    test("trailing underscores in floats with exponents should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("123_123e4_", [
            t(TokenTypes.Identifier, "123_123e4_", 0),
            t(TokenTypes.EOF, "", 10),
        ]);
    });

    test("consecutive underscores in floats with exponents should tokenize to IDENTIFIER instead of INTEGER", () => {
        expectTokens("1___123e123", [
            t(TokenTypes.Identifier, "1___123e123", 0),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("should correctly tokenize floats with an exponent and underscores", () => {
        expectTokens("1_2_3e4_5", [t(TokenTypes.Float, "1_2_3e4_5", 0), t(TokenTypes.EOF, "", 9)]);
    });

    test("trailing or leading underscores for the exponent delimiter should be considered an IDENTIFIER", () => {
        expectTokens("123_e_45", [
            t(TokenTypes.Identifier, "123_e_45", 0),
            t(TokenTypes.EOF, "", 8),
        ]);
    });

    test("should correctly split and tokenize floats with decimal points and an exponent", () => {
        expectTokens("123.4e5", [
            t(TokenTypes.Integer, "123", 0),
            t(TokenTypes.Dot, ".", 3),
            t(TokenTypes.Float, "4e5", 4),
            t(TokenTypes.EOF, "", 7),
        ]);
    });

    test("numbers inside strings should always be string content and never INTEGER or FLOAT", () => {
        expectTokens('"123 +123 -123 123.1 123e1 123e-1 123_123"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "123 +123 -123 123.1 123e1 123e-1 123_123", 1),
            t(TokenTypes.DoubleQuote, '"', 41),
            t(TokenTypes.EOF, "", 42),
        ]);
    });
});

describe("Booleans", () => {
    test("should correctly tokenize `true` literal", () => {
        expectTokens("true", [t(TokenTypes.Boolean, "true", 0), t(TokenTypes.EOF, "", 4)]);
    });

    test("is case sensitive for `true` literal", () => {
        expectTokens("true TRUE", [
            t(TokenTypes.Boolean, "true", 0),
            t(TokenTypes.Identifier, "TRUE", 5),
            t(TokenTypes.EOF, "", 9),
        ]);
    });

    test("should correctly tokenize `false` literal", () => {
        expectTokens("false", [t(TokenTypes.Boolean, "false", 0), t(TokenTypes.EOF, "", 5)]);
    });

    test("is case sensitive for `false` literal", () => {
        expectTokens("false FALSE", [
            t(TokenTypes.Boolean, "false", 0),
            t(TokenTypes.Identifier, "FALSE", 6),
            t(TokenTypes.EOF, "", 11),
        ]);
    });
});

describe("Null", () => {
    test("should correctly tokenize `null` literal", () => {
        expectTokens("null", [t(TokenTypes.Null, "null", 0), t(TokenTypes.EOF, "", 4)]);
    });

    test("is case sensitive for `null` literal", () => {
        expectTokens("null NULL", [
            t(TokenTypes.Null, "null", 0),
            t(TokenTypes.Identifier, "NULL", 5),
            t(TokenTypes.EOF, "", 9),
        ]);
    });
});

describe("Escape sequences", () => {
    test("should tokenize control char escape sequences", () => {
        expectTokens(String.raw`"\b\f\n\r\t"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\b", 1),
            t(TokenTypes.EscapeSequence, "\\f", 3),
            t(TokenTypes.EscapeSequence, "\\n", 5),
            t(TokenTypes.EscapeSequence, "\\r", 7),
            t(TokenTypes.EscapeSequence, "\\t", 9),
            t(TokenTypes.DoubleQuote, '"', 11),
            t(TokenTypes.EOF, "", 12),
        ]);
    });

    test("should tokenize escaped quotes", () => {
        expectTokens(String.raw`"\""`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, '\\"', 1),
            t(TokenTypes.DoubleQuote, '"', 3),
            t(TokenTypes.EOF, "", 4),
        ]);
    });

    test("should tokenize escaped dollar sign", () => {
        expectTokens(String.raw`"\$"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\$", 1),
            t(TokenTypes.DoubleQuote, '"', 3),
            t(TokenTypes.EOF, "", 4),
        ]);
    });

    test("should tokenize escaped backslash", () => {
        expectTokens(String.raw`"\\"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\\\", 1),
            t(TokenTypes.DoubleQuote, '"', 3),
            t(TokenTypes.EOF, "", 4),
        ]);
    });

    test("should tokenize unicode short escape", () => {
        expectTokens(String.raw`"\u0041"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\u0041", 1),
            t(TokenTypes.DoubleQuote, '"', 7),
            t(TokenTypes.EOF, "", 8),
        ]);
    });

    test("should tokenize unicode long escape", () => {
        expectTokens(String.raw`"\U00000041"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\U00000041", 1),
            t(TokenTypes.DoubleQuote, '"', 11),
            t(TokenTypes.EOF, "", 12),
        ]);
    });

    test("should consume 4 hex-chars for short unicode escape sequence", () => {
        expectTokens(String.raw`"\u0abcdefgh"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\u0abc", 1),
            t(TokenTypes.Text, "defgh", 7),
            t(TokenTypes.DoubleQuote, '"', 12),
            t(TokenTypes.EOF, "", 13),
        ]);
    });

    test("consumes chars until first non-hex character for short unicode escape sequence", () => {
        expectTokens(String.raw`"\u00other"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\u00", 1),
            t(TokenTypes.Text, "other", 5),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("should consume 8 hex-chars for long unicode escape sequence", () => {
        expectTokens(String.raw`"\U01abcdefghijkl"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\U01abcdef", 1),
            t(TokenTypes.Text, "ghijkl", 11),
            t(TokenTypes.DoubleQuote, '"', 17),
            t(TokenTypes.EOF, "", 18),
        ]);
    });

    test("consumes chars until first non-hex character for long unicode escape sequence", () => {
        expectTokens(String.raw`"\U00other"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\U00", 1),
            t(TokenTypes.Text, "other", 5),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("should tokenize unknown escape sequences", () => {
        expectTokens(String.raw`"\q"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\q", 1),
            t(TokenTypes.DoubleQuote, '"', 3),
            t(TokenTypes.EOF, "", 4),
        ]);
    });

    test("should not greedily consume other characters for unknown escape sequences", () => {
        expectTokens(String.raw`"\q other chars"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\q", 1),
            t(TokenTypes.Text, " other chars", 3),
            t(TokenTypes.DoubleQuote, '"', 15),
            t(TokenTypes.EOF, "", 16),
        ]);
    });

    test("should split string content around escape sequences", () => {
        expectTokens(String.raw`"hello\nworld"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "hello", 1),
            t(TokenTypes.EscapeSequence, "\\n", 6),
            t(TokenTypes.Text, "world", 8),
            t(TokenTypes.DoubleQuote, '"', 13),
            t(TokenTypes.EOF, "", 14),
        ]);
    });
});

describe("Embedded values", () => {
    test("should tokenize identifiers in embedded values", () => {
        expectTokens('"hello ${world}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "hello ", 1),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 7),
            t(TokenTypes.Identifier, "world", 9),
            t(TokenTypes.RightCurlyBrace, "}", 14),
            t(TokenTypes.DoubleQuote, '"', 15),
            t(TokenTypes.EOF, "", 16),
        ]);
    });

    test("should tokenize numbers in embedded values", () => {
        expectTokens('"${123} ${+123} ${-123} ${123e1} ${123e-1}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.Integer, "123", 3),
            t(TokenTypes.RightCurlyBrace, "}", 6),
            t(TokenTypes.Text, " ", 7),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 8),
            t(TokenTypes.Integer, "+123", 10),
            t(TokenTypes.RightCurlyBrace, "}", 14),
            t(TokenTypes.Text, " ", 15),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 16),
            t(TokenTypes.Integer, "-123", 18),
            t(TokenTypes.RightCurlyBrace, "}", 22),
            t(TokenTypes.Text, " ", 23),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 24),
            t(TokenTypes.Float, "123e1", 26),
            t(TokenTypes.RightCurlyBrace, "}", 31),
            t(TokenTypes.Text, " ", 32),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 33),
            t(TokenTypes.Float, "123e-1", 35),
            t(TokenTypes.RightCurlyBrace, "}", 41),
            t(TokenTypes.DoubleQuote, '"', 42),
            t(TokenTypes.EOF, "", 43),
        ]);
    });

    test("should tokenize strings in embedded values", () => {
        expectTokens('"${"nested string"}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.DoubleQuote, '"', 3),
            t(TokenTypes.Text, "nested string", 4),
            t(TokenTypes.DoubleQuote, '"', 17),
            t(TokenTypes.RightCurlyBrace, "}", 18),
            t(TokenTypes.DoubleQuote, '"', 19),
            t(TokenTypes.EOF, "", 20),
        ]);
    });

    test("should tokenize booleans in embedded values", () => {
        expectTokens('"${true} ${false}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.Boolean, "true", 3),
            t(TokenTypes.RightCurlyBrace, "}", 7),
            t(TokenTypes.Text, " ", 8),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 9),
            t(TokenTypes.Boolean, "false", 11),
            t(TokenTypes.RightCurlyBrace, "}", 16),
            t(TokenTypes.DoubleQuote, '"', 17),
            t(TokenTypes.EOF, "", 18),
        ]);
    });

    test("should tokenize null in embedded values", () => {
        expectTokens('"${null}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.Null, "null", 3),
            t(TokenTypes.RightCurlyBrace, "}", 7),
            t(TokenTypes.DoubleQuote, '"', 8),
            t(TokenTypes.EOF, "", 9),
        ]);
    });

    test("should tokenize blocks in embedded values", () => {
        expectTokens('"${{ foo = "bar" }}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftCurlyBrace, "{", 3),
            t(TokenTypes.Identifier, "foo", 5),
            t(TokenTypes.AssignOp, "=", 9),
            t(TokenTypes.DoubleQuote, '"', 11),
            t(TokenTypes.Text, "bar", 12),
            t(TokenTypes.DoubleQuote, '"', 15),
            t(TokenTypes.RightCurlyBrace, "}", 17),
            t(TokenTypes.RightCurlyBrace, "}", 18),
            t(TokenTypes.DoubleQuote, '"', 19),
            t(TokenTypes.EOF, "", 20),
        ]);
    });

    test("should tokenize arrays in embedded values", () => {
        expectTokens('"${["hello", "world"]}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftSquareBracket, "[", 3),
            t(TokenTypes.DoubleQuote, '"', 4),
            t(TokenTypes.Text, "hello", 5),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.Comma, ",", 11),
            t(TokenTypes.DoubleQuote, '"', 13),
            t(TokenTypes.Text, "world", 14),
            t(TokenTypes.DoubleQuote, '"', 19),
            t(TokenTypes.RightSquareBracket, "]", 20),
            t(TokenTypes.RightCurlyBrace, "}", 21),
            t(TokenTypes.DoubleQuote, '"', 22),
            t(TokenTypes.EOF, "", 23),
        ]);
    });

    test("should tokenize spread expressions in embedded values", () => {
        expectTokens('"${...["hello", "world"]}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.Spread, "...", 3),
            t(TokenTypes.LeftSquareBracket, "[", 6),
            t(TokenTypes.DoubleQuote, '"', 7),
            t(TokenTypes.Text, "hello", 8),
            t(TokenTypes.DoubleQuote, '"', 13),
            t(TokenTypes.Comma, ",", 14),
            t(TokenTypes.DoubleQuote, '"', 16),
            t(TokenTypes.Text, "world", 17),
            t(TokenTypes.DoubleQuote, '"', 22),
            t(TokenTypes.RightSquareBracket, "]", 23),
            t(TokenTypes.RightCurlyBrace, "}", 24),
            t(TokenTypes.DoubleQuote, '"', 25),
            t(TokenTypes.EOF, "", 26),
        ]);
    });

    test("should tokenize alternatives expressions in embedded values", () => {
        expectTokens('"${(true => "ok" | "not ok")}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftParen, "(", 3),
            t(TokenTypes.Boolean, "true", 4),
            t(TokenTypes.Arrow, "=>", 9),
            t(TokenTypes.DoubleQuote, '"', 12),
            t(TokenTypes.Text, "ok", 13),
            t(TokenTypes.DoubleQuote, '"', 15),
            t(TokenTypes.Pipe, "|", 17),
            t(TokenTypes.DoubleQuote, '"', 19),
            t(TokenTypes.Text, "not ok", 20),
            t(TokenTypes.DoubleQuote, '"', 26),
            t(TokenTypes.RightParen, ")", 27),
            t(TokenTypes.RightCurlyBrace, "}", 28),
            t(TokenTypes.DoubleQuote, '"', 29),
            t(TokenTypes.EOF, "", 30),
        ]);
    });

    test("should tokenize modifiers in embedded values", () => {
        expectTokens('"${string(true)}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.Identifier, "string", 3),
            t(TokenTypes.LeftParen, "(", 9),
            t(TokenTypes.Boolean, "true", 10),
            t(TokenTypes.RightParen, ")", 14),
            t(TokenTypes.RightCurlyBrace, "}", 15),
            t(TokenTypes.DoubleQuote, '"', 16),
            t(TokenTypes.EOF, "", 17),
        ]);
    });

    test("should tokenize variable keys in embedded values", () => {
        expectTokens(
            '"${$foo} ${$foo.bar} ${$foo.bar[0]} ${$foo[0]} ${$foo[0][1]} ${$foo.bar[0].baz}"',
            [
                t(TokenTypes.DoubleQuote, '"', 0),
                t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
                t(TokenTypes.MutableVar, "$foo", 3),
                t(TokenTypes.RightCurlyBrace, "}", 7),
                t(TokenTypes.Text, " ", 8),
                t(TokenTypes.DollarLeftCurlyBrace, "${", 9),
                t(TokenTypes.MutableVar, "$foo", 11),
                t(TokenTypes.Dot, ".", 15),
                t(TokenTypes.Identifier, "bar", 16),
                t(TokenTypes.RightCurlyBrace, "}", 19),
                t(TokenTypes.Text, " ", 20),
                t(TokenTypes.DollarLeftCurlyBrace, "${", 21),
                t(TokenTypes.MutableVar, "$foo", 23),
                t(TokenTypes.Dot, ".", 27),
                t(TokenTypes.Identifier, "bar", 28),
                t(TokenTypes.LeftSquareBracket, "[", 31),
                t(TokenTypes.Integer, "0", 32),
                t(TokenTypes.RightSquareBracket, "]", 33),
                t(TokenTypes.RightCurlyBrace, "}", 34),
                t(TokenTypes.Text, " ", 35),
                t(TokenTypes.DollarLeftCurlyBrace, "${", 36),
                t(TokenTypes.MutableVar, "$foo", 38),
                t(TokenTypes.LeftSquareBracket, "[", 42),
                t(TokenTypes.Integer, "0", 43),
                t(TokenTypes.RightSquareBracket, "]", 44),
                t(TokenTypes.RightCurlyBrace, "}", 45),
                t(TokenTypes.Text, " ", 46),
                t(TokenTypes.DollarLeftCurlyBrace, "${", 47),
                t(TokenTypes.MutableVar, "$foo", 49),
                t(TokenTypes.LeftSquareBracket, "[", 53),
                t(TokenTypes.Integer, "0", 54),
                t(TokenTypes.RightSquareBracket, "]", 55),
                t(TokenTypes.LeftSquareBracket, "[", 56),
                t(TokenTypes.Integer, "1", 57),
                t(TokenTypes.RightSquareBracket, "]", 58),
                t(TokenTypes.RightCurlyBrace, "}", 59),
                t(TokenTypes.Text, " ", 60),
                t(TokenTypes.DollarLeftCurlyBrace, "${", 61),
                t(TokenTypes.MutableVar, "$foo", 63),
                t(TokenTypes.Dot, ".", 67),
                t(TokenTypes.Identifier, "bar", 68),
                t(TokenTypes.LeftSquareBracket, "[", 71),
                t(TokenTypes.Integer, "0", 72),
                t(TokenTypes.RightSquareBracket, "]", 73),
                t(TokenTypes.Dot, ".", 74),
                t(TokenTypes.Identifier, "baz", 75),
                t(TokenTypes.RightCurlyBrace, "}", 78),
                t(TokenTypes.DoubleQuote, '"', 79),
                t(TokenTypes.EOF, "", 80),
            ],
        );
    });

    test("should tokenize nested embedded values", () => {
        expectTokens('"left ${"""${"${"deeply nested"}"}"""} right"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "left ", 1),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 6),
            t(TokenTypes.TripleQuote, '"""', 8),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 11),
            t(TokenTypes.DoubleQuote, '"', 13),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 14),
            t(TokenTypes.DoubleQuote, '"', 16),
            t(TokenTypes.Text, "deeply nested", 17),
            t(TokenTypes.DoubleQuote, '"', 30),
            t(TokenTypes.RightCurlyBrace, "}", 31),
            t(TokenTypes.DoubleQuote, '"', 32),
            t(TokenTypes.RightCurlyBrace, "}", 33),
            t(TokenTypes.TripleQuote, '"""', 34),
            t(TokenTypes.RightCurlyBrace, "}", 37),
            t(TokenTypes.Text, " right", 38),
            t(TokenTypes.DoubleQuote, '"', 44),
            t(TokenTypes.EOF, "", 45),
        ]);
    });

    test("should handle embedded values in multi-line strings", () => {
        expectTokens('"""multi${"-line"}"""', [
            t(TokenTypes.TripleQuote, '"""', 0),
            t(TokenTypes.Text, "multi", 3),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 8),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.Text, "-line", 11),
            t(TokenTypes.DoubleQuote, '"', 16),
            t(TokenTypes.RightCurlyBrace, "}", 17),
            t(TokenTypes.TripleQuote, '"""', 18),
            t(TokenTypes.EOF, "", 21),
        ]);
    });

    test("should handle embedded values surrounded by string content", () => {
        expectTokens('"outer ${$var} text"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "outer ", 1),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 7),
            t(TokenTypes.MutableVar, "$var", 9),
            t(TokenTypes.RightCurlyBrace, "}", 13),
            t(TokenTypes.Text, " text", 14),
            t(TokenTypes.DoubleQuote, '"', 19),
            t(TokenTypes.EOF, "", 20),
        ]);
    });

    test("should not treat ${ with an escaped dollar sign as an embedded value", () => {
        expectTokens(String.raw`"\${not_embedded}"`, [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.EscapeSequence, "\\$", 1),
            t(TokenTypes.Text, "{not_embedded}", 3),
            t(TokenTypes.DoubleQuote, '"', 17),
            t(TokenTypes.EOF, "", 18),
        ]);
    });
});

describe("Complex scenarios", () => {
    test("should handle comment at end of line", () => {
        expectTokens('key = "value" // comment', [
            t(TokenTypes.Identifier, "key", 0),
            t(TokenTypes.AssignOp, "=", 4),
            t(TokenTypes.DoubleQuote, '"', 6),
            t(TokenTypes.Text, "value", 7),
            t(TokenTypes.DoubleQuote, '"', 12),
            t(TokenTypes.Comment, "//", 14),
            t(TokenTypes.Text, " comment", 16),
            t(TokenTypes.EOF, "", 24),
        ]);
    });

    test("should capture all characters as string content when missing closing quotes for single line strings", () => {
        expectTokens('"all string content { } [ ] = << < // $', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "all string content { } [ ] = << < // $", 1),
            t(TokenTypes.EOF, "", 39),
        ]);
    });

    test("should capture all characters as string content when missing closing triple quotes for multi line strings", () => {
        expectTokens('"""all string content { } [ ] = << < // $ " after quotation', [
            t(TokenTypes.TripleQuote, '"""', 0),
            t(TokenTypes.Text, "all string content { } [ ] = << < // $ ", 3),
            t(TokenTypes.Illegal, '"', 42),
            t(TokenTypes.Text, " after quotation", 43),
            t(TokenTypes.EOF, "", 59),
        ]);
    });

    test("should attempt to tokenize all characters as their actual type instead of string content when the closing brace is missing for embedded values", () => {
        expectTokens('"string content ${{} [] = << , " technically inside another string', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "string content ", 1),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 16),
            t(TokenTypes.LeftCurlyBrace, "{", 18),
            t(TokenTypes.RightCurlyBrace, "}", 19),
            t(TokenTypes.LeftSquareBracket, "[", 21),
            t(TokenTypes.RightSquareBracket, "]", 22),
            t(TokenTypes.AssignOp, "=", 24),
            t(TokenTypes.AppendOp, "<<", 26),
            t(TokenTypes.Comma, ",", 29),
            t(TokenTypes.DoubleQuote, '"', 31),
            t(TokenTypes.Text, " technically inside another string", 32),
            t(TokenTypes.EOF, "", 66),
        ]);
    });

    test("should correctly tokenize deeply nested embedded values and blocks", () => {
        expectTokens('"${{ foo { bar = """${{ baz { key = "value" } }}""" } }}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftCurlyBrace, "{", 3),
            t(TokenTypes.Identifier, "foo", 5),
            t(TokenTypes.LeftCurlyBrace, "{", 9),
            t(TokenTypes.Identifier, "bar", 11),
            t(TokenTypes.AssignOp, "=", 15),
            t(TokenTypes.TripleQuote, '"""', 17),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 20),
            t(TokenTypes.LeftCurlyBrace, "{", 22),
            t(TokenTypes.Identifier, "baz", 24),
            t(TokenTypes.LeftCurlyBrace, "{", 28),
            t(TokenTypes.Identifier, "key", 30),
            t(TokenTypes.AssignOp, "=", 34),
            t(TokenTypes.DoubleQuote, '"', 36),
            t(TokenTypes.Text, "value", 37),
            t(TokenTypes.DoubleQuote, '"', 42),
            t(TokenTypes.RightCurlyBrace, "}", 44),
            t(TokenTypes.RightCurlyBrace, "}", 46),
            t(TokenTypes.RightCurlyBrace, "}", 47),
            t(TokenTypes.TripleQuote, '"""', 48),
            t(TokenTypes.RightCurlyBrace, "}", 52),
            t(TokenTypes.RightCurlyBrace, "}", 54),
            t(TokenTypes.RightCurlyBrace, "}", 55),
            t(TokenTypes.DoubleQuote, '"', 56),
            t(TokenTypes.EOF, "", 57),
        ]);
    });
});

describe("Blocks", () => {
    test("should tokenize blocks", () => {
        expectTokens('{ foo = "bar" }', [
            t(TokenTypes.LeftCurlyBrace, "{", 0),
            t(TokenTypes.Identifier, "foo", 2),
            t(TokenTypes.AssignOp, "=", 6),
            t(TokenTypes.DoubleQuote, '"', 8),
            t(TokenTypes.Text, "bar", 9),
            t(TokenTypes.DoubleQuote, '"', 12),
            t(TokenTypes.RightCurlyBrace, "}", 14),
            t(TokenTypes.EOF, "", 15),
        ]);
    });

    test("should tokenize semi colons and trailing semi colons", () => {
        expectTokens('{ foo = "bar"; bar = "baz"; }', [
            t(TokenTypes.LeftCurlyBrace, "{", 0),
            t(TokenTypes.Identifier, "foo", 2),
            t(TokenTypes.AssignOp, "=", 6),
            t(TokenTypes.DoubleQuote, '"', 8),
            t(TokenTypes.Text, "bar", 9),
            t(TokenTypes.DoubleQuote, '"', 12),
            t(TokenTypes.Semicolon, ";", 13),
            t(TokenTypes.Identifier, "bar", 15),
            t(TokenTypes.AssignOp, "=", 19),
            t(TokenTypes.DoubleQuote, '"', 21),
            t(TokenTypes.Text, "baz", 22),
            t(TokenTypes.DoubleQuote, '"', 25),
            t(TokenTypes.Semicolon, ";", 26),
            t(TokenTypes.RightCurlyBrace, "}", 28),
            t(TokenTypes.EOF, "", 29),
        ]);
    });

    test("should tokenize nested blocks", () => {
        expectTokens('{ foo { bar { baz = "value" } } }', [
            t(TokenTypes.LeftCurlyBrace, "{", 0),
            t(TokenTypes.Identifier, "foo", 2),
            t(TokenTypes.LeftCurlyBrace, "{", 6),
            t(TokenTypes.Identifier, "bar", 8),
            t(TokenTypes.LeftCurlyBrace, "{", 12),
            t(TokenTypes.Identifier, "baz", 14),
            t(TokenTypes.AssignOp, "=", 18),
            t(TokenTypes.DoubleQuote, '"', 20),
            t(TokenTypes.Text, "value", 21),
            t(TokenTypes.DoubleQuote, '"', 26),
            t(TokenTypes.RightCurlyBrace, "}", 28),
            t(TokenTypes.RightCurlyBrace, "}", 30),
            t(TokenTypes.RightCurlyBrace, "}", 32),
            t(TokenTypes.EOF, "", 33),
        ]);
    });

    test("should correctly tokenize blocks inside modifiers", () => {
        expectTokens('modifier({ foo = "bar" })', [
            t(TokenTypes.Identifier, "modifier", 0),
            t(TokenTypes.LeftParen, "(", 8),
            t(TokenTypes.LeftCurlyBrace, "{", 9),
            t(TokenTypes.Identifier, "foo", 11),
            t(TokenTypes.AssignOp, "=", 15),
            t(TokenTypes.DoubleQuote, '"', 17),
            t(TokenTypes.Text, "bar", 18),
            t(TokenTypes.DoubleQuote, '"', 21),
            t(TokenTypes.RightCurlyBrace, "}", 23),
            t(TokenTypes.RightParen, ")", 24),
            t(TokenTypes.EOF, "", 25),
        ]);
    });

    test("should correctly tokenize blocks inside alternatives", () => {
        expectTokens('({ foo = "bar" } | true)', [
            t(TokenTypes.LeftParen, "(", 0),
            t(TokenTypes.LeftCurlyBrace, "{", 1),
            t(TokenTypes.Identifier, "foo", 3),
            t(TokenTypes.AssignOp, "=", 7),
            t(TokenTypes.DoubleQuote, '"', 9),
            t(TokenTypes.Text, "bar", 10),
            t(TokenTypes.DoubleQuote, '"', 13),
            t(TokenTypes.RightCurlyBrace, "}", 15),
            t(TokenTypes.Pipe, "|", 17),
            t(TokenTypes.Boolean, "true", 19),
            t(TokenTypes.RightParen, ")", 23),
            t(TokenTypes.EOF, "", 24),
        ]);
    });

    test("should correctly tokenize blocks inside embedded values", () => {
        expectTokens('"${{ foo = "bar" }}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftCurlyBrace, "{", 3),
            t(TokenTypes.Identifier, "foo", 5),
            t(TokenTypes.AssignOp, "=", 9),
            t(TokenTypes.DoubleQuote, '"', 11),
            t(TokenTypes.Text, "bar", 12),
            t(TokenTypes.DoubleQuote, '"', 15),
            t(TokenTypes.RightCurlyBrace, "}", 17),
            t(TokenTypes.RightCurlyBrace, "}", 18),
            t(TokenTypes.DoubleQuote, '"', 19),
            t(TokenTypes.EOF, "", 20),
        ]);
    });

    test("should correctly tokenize deeply nested blocks inside embedded values", () => {
        expectTokens('"${{ foo { bar { baz { key = "value" } } } }}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftCurlyBrace, "{", 3),
            t(TokenTypes.Identifier, "foo", 5),
            t(TokenTypes.LeftCurlyBrace, "{", 9),
            t(TokenTypes.Identifier, "bar", 11),
            t(TokenTypes.LeftCurlyBrace, "{", 15),
            t(TokenTypes.Identifier, "baz", 17),
            t(TokenTypes.LeftCurlyBrace, "{", 21),
            t(TokenTypes.Identifier, "key", 23),
            t(TokenTypes.AssignOp, "=", 27),
            t(TokenTypes.DoubleQuote, '"', 29),
            t(TokenTypes.Text, "value", 30),
            t(TokenTypes.DoubleQuote, '"', 35),
            t(TokenTypes.RightCurlyBrace, "}", 37),
            t(TokenTypes.RightCurlyBrace, "}", 39),
            t(TokenTypes.RightCurlyBrace, "}", 41),
            t(TokenTypes.RightCurlyBrace, "}", 43),
            t(TokenTypes.RightCurlyBrace, "}", 44),
            t(TokenTypes.DoubleQuote, '"', 45),
            t(TokenTypes.EOF, "", 46),
        ]);
    });
});

describe("Arrays", () => {
    test("should tokenize arrays", () => {
        expectTokens("[1, true, null]", [
            t(TokenTypes.LeftSquareBracket, "[", 0),
            t(TokenTypes.Integer, "1", 1),
            t(TokenTypes.Comma, ",", 2),
            t(TokenTypes.Boolean, "true", 4),
            t(TokenTypes.Comma, ",", 8),
            t(TokenTypes.Null, "null", 10),
            t(TokenTypes.RightSquareBracket, "]", 14),
            t(TokenTypes.EOF, "", 15),
        ]);
    });

    test("should tokenize nested arrays", () => {
        expectTokens('[[[["first"], "second"], "third"], true, [false, ["inside", "nested"]]]', [
            t(TokenTypes.LeftSquareBracket, "[", 0),
            t(TokenTypes.LeftSquareBracket, "[", 1),
            t(TokenTypes.LeftSquareBracket, "[", 2),
            t(TokenTypes.LeftSquareBracket, "[", 3),
            t(TokenTypes.DoubleQuote, '"', 4),
            t(TokenTypes.Text, "first", 5),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.RightSquareBracket, "]", 11),
            t(TokenTypes.Comma, ",", 12),
            t(TokenTypes.DoubleQuote, '"', 14),
            t(TokenTypes.Text, "second", 15),
            t(TokenTypes.DoubleQuote, '"', 21),
            t(TokenTypes.RightSquareBracket, "]", 22),
            t(TokenTypes.Comma, ",", 23),
            t(TokenTypes.DoubleQuote, '"', 25),
            t(TokenTypes.Text, "third", 26),
            t(TokenTypes.DoubleQuote, '"', 31),
            t(TokenTypes.RightSquareBracket, "]", 32),
            t(TokenTypes.Comma, ",", 33),
            t(TokenTypes.Boolean, "true", 35),
            t(TokenTypes.Comma, ",", 39),
            t(TokenTypes.LeftSquareBracket, "[", 41),
            t(TokenTypes.Boolean, "false", 42),
            t(TokenTypes.Comma, ",", 47),
            t(TokenTypes.LeftSquareBracket, "[", 49),
            t(TokenTypes.DoubleQuote, '"', 50),
            t(TokenTypes.Text, "inside", 51),
            t(TokenTypes.DoubleQuote, '"', 57),
            t(TokenTypes.Comma, ",", 58),
            t(TokenTypes.DoubleQuote, '"', 60),
            t(TokenTypes.Text, "nested", 61),
            t(TokenTypes.DoubleQuote, '"', 67),
            t(TokenTypes.RightSquareBracket, "]", 68),
            t(TokenTypes.RightSquareBracket, "]", 69),
            t(TokenTypes.RightSquareBracket, "]", 70),
            t(TokenTypes.EOF, "", 71),
        ]);
    });

    test("should tokenize trailing commas", () => {
        expectTokens('["value",]', [
            t(TokenTypes.LeftSquareBracket, "[", 0),
            t(TokenTypes.DoubleQuote, '"', 1),
            t(TokenTypes.Text, "value", 2),
            t(TokenTypes.DoubleQuote, '"', 7),
            t(TokenTypes.Comma, ",", 8),
            t(TokenTypes.RightSquareBracket, "]", 9),
            t(TokenTypes.EOF, "", 10),
        ]);
    });

    test("should correctly tokenize arrays inside modifiers", () => {
        expectTokens('modifier(["foo", "bar"])', [
            t(TokenTypes.Identifier, "modifier", 0),
            t(TokenTypes.LeftParen, "(", 8),
            t(TokenTypes.LeftSquareBracket, "[", 9),
            t(TokenTypes.DoubleQuote, '"', 10),
            t(TokenTypes.Text, "foo", 11),
            t(TokenTypes.DoubleQuote, '"', 14),
            t(TokenTypes.Comma, ",", 15),
            t(TokenTypes.DoubleQuote, '"', 17),
            t(TokenTypes.Text, "bar", 18),
            t(TokenTypes.DoubleQuote, '"', 21),
            t(TokenTypes.RightSquareBracket, "]", 22),
            t(TokenTypes.RightParen, ")", 23),
            t(TokenTypes.EOF, "", 24),
        ]);
    });

    test("should correctly tokenize arrays inside alternatives", () => {
        expectTokens('(["foo", "bar"] | true)', [
            t(TokenTypes.LeftParen, "(", 0),
            t(TokenTypes.LeftSquareBracket, "[", 1),
            t(TokenTypes.DoubleQuote, '"', 2),
            t(TokenTypes.Text, "foo", 3),
            t(TokenTypes.DoubleQuote, '"', 6),
            t(TokenTypes.Comma, ",", 7),
            t(TokenTypes.DoubleQuote, '"', 9),
            t(TokenTypes.Text, "bar", 10),
            t(TokenTypes.DoubleQuote, '"', 13),
            t(TokenTypes.RightSquareBracket, "]", 14),
            t(TokenTypes.Pipe, "|", 16),
            t(TokenTypes.Boolean, "true", 18),
            t(TokenTypes.RightParen, ")", 22),
            t(TokenTypes.EOF, "", 23),
        ]);
    });

    test("should correctly tokenize arrays inside embedded values", () => {
        expectTokens('"${["foo"]}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftSquareBracket, "[", 3),
            t(TokenTypes.DoubleQuote, '"', 4),
            t(TokenTypes.Text, "foo", 5),
            t(TokenTypes.DoubleQuote, '"', 8),
            t(TokenTypes.RightSquareBracket, "]", 9),
            t(TokenTypes.RightCurlyBrace, "}", 10),
            t(TokenTypes.DoubleQuote, '"', 11),
            t(TokenTypes.EOF, "", 12),
        ]);
    });

    test("should correctly tokenize deeply nested arrays inside embedded values", () => {
        expectTokens('"${["foo", ["bar",], ["baz", [null]]]}"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.DollarLeftCurlyBrace, "${", 1),
            t(TokenTypes.LeftSquareBracket, "[", 3),
            t(TokenTypes.DoubleQuote, '"', 4),
            t(TokenTypes.Text, "foo", 5),
            t(TokenTypes.DoubleQuote, '"', 8),
            t(TokenTypes.Comma, ",", 9),
            t(TokenTypes.LeftSquareBracket, "[", 11),
            t(TokenTypes.DoubleQuote, '"', 12),
            t(TokenTypes.Text, "bar", 13),
            t(TokenTypes.DoubleQuote, '"', 16),
            t(TokenTypes.Comma, ",", 17),
            t(TokenTypes.RightSquareBracket, "]", 18),
            t(TokenTypes.Comma, ",", 19),
            t(TokenTypes.LeftSquareBracket, "[", 21),
            t(TokenTypes.DoubleQuote, '"', 22),
            t(TokenTypes.Text, "baz", 23),
            t(TokenTypes.DoubleQuote, '"', 26),
            t(TokenTypes.Comma, ",", 27),
            t(TokenTypes.LeftSquareBracket, "[", 29),
            t(TokenTypes.Null, "null", 30),
            t(TokenTypes.RightSquareBracket, "]", 34),
            t(TokenTypes.RightSquareBracket, "]", 35),
            t(TokenTypes.RightSquareBracket, "]", 36),
            t(TokenTypes.RightCurlyBrace, "}", 37),
            t(TokenTypes.DoubleQuote, '"', 38),
            t(TokenTypes.EOF, "", 39),
        ]);
    });
});

describe("Position tracking", () => {
    test("should track row and column for single line", () => {
        expectTokens("abc = 123", [
            t(TokenTypes.Identifier, "abc", 0),
            t(TokenTypes.AssignOp, "=", 4),
            t(TokenTypes.Integer, "123", 6),
            t(TokenTypes.EOF, "", 9),
        ]);
    });

    test("should track row across newlines", () => {
        expectTokens("line1\nline2", [
            t(TokenTypes.Identifier, "line1", 0),
            t(TokenTypes.Newline, "\n", 5),
            t(TokenTypes.Identifier, "line2", 6),
            t(TokenTypes.EOF, "", 11),
        ]);
    });

    test("should reset column after newline", () => {
        expectTokens("abc\ndef", [
            t(TokenTypes.Identifier, "abc", 0),
            t(TokenTypes.Newline, "\n", 3),
            t(TokenTypes.Identifier, "def", 4),
            t(TokenTypes.EOF, "", 7),
        ]);
    });

    test("should handle CRLF properly in position tracking", () => {
        expectTokens("line1\r\nline2", [
            t(TokenTypes.Identifier, "line1", 0),
            t(TokenTypes.Newline, "\r\n", 5),
            t(TokenTypes.Identifier, "line2", 7),
            t(TokenTypes.EOF, "", 12),
        ]);
    });
});

describe("Edge cases", () => {
    test("should handle empty input", () => {
        expectTokens("", [t(TokenTypes.EOF, "", 0)]);
    });

    test("skips one leading byte order mark", () => {
        expectTokens("\uFEFFhost", [t(TokenTypes.Identifier, "host", 1), t(TokenTypes.EOF, "", 5)]);
    });

    test("rejects a byte order mark outside strings and comments", () => {
        expectTokens("a=\uFEFF1", [
            t(TokenTypes.Identifier, "a", 0),
            t(TokenTypes.AssignOp, "=", 1),
            t(TokenTypes.Illegal, "\uFEFF", 2),
            t(TokenTypes.Integer, "1", 3),
            t(TokenTypes.EOF, "", 4),
        ]);
    });

    test("allows a byte order mark inside strings and comments", () => {
        expectTokens('"a\uFEFFb"', [
            t(TokenTypes.DoubleQuote, '"', 0),
            t(TokenTypes.Text, "a\uFEFFb", 1),
            t(TokenTypes.DoubleQuote, '"', 4),
            t(TokenTypes.EOF, "", 5),
        ]);
        expectTokens("// a\uFEFFb", [
            t(TokenTypes.Comment, "//", 0),
            t(TokenTypes.Text, " a\uFEFFb", 2),
            t(TokenTypes.EOF, "", 6),
        ]);
    });

    test("should handle only whitespace", () => {
        expectTokens("   \t   ", [t(TokenTypes.EOF, "", 7)]);
    });

    test("should handle only comments", () => {
        expectTokens("// just a comment\n// and another comment", [
            t(TokenTypes.Comment, "//", 0),
            t(TokenTypes.Text, " just a comment", 2),
            t(TokenTypes.Newline, "\n", 17),
            t(TokenTypes.Comment, "//", 18),
            t(TokenTypes.Text, " and another comment", 20),
            t(TokenTypes.EOF, "", 40),
        ]);
    });
});

describe("Lexer options", () => {
    test("creates no tokens for comments by default", () => {
        expectTokens(
            "// one\na = 1// two\r\n// three",
            [
                t(TokenTypes.Newline, "\n", 6),
                t(TokenTypes.Identifier, "a", 7),
                t(TokenTypes.AssignOp, "=", 9),
                t(TokenTypes.Integer, "1", 11),
                t(TokenTypes.Newline, "\r\n", 18),
                t(TokenTypes.EOF, "", 28),
            ],
            {},
        );
    });

    test("reports illegal characters in comments that get no tokens", () => {
        const source = "// a\x07b\x08\na";
        const { tokens, diagnostics } = new Lexer(source, { recover: true }).tokenize();

        expect(() => new Lexer(source).tokenize()).toThrow(/in a comment/);
        expect(tokens.map((token) => token.type)).toStrictEqual(["Newline", "Identifier", "EOF"]);
        expect(diagnostics).toStrictEqual(
            new Lexer(source, { recover: true, comments: true }).tokenize().diagnostics,
        );
    });

    test("throws on an illegal token by default", () => {
        expect(() => new Lexer("\x00").tokenize()).toThrow(/Unexpected character/);
        expect(() => new Lexer("\x00").nextToken()).toThrow(/Unexpected character/);
    });

    test("collects illegal tokens when recover is true", () => {
        expectTokens("\x00", [t(TokenTypes.Illegal, "\x00", 0), t(TokenTypes.EOF, "", 1)], {
            recover: true,
        });
    });

    test("throws on the illegal token after earlier tokens have been returned via nextToken", () => {
        const lexer = new Lexer("ident \x00");

        assertTokens([lexer.nextToken()], [t(TokenTypes.Identifier, "ident", 0)]);
        expect(() => lexer.nextToken()).toThrow(/Unexpected character/);
    });

    test("collects illegal tokens when recover is true even when using nextToken", () => {
        const lexer = new Lexer("\x00", { recover: true });

        assertTokens(
            [lexer.nextToken(), lexer.nextToken()],
            [t(TokenTypes.Illegal, "\x00", 0), t(TokenTypes.EOF, "", 1)],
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
            if (token.type === TokenTypes.EOF) {
                break;
            }
        }

        expect(tokens.some((token) => token.type === TokenTypes.Illegal)).toBe(true);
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
