import { describe, expect, test } from "vitest";
import { BconfError } from "../diagnostics/index.js";
import { Parser, parseStrict } from "./parser.js";
import { Lexer, TokenTypes, type Token, type TokenType } from "../lexer/index.js";
import {
    createArrayLiteralNode as array,
    createBadExpression,
    createBadStatement,
    createBlockLiteralNode as block,
    createBooleanLiteralNode as bool,
    createCommentNode as commentNode,
    createDirectiveNode as directive,
    createDocumentNode,
    createEmbeddedValueChunk as embedded,
    createEscapeSequenceChunk as escape,
    createFloatLiteralNode as float,
    createIdentifierNode as identifier,
    createIndexKeyComponent as index,
    createIntLiteralNode as int,
    createKeyPathNode as keyPath,
    createKeyValueNode as keyValue,
    createModifierNode as modifier,
    createNullLiteralNode as nullLiteral,
    createResolverBranchNode as branch,
    createResolverNode as resolver,
    createSpreadNode as spread,
    createStringLiteralNode as string,
    createTextChunk as text,
    createVariableKeyComponent as varKey,
    createVariablePathNode as variable,
} from "../ast/builders.js";
import type { CommentNode, DocumentNode, Statement } from "../ast/index.d.ts";
import type { Diagnostic, SourceLocation } from "../diagnostics/index.d.ts";

function getThrown(run: () => unknown): BconfError {
    try {
        run();
    } catch (error) {
        expect(error).toBeInstanceOf(BconfError);
        return error as BconfError;
    }

    throw new Error("Expected the callback to throw");
}

type Commented = {
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

type InnerCommented = {
    innerComments?: CommentNode[];
};

type DocumentCommented = {
    comments?: CommentNode[];
};

function parse(
    source: string,
    opts?: Parameters<typeof parseStrict>[1],
): ReturnType<typeof parseStrict> {
    return parseStrict(source, opts);
}

function parseRecovering(
    input: string,
    opts?: { filename?: string | undefined },
): { document: DocumentNode; diagnostics: Diagnostic[] } {
    const lexer = new Lexer(input, { ...opts, recover: true });
    const { tokens, diagnostics: lexerDiagnostics } = lexer.tokenize();
    const parser = new Parser(tokens, { ...opts, recover: true });
    const document = parser.parseDocument();
    const diagnostics = [...lexerDiagnostics, ...parser.diagnostics];
    diagnostics.sort((left, right) => (left.loc?.offset ?? -1) - (right.loc?.offset ?? -1));
    return { document, diagnostics };
}

function loc(offset: number, row = 1, col = offset + 1): SourceLocation {
    return { offset, row, col };
}

function locate(source: string, offset: number): SourceLocation {
    const lines = source.slice(0, offset).split("\n");
    const lastLine = lines[lines.length - 1] ?? "";

    return { offset, row: lines.length, col: Array.from(lastLine).length + 1 };
}

function comment(value: string, at: SourceLocation, invalid = false): CommentNode {
    const node = commentNode(value, at);

    if (invalid) {
        node.invalid = true;
    }

    return node;
}

function withLeading<T extends Commented>(node: T, ...comments: CommentNode[]): T {
    node.leadingComments = comments;
    return node;
}

function withTrailing<T extends Commented>(node: T, ...comments: CommentNode[]): T {
    node.trailingComments = comments;
    return node;
}

function withInner<T extends InnerCommented>(node: T, ...comments: CommentNode[]): T {
    node.innerComments = comments;
    return node;
}

function withComments<T extends DocumentCommented>(node: T, ...comments: CommentNode[]): T {
    node.comments = comments;
    return node;
}

function assertDocument(source: string, ...body: Statement[]): void {
    expect(parse(source)).toStrictEqual(createDocumentNode(body, loc(0)));
}

function assertRecoveringDocument(source: string, ...body: Statement[]): void {
    expect(parseRecovering(source).document).toStrictEqual(createDocumentNode(body, loc(0)));
}

function token(type: TokenType, literal: string, offset = 0): Token {
    return { type, literal, loc: loc(offset) };
}

describe("Documents", () => {
    test("parses an empty document", () => {
        assertDocument("");
    });

    test("parses a document containing only whitespace and newlines", () => {
        assertDocument("  \n\t\n");
    });

    test("parses a root document without curly braces", () => {
        const source = 'one = 1\ntwo = "two"\n';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("one", locate(source, 0))], locate(source, 0)),
                "=",
                int(1, locate(source, 6)),
                locate(source, 0),
            ),
            keyValue(
                keyPath([identifier("two", locate(source, 8))], locate(source, 8)),
                "=",
                string([text("two", locate(source, 15))], false, locate(source, 14)),
                locate(source, 8),
            ),
        );
    });

    test("does not treat a leading curly brace as a document wrapper", () => {
        expect(() => parse("{ one = 1 }")).toThrow(/Expected a statement/);
    });

    test("preserves statement order", () => {
        const source = "first = 1\nsecond = 2\nthird = 3\n";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("first", locate(source, 0))], locate(source, 0)),
                "=",
                int(1, locate(source, 8)),
                locate(source, 0),
            ),
            keyValue(
                keyPath([identifier("second", locate(source, 10))], locate(source, 10)),
                "=",
                int(2, locate(source, 19)),
                locate(source, 10),
            ),
            keyValue(
                keyPath([identifier("third", locate(source, 21))], locate(source, 21)),
                "=",
                int(3, locate(source, 29)),
                locate(source, 21),
            ),
        );
    });

    test("parses semicolon separated statements on one line", () => {
        assertDocument(
            "a = 1; b = 2; c = 3",
            keyValue(keyPath([identifier("a", loc(0))], loc(0)), "=", int(1, loc(4)), loc(0)),
            keyValue(keyPath([identifier("b", loc(7))], loc(7)), "=", int(2, loc(11)), loc(7)),
            keyValue(keyPath([identifier("c", loc(14))], loc(14)), "=", int(3, loc(18)), loc(14)),
        );
    });

    test("ignores empty statements", () => {
        const source = ";;;\na = 1\n;;\n";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("a", locate(source, 4))], locate(source, 4)),
                "=",
                int(1, locate(source, 8)),
                locate(source, 4),
            ),
        );
    });

    test("rejects an unexpected closing brace at the root", () => {
        expect(() => parse("}")).toThrow(/Expected a statement/);
    });
});

describe("Token streams", () => {
    test("can parse a pre-tokenized document", () => {
        const source = 'a = 1\nb = "two"\n';

        expect(new Parser(new Lexer(source).tokenize().tokens).parseDocument()).toStrictEqual(
            parse(source),
        );
    });

    test("throws by default and collects diagnostics with recover", () => {
        const { tokens } = new Lexer("value = ").tokenize();

        expect(() => new Parser(tokens).parseDocument()).toThrow(/Expected a value/);

        const parser = new Parser(tokens, { recover: true, filename: "main.bconf" });

        expect(parser.parseDocument().type).toBe("doc");
        expect(parser.diagnostics).toHaveLength(1);
        expect(parser.diagnostics[0]?.code).toBe("syntax.expected-value");
        expect(parser.diagnostics[0]?.filename).toBe("main.bconf");
    });

    test("parses a token stream that does not end with an explicit EOF token", () => {
        expect(
            new Parser([
                token(TokenTypes.Identifier, "key", 0),
                token(TokenTypes.AssignOp, "=", 4),
                token(TokenTypes.Integer, "1", 6),
            ]).parseDocument(),
        ).toStrictEqual(
            createDocumentNode(
                [
                    keyValue(
                        keyPath([identifier("key", loc(0))], loc(0)),
                        "=",
                        int(1, loc(6)),
                        loc(0),
                    ),
                ],
                loc(0),
            ),
        );
    });

    test("does not loop when a directive reaches the end of a token stream without EOF", () => {
        expect(
            new Parser([
                token(TokenTypes.Directive, "@directive", 0),
                token(TokenTypes.Identifier, "arg", 11),
            ]).parseDocument(),
        ).toStrictEqual(
            createDocumentNode(
                [directive("@directive", [identifier("arg", loc(11))], loc(0))],
                loc(0),
            ),
        );
    });

    test("reports a missing index integer at the end of a token stream", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "foo", 0),
            token(TokenTypes.LeftSquareBracket, "[", 3),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Expected an integer array index/);
    });

    test("reports a missing index closing bracket at the end of a token stream", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "foo", 0),
            token(TokenTypes.LeftSquareBracket, "[", 3),
            token(TokenTypes.Integer, "1", 4),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Expected `]` to close the array index/);
    });

    test("reports a missing modifier closing parenthesis at the end of a token stream", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "key", 0),
            token(TokenTypes.AssignOp, "=", 4),
            token(TokenTypes.Identifier, "trim", 6),
            token(TokenTypes.LeftParen, "(", 10),
            token(TokenTypes.Integer, "1", 11),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Unclosed modifier arguments/);
    });

    test("reports a missing spread source at the end of a token stream", () => {
        const parser = new Parser([token(TokenTypes.Spread, "...", 0)]);

        expect(() => parser.parseDocument()).toThrow(/Unexpected whitespace after `\.\.\.`/);
    });

    test("reports a missing array spread source", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "key", 0),
            token(TokenTypes.AssignOp, "=", 4),
            token(TokenTypes.LeftSquareBracket, "[", 6),
            token(TokenTypes.Spread, "...", 7),
            token(TokenTypes.RightSquareBracket, "]", 10),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Expected a value/);
    });

    test("reports an unterminated string at the end of a token stream", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "key", 0),
            token(TokenTypes.AssignOp, "=", 4),
            token(TokenTypes.DoubleQuote, '"', 6),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Unclosed string/);
    });

    test("reports an unterminated array at the end of a token stream", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "key", 0),
            token(TokenTypes.AssignOp, "=", 4),
            token(TokenTypes.LeftSquareBracket, "[", 6),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Unclosed array/);
    });

    test("reports an unterminated resolver at the end of a token stream", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "key", 0),
            token(TokenTypes.AssignOp, "=", 4),
            token(TokenTypes.LeftParen, "(", 6),
            token(TokenTypes.Integer, "1", 7),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Unclosed resolver/);
    });

    test("reports an unterminated block at the end of a token stream", () => {
        const parser = new Parser([
            token(TokenTypes.Identifier, "key", 0),
            token(TokenTypes.AssignOp, "=", 4),
            token(TokenTypes.LeftCurlyBrace, "{", 6),
        ]);

        expect(() => parser.parseDocument()).toThrow(/Unclosed block/);
    });
});

describe("Key-value pairs", () => {
    test("parses a simple key-value pair", () => {
        assertDocument(
            'key = "value"',
            keyValue(
                keyPath([identifier("key", loc(0))], loc(0)),
                "=",
                string([text("value", loc(7))], false, loc(6)),
                loc(0),
            ),
        );
    });

    test("parses conditional assignment", () => {
        assertDocument(
            'key ?= "value"',
            keyValue(
                keyPath([identifier("key", loc(0))], loc(0)),
                "?=",
                string([text("value", loc(8))], false, loc(7)),
                loc(0),
            ),
        );
    });

    test("parses append assignment", () => {
        assertDocument(
            'key << "value"',
            keyValue(
                keyPath([identifier("key", loc(0))], loc(0)),
                "<<",
                string([text("value", loc(8))], false, loc(7)),
                loc(0),
            ),
        );
    });

    test("parses block shorthand as an assignment to a block", () => {
        assertDocument(
            "config { port = 8080 }",
            keyValue(
                keyPath([identifier("config", loc(0))], loc(0)),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("port", loc(9))], loc(9)),
                            "=",
                            int(8080, loc(16)),
                            loc(9),
                        ),
                    ],
                    loc(7),
                ),
                loc(0),
            ),
        );
    });

    test("parses boolean shorthand as an assignment to true", () => {
        assertDocument(
            "enabled",
            keyValue(
                keyPath([identifier("enabled", loc(0))], loc(0)),
                "=",
                bool(true, loc(0)),
                loc(0),
            ),
        );
    });

    test("parses nested block shorthand", () => {
        assertDocument(
            "server { http { enabled } }",
            keyValue(
                keyPath([identifier("server", loc(0))], loc(0)),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("http", loc(9))], loc(9)),
                            "=",
                            block(
                                [
                                    keyValue(
                                        keyPath([identifier("enabled", loc(16))], loc(16)),
                                        "=",
                                        bool(true, loc(16)),
                                        loc(16),
                                    ),
                                ],
                                loc(14),
                            ),
                            loc(9),
                        ),
                    ],
                    loc(7),
                ),
                loc(0),
            ),
        );
    });

    test("parses a trailing semicolon after a key-value statement", () => {
        const source = "value = 1;";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                int(1, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("throws when a statement has no terminator", () => {
        expect(() => parse("a = 1 b = 2")).toThrow(/Expected a newline or semicolon/);
    });

    test("includes location information in errors", () => {
        expect(() => parse("a = 1 b = 2")).toThrow(/at 1:7/);
    });
});

describe("Keys", () => {
    test("allows boolean and null keywords as bare keys", () => {
        const source = "true = 1\nfalse = 2\nnull = 3\n";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("true", locate(source, 0))], locate(source, 0)),
                "=",
                int(1, locate(source, 7)),
                locate(source, 0),
            ),
            keyValue(
                keyPath([identifier("false", locate(source, 9))], locate(source, 9)),
                "=",
                int(2, locate(source, 17)),
                locate(source, 9),
            ),
            keyValue(
                keyPath([identifier("null", locate(source, 19))], locate(source, 19)),
                "=",
                int(3, locate(source, 26)),
                locate(source, 19),
            ),
        );
    });

    test("allows numeric identifiers as bare keys", () => {
        assertDocument(
            "1234 = true",
            keyValue(
                keyPath([identifier("1234", loc(0))], loc(0)),
                "=",
                bool(true, loc(7)),
                loc(0),
            ),
        );
    });

    test("parses quoted keys", () => {
        assertDocument(
            '"another key" = true',
            keyValue(
                keyPath([string([text("another key", loc(1))], false, loc(0))], loc(0)),
                "=",
                bool(true, loc(16)),
                loc(0),
            ),
        );
    });

    test("allows a quoted key containing only an embedded value", () => {
        const source = '"${$key}" = 1';

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [
                        string(
                            [
                                embedded(
                                    variable(
                                        [varKey("$key", false, locate(source, 3))],
                                        locate(source, 3),
                                    ),
                                    locate(source, 1),
                                ),
                            ],
                            false,
                            locate(source, 0),
                        ),
                    ],
                    locate(source, 0),
                ),
                "=",
                int(1, locate(source, 12)),
                locate(source, 0),
            ),
        );
    });

    test("parses quoted keys with embedded values", () => {
        assertDocument(
            '"${$prefix}_name" = true',
            keyValue(
                keyPath(
                    [
                        string(
                            [
                                embedded(
                                    variable([varKey("$prefix", false, loc(3))], loc(3)),
                                    loc(1),
                                ),
                                text("_name", loc(11)),
                            ],
                            false,
                            loc(0),
                        ),
                    ],
                    loc(0),
                ),
                "=",
                bool(true, loc(20)),
                loc(0),
            ),
        );
    });

    test("parses dotted key paths", () => {
        assertDocument(
            'a.b."c".d = true',
            keyValue(
                keyPath(
                    [
                        identifier("a", loc(0)),
                        identifier("b", loc(2)),
                        string([text("c", loc(5))], false, loc(4)),
                        identifier("d", loc(8)),
                    ],
                    loc(0),
                ),
                "=",
                bool(true, loc(12)),
                loc(0),
            ),
        );
    });

    test("flattens array indexes into the key path", () => {
        assertDocument(
            "foo[0][1] = true",
            keyValue(
                keyPath([identifier("foo", loc(0)), index(0, loc(3)), index(1, loc(6))], loc(0)),
                "=",
                bool(true, loc(12)),
                loc(0),
            ),
        );
    });

    test("parses boolean and numeric keys after a dot", () => {
        const source = "value.true.123 = 1";

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [
                        identifier("value", locate(source, 0)),
                        identifier("true", locate(source, 6)),
                        identifier("123", locate(source, 11)),
                    ],
                    locate(source, 0),
                ),
                "=",
                int(1, locate(source, 17)),
                locate(source, 0),
            ),
        );
    });

    test("parses dotted key paths with indexes on each segment", () => {
        assertDocument(
            "a[0].b[1].c = true",
            keyValue(
                keyPath(
                    [
                        identifier("a", loc(0)),
                        index(0, loc(1)),
                        identifier("b", loc(5)),
                        index(1, loc(6)),
                        identifier("c", loc(10)),
                    ],
                    loc(0),
                ),
                "=",
                bool(true, loc(14)),
                loc(0),
            ),
        );
    });

    test("parses negative and explicitly positive indexes", () => {
        assertDocument(
            "foo[-2][+3] = true",
            keyValue(
                keyPath([identifier("foo", loc(0)), index(-2, loc(3)), index(3, loc(7))], loc(0)),
                "=",
                bool(true, loc(14)),
                loc(0),
            ),
        );
    });

    test("parses signed indexes with underscores", () => {
        assertDocument(
            "foo[+1_000][-0] = true",
            keyValue(
                keyPath(
                    [identifier("foo", loc(0)), index(1000, loc(3)), index(-0, loc(11))],
                    loc(0),
                ),
                "=",
                bool(true, loc(18)),
                loc(0),
            ),
        );
    });

    test("parses a comment inside an index", () => {
        const source = "value[\n 0 // index\n] = 1";

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [
                        identifier("value", locate(source, 0)),
                        withTrailing(
                            index(0, locate(source, 5)),
                            comment("// index", locate(source, 10)),
                        ),
                    ],
                    locate(source, 0),
                ),
                "=",
                int(1, locate(source, 23)),
                locate(source, 0),
            ),
        );
    });

    test("parses a comment before an index integer", () => {
        const source = "value[// index\n 0] = 1";

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [
                        identifier("value", locate(source, 0)),
                        withLeading(
                            index(0, locate(source, 5)),
                            comment("// index", locate(source, 6)),
                        ),
                    ],
                    locate(source, 0),
                ),
                "=",
                int(1, locate(source, 21)),
                locate(source, 0),
            ),
        );
    });

    test("rejects a non-integer array index", () => {
        expect(() => parse("value[abc] = 1")).toThrow(/Expected an integer array index/);
    });

    test("rejects a float array index", () => {
        expect(() => parse("value[1.2] = 1")).toThrow(/Expected `\]` to close the array index/);
    });

    test("rejects an empty array index", () => {
        expect(() => parse("value[] = 1")).toThrow(/Expected an integer array index/);
    });

    test("rejects an unclosed array index", () => {
        expect(() => parse("value[0 = 1")).toThrow(/Expected `\]` to close the array index/);
    });

    test("rejects an index after a dot in a key path", () => {
        expect(() => parse("value.[0] = 1")).toThrow(/Expected a key but found/);
    });

    test("rejects a parenthesized value after a dot in a key path", () => {
        expect(() => parse("value.(a) = 1")).toThrow(/Expected a key but found/);
    });

    test("rejects a multi-line string after a dot in a key path", () => {
        expect(() => parse('value."""a""" = 1')).toThrow(/Expected a key but found/);
    });

    test("rejects a dot after a dot in a key path", () => {
        expect(() => parse("value..a = 1")).toThrow(/Expected a key but found/);
    });

    test("rejects a missing key after a dot at the end of input", () => {
        expect(() => parse("value.")).toThrow(/Expected a key but found end of input/);
    });

    test("rejects an empty quoted key", () => {
        expect(() => parse('"" = 1')).toThrow(/Quoted keys cannot be empty/);
    });

    test("rejects an empty quoted key after a dot", () => {
        expect(() => parse('value."" = 1')).toThrow(/Quoted keys cannot be empty/);
    });

    test("rejects an empty quoted key in a variable path", () => {
        expect(() => parse('value = $config.""')).toThrow(/Quoted keys cannot be empty/);
    });

    test("rejects whitespace before a dot in a key path", () => {
        expect(() => parse("a . b = 1")).toThrow(/Unexpected whitespace before `\.`/);
    });

    test("rejects whitespace after a dot in a key path", () => {
        expect(() => parse("a. b = 1")).toThrow(/Unexpected whitespace after `\.`/);
    });

    test("rejects whitespace before an index in a key path", () => {
        expect(() => parse("a [0] = 1")).toThrow(/Unexpected whitespace before `\[`/);
    });

    test("rejects whitespace between an index and a dot", () => {
        expect(() => parse("a[0] . b = 1")).toThrow(/Unexpected whitespace before `\.`/);
    });

    test("rejects a multi-line string as a key", () => {
        expect(() => parse('"""key""" = 1')).toThrow(/Expected a statement/);
    });
});

describe("Variables", () => {
    test("parses mutable variable keys", () => {
        assertDocument(
            "$foo = true",
            keyValue(
                keyPath([varKey("$foo", false, loc(0))], loc(0)),
                "=",
                bool(true, loc(7)),
                loc(0),
            ),
        );
    });

    test("parses constant variable keys", () => {
        assertDocument(
            "$$CONFIG = true",
            keyValue(
                keyPath([varKey("$$CONFIG", true, loc(0))], loc(0)),
                "=",
                bool(true, loc(11)),
                loc(0),
            ),
        );
    });

    test("parses dotted variable keys", () => {
        assertDocument(
            "$config.port = 8080",
            keyValue(
                keyPath([varKey("$config", false, loc(0)), identifier("port", loc(8))], loc(0)),
                "=",
                int(8080, loc(15)),
                loc(0),
            ),
        );
    });

    test("parses mutable variables", () => {
        const source = "value = $foo";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                variable([varKey("$foo", false, locate(source, 8))], locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses constants", () => {
        const source = "value = $$CONFIG";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                variable([varKey("$$CONFIG", true, locate(source, 8))], locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses property access", () => {
        const source = "value = $config.port";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                variable(
                    [
                        varKey("$config", false, locate(source, 8)),
                        identifier("port", locate(source, 16)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses index access", () => {
        const source = "value = $config.hosts[0]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                variable(
                    [
                        varKey("$config", false, locate(source, 8)),
                        identifier("hosts", locate(source, 16)),
                        index(0, locate(source, 21)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses chained property and index access", () => {
        const source = "value = $config.hosts[0].name";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                variable(
                    [
                        varKey("$config", false, locate(source, 8)),
                        identifier("hosts", locate(source, 16)),
                        index(0, locate(source, 21)),
                        identifier("name", locate(source, 25)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses quoted property access", () => {
        const source = 'value = $config."a key"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                variable(
                    [
                        varKey("$config", false, locate(source, 8)),
                        string([text("a key", locate(source, 17))], false, locate(source, 16)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("rejects an index after a dot in a variable path", () => {
        expect(() => parse("value = $config.[0]")).toThrow(/Expected a key but found/);
    });

    test("rejects whitespace before a dot in a variable path", () => {
        expect(() => parse("value = $a . b")).toThrow(/Unexpected whitespace before `\.`/);
    });

    test("rejects whitespace after a dot in a variable path", () => {
        expect(() => parse("value = $a. b")).toThrow(/Unexpected whitespace after `\.`/);
    });

    test("rejects whitespace before an index in a variable path", () => {
        expect(() => parse("value = $a [0]")).toThrow(/Unexpected whitespace before `\[`/);
    });

    test("rejects a parenthesized value after a dot in a variable path", () => {
        expect(() => parse("value = $config.(a)")).toThrow(/Expected a key but found/);
    });

    test("rejects a multi-line string after a dot in a variable path", () => {
        expect(() => parse('value = $config."""a"""')).toThrow(/Expected a key but found/);
    });
});

describe("Integers", () => {
    test("parses integers", () => {
        const source = "value = 42";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                int(42, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses negative integers", () => {
        const source = "value = -42";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                int(-42, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses explicitly positive integers", () => {
        const source = "value = +42";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                int(42, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses integers with underscores", () => {
        const source = "value = 1_000_000";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                int(1_000_000, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses explicitly positive integers with underscores", () => {
        const source = "value = +1_000";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                int(1000, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses negative integers with underscores", () => {
        const source = "value = -1_000";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                int(-1000, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("rejects a leading-zero number", () => {
        expect(() => parse("value = 07")).toThrow(
            /Expected `\(` immediately after the modifier name/,
        );
    });

    test("rejects consecutive number underscores", () => {
        expect(() => parse("value = 1__000")).toThrow(
            /Expected `\(` immediately after the modifier name/,
        );
    });
});

describe("Floats", () => {
    test("parses decimal floats", () => {
        const source = "value = 123.4";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(123.4, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses negative decimal floats", () => {
        const source = "value = -1.5";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(-1.5, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses exponent floats", () => {
        const source = "value = 1.2E10";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(1.2e10, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses negative exponent floats", () => {
        const source = "value = -2e-2";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(-2e-2, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses explicitly positive exponent floats", () => {
        const source = "value = 2e+2";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(2e2, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses floats with underscores in both parts", () => {
        const source = "value = 5_349.123_456";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(5349.123456, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses explicitly positive floats with underscores", () => {
        const source = "value = +5_349.123_456";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(5349.123456, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses negative floats with underscores", () => {
        const source = "value = -5_349.123_456";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(-5349.123456, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses leading zeros in the fractional part", () => {
        const sources = [
            { source: "value = 0.05", expected: 0.05 },
            { source: "value = 1.05", expected: 1.05 },
            { source: "value = 1.005e2", expected: 100.5 },
            { source: "value = 1.0_5", expected: 1.05 },
        ];

        for (const { source, expected } of sources) {
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    float(expected, locate(source, 8)),
                    locate(source, 0),
                ),
            );
        }
    });

    test("rejects numeric literals that overflow", () => {
        expect(() => parse("value = 1e400")).toThrow(/out of range/);
        expect(() => parse("value = -1e400")).toThrow(/out of range/);
    });

    test("accepts numeric literals that underflow", () => {
        const source = "value = 1e-400";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                float(0, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("does not combine a decimal point separated by whitespace", () => {
        expect(() => parse("value = 1 . 5")).toThrow(/Expected a newline or semicolon/);
    });

    test("rejects an exponent without a value", () => {
        expect(() => parse("value = 4e")).toThrow(
            /Expected `\(` immediately after the modifier name/,
        );
    });

    test("rejects a trailing decimal point", () => {
        expect(() => parse("value = 1.")).toThrow(/Expected a newline or semicolon/);
    });

    test("rejects a leading decimal point", () => {
        expect(() => parse("value = .5")).toThrow(/Expected a value/);
    });
});

describe("Booleans", () => {
    test("parses true", () => {
        const source = "value = true";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                bool(true, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses false", () => {
        const source = "value = false";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                bool(false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });
});

describe("Null", () => {
    test("parses null", () => {
        const source = "value = null";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                nullLiteral(locate(source, 8)),
                locate(source, 0),
            ),
        );
    });
});

describe("Strings", () => {
    test("parses single-line strings", () => {
        const source = 'value = "hello world"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([text("hello world", locate(source, 9))], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses empty strings", () => {
        const source = 'value = ""';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses multi-line strings", () => {
        const source = 'value = """line one\n\tline two"""';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([text("line one\n\tline two", locate(source, 11))], true, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("normalizes CRLF in multi-line strings", () => {
        const source = 'value = """line one\r\nline two"""';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([text("line one\nline two", locate(source, 11))], true, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses all simple escape sequences", () => {
        const source = String.raw`value = "\b\f\n\r\t\"\$\\"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string(
                    [
                        escape("\b", locate(source, 9)),
                        escape("\f", locate(source, 11)),
                        escape("\n", locate(source, 13)),
                        escape("\r", locate(source, 15)),
                        escape("\t", locate(source, 17)),
                        escape('"', locate(source, 19)),
                        escape("$", locate(source, 21)),
                        escape("\\", locate(source, 23)),
                    ],
                    false,
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("decodes short unicode escapes", () => {
        const source = String.raw`value = "\u0041"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([escape("A", locate(source, 9))], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("decodes hexadecimal escapes with lowercase letters", () => {
        const source = String.raw`value = "\u00e9"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([escape("é", locate(source, 9))], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("decodes long unicode escapes", () => {
        const source = String.raw`value = "\U0001F30D"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([escape("🌍", locate(source, 9))], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("keeps string text and escapes as separate chunks", () => {
        const source = String.raw`value = "hello\nworld"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string(
                    [
                        text("hello", locate(source, 9)),
                        escape("\n", locate(source, 14)),
                        text("world", locate(source, 16)),
                    ],
                    false,
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("allows unicode string content", () => {
        const source = 'value = "日本語 你好 🌍"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([text("日本語 你好 🌍", locate(source, 9))], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("treats a bare dollar sign as string content", () => {
        const source = 'value = "The total is $10.99"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([text("The total is $10.99", locate(source, 9))], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("throws for an invalid escape sequence", () => {
        expect(() => parse(String.raw`value = "\q"`)).toThrow(/Invalid escape sequence/);
    });

    test("throws for an unterminated string", () => {
        expect(() => parse('value = "unterminated')).toThrow(/Unclosed string/);
    });

    test("rejects an unescaped control character in a string", () => {
        expect(() => parse('value = "a\x01b"')).toThrow(/Unexpected character .* in a string/);
    });

    test("rejects an incomplete unicode escape", () => {
        expect(() => parse(String.raw`value = "\u"`)).toThrow(/Invalid escape sequence/);
    });

    test("rejects unicode escapes with too few digits", () => {
        expect(() => parse(String.raw`value = "\u00"`)).toThrow(/Invalid escape sequence/);
        expect(() => parse(String.raw`value = "\U001"`)).toThrow(/Invalid escape sequence/);
    });

    test("rejects unicode escapes for surrogate code points", () => {
        expect(() => parse(String.raw`value = "\uD800"`)).toThrow(/Invalid escape sequence/);
        expect(() => parse(String.raw`value = "\U0000DFFF"`)).toThrow(/Invalid escape sequence/);
    });

    test("rejects unicode escapes above the scalar range", () => {
        expect(() => parse(String.raw`value = "\U00110000"`)).toThrow(/Invalid escape sequence/);
    });

    describe("Embedded values", () => {
        test("parses a variable embedded in a string", () => {
            const source = 'value = "Hello, ${$name}!"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            text("Hello, ", locate(source, 9)),
                            embedded(
                                variable(
                                    [varKey("$name", false, locate(source, 18))],
                                    locate(source, 18),
                                ),
                                locate(source, 16),
                            ),
                            text("!", locate(source, 24)),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses a modifier embedded in a string", () => {
            const source = 'value = "${trim(" value ")}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                modifier(
                                    "trim",
                                    [
                                        string(
                                            [text(" value ", locate(source, 17))],
                                            false,
                                            locate(source, 16),
                                        ),
                                    ],
                                    locate(source, 11),
                                ),
                                locate(source, 9),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses a directive embedded in a string", () => {
            const source = 'value = "${@exec pwd}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                directive(
                                    "@exec",
                                    [identifier("pwd", locate(source, 17))],
                                    locate(source, 11),
                                ),
                                locate(source, 9),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses a resolver embedded in a string", () => {
            const source = 'value = "${(true => "yes" | "no")}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                resolver(
                                    [
                                        branch(
                                            string(
                                                [text("yes", locate(source, 21))],
                                                false,
                                                locate(source, 20),
                                            ),
                                            locate(source, 12),
                                            bool(true, locate(source, 12)),
                                        ),
                                        branch(
                                            string(
                                                [text("no", locate(source, 29))],
                                                false,
                                                locate(source, 28),
                                            ),
                                            locate(source, 28),
                                        ),
                                    ],
                                    locate(source, 11),
                                ),
                                locate(source, 9),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses nested strings inside embedded values", () => {
            const source = 'value = "${"nested ${"deeply nested"}"}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                string(
                                    [
                                        text("nested ", locate(source, 12)),
                                        embedded(
                                            string(
                                                [text("deeply nested", locate(source, 22))],
                                                false,
                                                locate(source, 21),
                                            ),
                                            locate(source, 19),
                                        ),
                                    ],
                                    false,
                                    locate(source, 11),
                                ),
                                locate(source, 9),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses multiple embedded values in one string", () => {
            const source = 'value = "${$a}-${$b}-${$c}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                variable(
                                    [varKey("$a", false, locate(source, 11))],
                                    locate(source, 11),
                                ),
                                locate(source, 9),
                            ),
                            text("-", locate(source, 14)),
                            embedded(
                                variable(
                                    [varKey("$b", false, locate(source, 17))],
                                    locate(source, 17),
                                ),
                                locate(source, 15),
                            ),
                            text("-", locate(source, 20)),
                            embedded(
                                variable(
                                    [varKey("$c", false, locate(source, 23))],
                                    locate(source, 23),
                                ),
                                locate(source, 21),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses embedded values in multi-line strings", () => {
            const source = 'value = """multi${"-line"}"""';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            text("multi", locate(source, 11)),
                            embedded(
                                string(
                                    [text("-line", locate(source, 19))],
                                    false,
                                    locate(source, 18),
                                ),
                                locate(source, 16),
                            ),
                        ],
                        true,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("supports whitespace inside an embedded value", () => {
            const source = 'value = "${  $name  }"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                variable(
                                    [varKey("$name", false, locate(source, 13))],
                                    locate(source, 13),
                                ),
                                locate(source, 9),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses a newline after an embedded value", () => {
            const source = 'value = "${\n $name\n}"';

            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                variable(
                                    [varKey("$name", false, locate(source, 13))],
                                    locate(source, 13),
                                ),
                                locate(source, 9),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("parses a comment inside an embedded value", () => {
            const source = 'value = "${ // c\n $name }"';

            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    string(
                        [
                            embedded(
                                withLeading(
                                    variable(
                                        [varKey("$name", false, locate(source, 18))],
                                        locate(source, 18),
                                    ),
                                    comment("// c", locate(source, 12)),
                                ),
                                locate(source, 9),
                            ),
                        ],
                        false,
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("rejects a block literal embedded in a string", () => {
            expect(() => parse('value = "${{ a = 1 }}"')).toThrow(
                /Embedded values cannot contain block or array literals/,
            );
        });
        test("rejects an array literal embedded in a string", () => {
            expect(() => parse('value = "${[1, 2]}"')).toThrow(
                /Embedded values cannot contain block or array literals/,
            );
        });
        test("rejects an empty embedded value", () => {
            expect(() => parse('value = "${}"')).toThrow(/Expected a value/);
        });
        test("rejects an unclosed embedded value", () => {
            expect(() => parse('value = "${$x"')).toThrow(
                /Expected `\}` to close the embedded value/,
            );
        });
    });
});

describe("Blocks", () => {
    test("parses an empty block", () => {
        const source = "value = {}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block([], locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses newline separated statements", () => {
        const source = 'value = {\n host = "localhost"\n port = 8080\n}';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("host", locate(source, 11))], locate(source, 11)),
                            "=",
                            string(
                                [text("localhost", locate(source, 19))],
                                false,
                                locate(source, 18),
                            ),
                            locate(source, 11),
                        ),
                        keyValue(
                            keyPath([identifier("port", locate(source, 31))], locate(source, 31)),
                            "=",
                            int(8080, locate(source, 38)),
                            locate(source, 31),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses semicolon separated statements", () => {
        const source = 'value = { host = "localhost"; port = 8080 }';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("host", locate(source, 10))], locate(source, 10)),
                            "=",
                            string(
                                [text("localhost", locate(source, 18))],
                                false,
                                locate(source, 17),
                            ),
                            locate(source, 10),
                        ),
                        keyValue(
                            keyPath([identifier("port", locate(source, 30))], locate(source, 30)),
                            "=",
                            int(8080, locate(source, 37)),
                            locate(source, 30),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses nested blocks", () => {
        const source = "value = {\n outer {\n  inner = true\n }\n}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("outer", locate(source, 11))], locate(source, 11)),
                            "=",
                            block(
                                [
                                    keyValue(
                                        keyPath(
                                            [identifier("inner", locate(source, 21))],
                                            locate(source, 21),
                                        ),
                                        "=",
                                        bool(true, locate(source, 29)),
                                        locate(source, 21),
                                    ),
                                ],
                                locate(source, 17),
                            ),
                            locate(source, 11),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses blocks inside arrays", () => {
        const source = 'value = [{"a" = 1}, { b = 2 }]';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        block(
                            [
                                keyValue(
                                    keyPath(
                                        [
                                            string(
                                                [text("a", locate(source, 11))],
                                                false,
                                                locate(source, 10),
                                            ),
                                        ],
                                        locate(source, 10),
                                    ),
                                    "=",
                                    int(1, locate(source, 16)),
                                    locate(source, 10),
                                ),
                            ],
                            locate(source, 9),
                        ),
                        block(
                            [
                                keyValue(
                                    keyPath(
                                        [identifier("b", locate(source, 22))],
                                        locate(source, 22),
                                    ),
                                    "=",
                                    int(2, locate(source, 26)),
                                    locate(source, 22),
                                ),
                            ],
                            locate(source, 20),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("consumes comments inside blocks", () => {
        const source = "value = {\n // a comment\n a = 1\n b = 2 // inline comment\n}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        withLeading(
                            keyValue(
                                keyPath([identifier("a", locate(source, 25))], locate(source, 25)),
                                "=",
                                int(1, locate(source, 29)),
                                locate(source, 25),
                            ),
                            comment("// a comment", locate(source, 11)),
                        ),
                        withTrailing(
                            keyValue(
                                keyPath([identifier("b", locate(source, 32))], locate(source, 32)),
                                "=",
                                int(2, locate(source, 36)),
                                locate(source, 32),
                            ),
                            comment("// inline comment", locate(source, 38)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a trailing semicolon inside an inline block", () => {
        const source = "value = { a = 1; }";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("a", locate(source, 10))], locate(source, 10)),
                            "=",
                            int(1, locate(source, 14)),
                            locate(source, 10),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("rejects an invalid block statement", () => {
        expect(() => parse("value = { = 1 }")).toThrow(/Expected a statement/);
    });

    test("throws when a block is not closed", () => {
        expect(() => parse("a {")).toThrow(/Unclosed block/);
    });
});

describe("Arrays", () => {
    test("parses an empty array", () => {
        const source = "value = []";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array([], locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses primitive items", () => {
        const source = 'value = [1, "two", true, null]';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        int(1, locate(source, 9)),
                        string([text("two", locate(source, 13))], false, locate(source, 12)),
                        bool(true, locate(source, 19)),
                        nullLiteral(locate(source, 25)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses nested arrays", () => {
        const source = "value = [[1], [2, [3]]]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        array([int(1, locate(source, 10))], locate(source, 9)),
                        array(
                            [
                                int(2, locate(source, 15)),
                                array([int(3, locate(source, 19))], locate(source, 18)),
                            ],
                            locate(source, 14),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses trailing commas", () => {
        const source = "value = [1, 2, 3,]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        int(1, locate(source, 9)),
                        int(2, locate(source, 12)),
                        int(3, locate(source, 15)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses multi-line arrays", () => {
        const source = "value = [\n 1,\n 2,\n]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array([int(1, locate(source, 11)), int(2, locate(source, 15))], locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses a comment inside an array", () => {
        const source = "value = [\n 1, // one\n 2,\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        int(1, locate(source, 11)),
                        withLeading(
                            int(2, locate(source, 22)),
                            comment("// one", locate(source, 14)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a comment after an array item", () => {
        const source = "value = [\n 1 // one\n, 2\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        withTrailing(
                            int(1, locate(source, 11)),
                            comment("// one", locate(source, 13)),
                        ),
                        int(2, locate(source, 22)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("rejects a missing comma between array items", () => {
        expect(() => parse("value = [1 2]")).toThrow(/Expected `,` or `]`/);
    });

    test("rejects a leading array comma", () => {
        expect(() => parse("value = [, 1]")).toThrow(/Expected a value/);
    });

    test("rejects a doubled array comma", () => {
        expect(() => parse("value = [1,,2]")).toThrow(/Expected a value/);
    });

    test("rejects a semicolon inside an array", () => {
        expect(() => parse("value = [1; 2]")).toThrow(/Expected `,` or `]`/);
    });

    test("throws when an array is not closed", () => {
        expect(() => parse("a = [1, 2")).toThrow(/Unclosed array/);
    });
});

describe("Modifiers", () => {
    test("parses a modifier with no arguments", () => {
        const source = "value = getNumActiveConnections()";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier("getNumActiveConnections", [], locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("parses a modifier with one argument", () => {
        const source = 'value = ref("server.port")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "ref",
                    [string([text("server.port", locate(source, 13))], false, locate(source, 12))],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a modifier with multiple arguments", () => {
        const source = 'value = date("2025-10-09", "UTC")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "date",
                    [
                        string([text("2025-10-09", locate(source, 14))], false, locate(source, 13)),
                        string([text("UTC", locate(source, 28))], false, locate(source, 27)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses trailing commas", () => {
        const source = 'value = date("2025-10-09", "UTC",)';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "date",
                    [
                        string([text("2025-10-09", locate(source, 14))], false, locate(source, 13)),
                        string([text("UTC", locate(source, 28))], false, locate(source, 27)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses nested modifiers", () => {
        const source = 'value = trim(lower(" VALUE "))';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "trim",
                    [
                        modifier(
                            "lower",
                            [
                                string(
                                    [text(" VALUE ", locate(source, 20))],
                                    false,
                                    locate(source, 19),
                                ),
                            ],
                            locate(source, 13),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses spread arguments", () => {
        const source = 'value = getHost(...$hosts, "example.com")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "getHost",
                    [
                        spread(
                            variable(
                                [varKey("$hosts", false, locate(source, 19))],
                                locate(source, 19),
                            ),
                            locate(source, 16),
                        ),
                        string(
                            [text("example.com", locate(source, 28))],
                            false,
                            locate(source, 27),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses resolvers as arguments", () => {
        const source = 'value = trim((true => "a" | "b"))';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "trim",
                    [
                        resolver(
                            [
                                branch(
                                    string(
                                        [text("a", locate(source, 23))],
                                        false,
                                        locate(source, 22),
                                    ),
                                    locate(source, 14),
                                    bool(true, locate(source, 14)),
                                ),
                                branch(
                                    string(
                                        [text("b", locate(source, 29))],
                                        false,
                                        locate(source, 28),
                                    ),
                                    locate(source, 28),
                                ),
                            ],
                            locate(source, 13),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses blocks as arguments", () => {
        const source = "value = keys({ a = 1; b = 2 })";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "keys",
                    [
                        block(
                            [
                                keyValue(
                                    keyPath(
                                        [identifier("a", locate(source, 15))],
                                        locate(source, 15),
                                    ),
                                    "=",
                                    int(1, locate(source, 19)),
                                    locate(source, 15),
                                ),
                                keyValue(
                                    keyPath(
                                        [identifier("b", locate(source, 22))],
                                        locate(source, 22),
                                    ),
                                    "=",
                                    int(2, locate(source, 26)),
                                    locate(source, 22),
                                ),
                            ],
                            locate(source, 13),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses multi-line argument lists", () => {
        const source = "value = clamp(\n 5,\n 1,\n 10,\n)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "clamp",
                    [
                        int(5, locate(source, 16)),
                        int(1, locate(source, 20)),
                        int(10, locate(source, 24)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses directives as arguments", () => {
        const source = "value = string(@exec pwd)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "string",
                    [
                        directive(
                            "@exec",
                            [identifier("pwd", locate(source, 21))],
                            locate(source, 15),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses modifier arguments that are arrays", () => {
        const source = 'value = concat(["a", "b"], ["c"])';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "concat",
                    [
                        array(
                            [
                                string([text("a", locate(source, 17))], false, locate(source, 16)),
                                string([text("b", locate(source, 22))], false, locate(source, 21)),
                            ],
                            locate(source, 15),
                        ),
                        array(
                            [string([text("c", locate(source, 29))], false, locate(source, 28))],
                            locate(source, 27),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses variables as modifier arguments", () => {
        const source = "value = string($value)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "string",
                    [variable([varKey("$value", false, locate(source, 15))], locate(source, 15))],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a comment inside a modifier", () => {
        const source = "value = trim(\n 1, // one\n 2,\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "trim",
                    [
                        int(1, locate(source, 15)),
                        withLeading(
                            int(2, locate(source, 26)),
                            comment("// one", locate(source, 18)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a comment after a modifier argument", () => {
        const source = "value = trim(\n 1 // one\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "trim",
                    [
                        withTrailing(
                            int(1, locate(source, 15)),
                            comment("// one", locate(source, 17)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("rejects an identifier as a modifier argument", () => {
        expect(() => parse("value = trim(identifier)")).toThrow(
            /Expected `\(` immediately after the modifier name/,
        );
    });

    test("rejects whitespace between a modifier name and its arguments", () => {
        expect(() => parse("value = trim (1)")).toThrow(
            /Expected `\(` immediately after the modifier name/,
        );
    });

    test("rejects a missing modifier call after an identifier", () => {
        expect(() => parse("value = trim 1")).toThrow(
            /Expected `\(` immediately after the modifier name/,
        );
    });

    test("rejects a missing comma between modifier arguments", () => {
        expect(() => parse("value = trim(1 2)")).toThrow(/Expected `,` or `\)`/);
    });

    test("rejects a missing modifier argument after a comma", () => {
        expect(() => parse("value = trim(1,,2)")).toThrow(/Expected a value/);
    });

    test("throws when a modifier is not closed", () => {
        expect(() => parse("a = trim(1")).toThrow(/Unclosed modifier arguments/);
    });

    test("throws when a bare identifier is used as a value", () => {
        expect(() => parse("a = identifier")).toThrow(
            /Expected `\(` immediately after the modifier name/,
        );
    });
});

describe("Resolvers", () => {
    test("parses a resolver with a single unconditional branch", () => {
        const source = 'value = ("value")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            string([text("value", locate(source, 10))], false, locate(source, 9)),
                            locate(source, 9),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses multiple unconditional branches", () => {
        const source = 'value = ("a" | "b" | "c")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            string([text("a", locate(source, 10))], false, locate(source, 9)),
                            locate(source, 9),
                        ),
                        branch(
                            string([text("b", locate(source, 16))], false, locate(source, 15)),
                            locate(source, 15),
                        ),
                        branch(
                            string([text("c", locate(source, 22))], false, locate(source, 21)),
                            locate(source, 21),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a leading pipe", () => {
        const source = 'value = (| "a" | "b")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            string([text("a", locate(source, 12))], false, locate(source, 11)),
                            locate(source, 11),
                        ),
                        branch(
                            string([text("b", locate(source, 18))], false, locate(source, 17)),
                            locate(source, 17),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses conditional branches", () => {
        const source = 'value = (eq($env, "prod") => 443 | 8080)';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            int(443, locate(source, 29)),
                            locate(source, 9),
                            modifier(
                                "eq",
                                [
                                    variable(
                                        [varKey("$env", false, locate(source, 12))],
                                        locate(source, 12),
                                    ),
                                    string(
                                        [text("prod", locate(source, 19))],
                                        false,
                                        locate(source, 18),
                                    ),
                                ],
                                locate(source, 9),
                            ),
                        ),
                        branch(int(8080, locate(source, 35)), locate(source, 35)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses boolean literal conditions", () => {
        const source = 'value = (true => "yes" | "no")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            string([text("yes", locate(source, 18))], false, locate(source, 17)),
                            locate(source, 9),
                            bool(true, locate(source, 9)),
                        ),
                        branch(
                            string([text("no", locate(source, 26))], false, locate(source, 25)),
                            locate(source, 25),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses variable conditions", () => {
        const source = "value = ($is_prod => 443 | 8080)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            int(443, locate(source, 21)),
                            locate(source, 9),
                            variable(
                                [varKey("$is_prod", false, locate(source, 9))],
                                locate(source, 9),
                            ),
                        ),
                        branch(int(8080, locate(source, 27)), locate(source, 27)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses nested resolvers as values", () => {
        const source = 'value = (true => (false => "a" | "b") | "c")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            resolver(
                                [
                                    branch(
                                        string(
                                            [text("a", locate(source, 28))],
                                            false,
                                            locate(source, 27),
                                        ),
                                        locate(source, 18),
                                        bool(false, locate(source, 18)),
                                    ),
                                    branch(
                                        string(
                                            [text("b", locate(source, 34))],
                                            false,
                                            locate(source, 33),
                                        ),
                                        locate(source, 33),
                                    ),
                                ],
                                locate(source, 17),
                            ),
                            locate(source, 9),
                            bool(true, locate(source, 9)),
                        ),
                        branch(
                            string([text("c", locate(source, 41))], false, locate(source, 40)),
                            locate(source, 40),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses nested resolvers as conditions", () => {
        const source = 'value = ((true => true | false) => "a" | "b")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            string([text("a", locate(source, 36))], false, locate(source, 35)),
                            locate(source, 9),
                            resolver(
                                [
                                    branch(
                                        bool(true, locate(source, 18)),
                                        locate(source, 10),
                                        bool(true, locate(source, 10)),
                                    ),
                                    branch(bool(false, locate(source, 25)), locate(source, 25)),
                                ],
                                locate(source, 9),
                            ),
                        ),
                        branch(
                            string([text("b", locate(source, 42))], false, locate(source, 41)),
                            locate(source, 41),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses multi-line resolvers", () => {
        const source = 'value = (\n | eq($env, "prod") => 443\n | 8080\n)';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            int(443, locate(source, 33)),
                            locate(source, 13),
                            modifier(
                                "eq",
                                [
                                    variable(
                                        [varKey("$env", false, locate(source, 16))],
                                        locate(source, 16),
                                    ),
                                    string(
                                        [text("prod", locate(source, 23))],
                                        false,
                                        locate(source, 22),
                                    ),
                                ],
                                locate(source, 13),
                            ),
                        ),
                        branch(int(8080, locate(source, 40)), locate(source, 40)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses blocks and arrays as branch values", () => {
        const source = "value = (true => { a = 1 } | [1, 2])";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            block(
                                [
                                    keyValue(
                                        keyPath(
                                            [identifier("a", locate(source, 19))],
                                            locate(source, 19),
                                        ),
                                        "=",
                                        int(1, locate(source, 23)),
                                        locate(source, 19),
                                    ),
                                ],
                                locate(source, 17),
                            ),
                            locate(source, 9),
                            bool(true, locate(source, 9)),
                        ),
                        branch(
                            array(
                                [int(1, locate(source, 30)), int(2, locate(source, 33))],
                                locate(source, 29),
                            ),
                            locate(source, 29),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a comment inside a resolver", () => {
        const source = "value = (\n // branch\n true => 1\n | 2\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        withLeading(
                            branch(
                                int(1, locate(source, 30)),
                                locate(source, 22),
                                bool(true, locate(source, 22)),
                            ),
                            comment("// branch", locate(source, 11)),
                        ),
                        branch(int(2, locate(source, 35)), locate(source, 35)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses comments around a resolver branch", () => {
        const source = "value = (\n | // branch\n true => 1 // value\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        withLeading(
                            branch(
                                withTrailing(
                                    int(1, locate(source, 32)),
                                    comment("// value", locate(source, 34)),
                                ),
                                locate(source, 24),
                                bool(true, locate(source, 24)),
                            ),
                            comment("// branch", locate(source, 13)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("rejects an empty resolver", () => {
        expect(() => parse("value = ()")).toThrow(/Expected a value/);
    });

    test("rejects an empty resolver branch", () => {
        expect(() => parse('value = ("a" |)')).toThrow(/Expected a value/);
    });

    test("rejects a conditional resolver branch without a value", () => {
        expect(() => parse("value = (true =>)")).toThrow(/Expected a value/);
    });

    test("rejects a resolver branch without a pipe", () => {
        expect(() => parse('value = (true "a")')).toThrow(/Expected `\)`/);
    });

    test("rejects primitive non-boolean resolver conditions", () => {
        expect(() => parse('value = (1 => "a" | "b")')).toThrow(
            /Resolver conditions must be a boolean or dynamic value/,
        );
        expect(() => parse('value = ("x" => "a" | "b")')).toThrow(
            /Resolver conditions must be a boolean or dynamic value/,
        );
        expect(() => parse('value = (null => "a" | "b")')).toThrow(
            /Resolver conditions must be a boolean or dynamic value/,
        );
    });

    test("rejects block and array resolver conditions", () => {
        expect(() => parse('value = ({ a = 1 } => "a" | "b")')).toThrow(
            /Resolver conditions must be a boolean or dynamic value/,
        );
        expect(() => parse('value = ([1, 2] => "a" | "b")')).toThrow(
            /Resolver conditions must be a boolean or dynamic value/,
        );
    });

    test("throws when a resolver is not closed", () => {
        expect(() => parse("a = (1")).toThrow(/Unclosed resolver/);
    });
});

describe("Directives", () => {
    test("parses a directive with no arguments", () => {
        assertDocument("@noop\n", directive("@noop", [], loc(0)));
    });

    test("parses string arguments", () => {
        assertDocument(
            '@include "./base.bconf"\n',
            directive("@include", [string([text("./base.bconf", loc(10))], false, loc(9))], loc(0)),
        );
    });

    test("parses multiple string arguments", () => {
        assertDocument(
            '@allow "192.168.1.1" "192.168.1.2"\n',
            directive(
                "@allow",
                [
                    string([text("192.168.1.1", loc(8))], false, loc(7)),
                    string([text("192.168.1.2", loc(22))], false, loc(21)),
                ],
                loc(0),
            ),
        );
    });

    test("parses a directive as a value", () => {
        assertDocument(
            "result = @emit ok",
            keyValue(
                keyPath([identifier("result", loc(0))], loc(0)),
                "=",
                directive("@emit", [identifier("ok", loc(15))], loc(9)),
                loc(0),
            ),
        );
    });

    test("parses a directive inside an array", () => {
        const source = 'value = [@emit "first", "second"]';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        directive(
                            "@emit",
                            [
                                string(
                                    [text("first", locate(source, 16))],
                                    false,
                                    locate(source, 15),
                                ),
                            ],
                            locate(source, 9),
                        ),
                        string([text("second", locate(source, 25))], false, locate(source, 24)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a directive inside a block", () => {
        const source = "value = {\n @allow localhost\n port = 8080\n}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        directive(
                            "@allow",
                            [identifier("localhost", locate(source, 18))],
                            locate(source, 11),
                        ),
                        keyValue(
                            keyPath([identifier("port", locate(source, 29))], locate(source, 29)),
                            "=",
                            int(8080, locate(source, 36)),
                            locate(source, 29),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a directive as a modifier argument", () => {
        const source = "value = string(@exec pwd)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "string",
                    [
                        directive(
                            "@exec",
                            [identifier("pwd", locate(source, 21))],
                            locate(source, 15),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a trailing semicolon after a directive", () => {
        const source = "@noop; key = 1";

        assertDocument(
            source,
            directive("@noop", [], locate(source, 0)),
            keyValue(
                keyPath([identifier("key", locate(source, 7))], locate(source, 7)),
                "=",
                int(1, locate(source, 13)),
                locate(source, 7),
            ),
        );
    });

    describe("Arguments", () => {
        test("parses bare identifier arguments", () => {
            assertDocument("@deny ssh\n", directive("@deny", [identifier("ssh", loc(6))], loc(0)));
        });
        test("parses number, boolean, and null arguments", () => {
            assertDocument(
                "@values 123 true false null\n",
                directive(
                    "@values",
                    [
                        int(123, loc(8)),
                        bool(true, loc(12)),
                        bool(false, loc(17)),
                        nullLiteral(loc(23)),
                    ],
                    loc(0),
                ),
            );
        });
        test("parses array and block arguments", () => {
            assertDocument(
                "@import [1, 2] { $host }\n",
                directive(
                    "@import",
                    [
                        array([int(1, loc(9)), int(2, loc(12))], loc(8)),
                        block(
                            [
                                keyValue(
                                    keyPath([varKey("$host", false, loc(17))], loc(17)),
                                    "=",
                                    bool(true, loc(17)),
                                    loc(17),
                                ),
                            ],
                            loc(15),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("parses variable and modifier arguments", () => {
            assertDocument(
                "@allow $ports trim($name)\n",
                directive(
                    "@allow",
                    [
                        variable([varKey("$ports", false, loc(7))], loc(7)),
                        modifier(
                            "trim",
                            [variable([varKey("$name", false, loc(19))], loc(19))],
                            loc(14),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("parses a directive argument that is a resolver", () => {
            assertDocument(
                '@allow (true => "a" | "b")\n',
                directive(
                    "@allow",
                    [
                        resolver(
                            [
                                branch(
                                    string([text("a", loc(17))], false, loc(16)),
                                    loc(8),
                                    bool(true, loc(8)),
                                ),
                                branch(string([text("b", loc(23))], false, loc(22)), loc(22)),
                            ],
                            loc(7),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("parses a directive argument that is itself a directive", () => {
            assertDocument(
                "@wrapper @inner arg\n",
                directive(
                    "@wrapper",
                    [directive("@inner", [identifier("arg", loc(16))], loc(9))],
                    loc(0),
                ),
            );
        });
        test("parses nested directives left to right", () => {
            assertDocument(
                "@directive arg1 @nested arg2 arg3\n",
                directive(
                    "@directive",
                    [
                        identifier("arg1", loc(11)),
                        directive(
                            "@nested",
                            [identifier("arg2", loc(24)), identifier("arg3", loc(29))],
                            loc(16),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("gives nested directives all of the remaining arguments", () => {
            assertDocument(
                "@a 1 @b 2 @c 3 4\n",
                directive(
                    "@a",
                    [
                        int(1, loc(3)),
                        directive(
                            "@b",
                            [
                                int(2, loc(8)),
                                directive("@c", [int(3, loc(13)), int(4, loc(15))], loc(10)),
                            ],
                            loc(5),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("treats whitespace separated identifiers after a nested directive as its arguments", () => {
            assertDocument(
                "@root a @child b c d\n",
                directive(
                    "@root",
                    [
                        identifier("a", loc(6)),
                        directive(
                            "@child",
                            [
                                identifier("b", loc(15)),
                                identifier("c", loc(17)),
                                identifier("d", loc(19)),
                            ],
                            loc(8),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("stops directive arguments at a newline", () => {
            const source = "@first one\ntwo = 2\n";

            assertDocument(
                source,
                directive("@first", [identifier("one", locate(source, 7))], locate(source, 0)),
                keyValue(
                    keyPath([identifier("two", locate(source, 11))], locate(source, 11)),
                    "=",
                    int(2, locate(source, 17)),
                    locate(source, 11),
                ),
            );
        });
        test("stops directive arguments at a semicolon", () => {
            assertDocument(
                "@first one; two = 2",
                directive("@first", [identifier("one", loc(7))], loc(0)),
                keyValue(
                    keyPath([identifier("two", loc(12))], loc(12)),
                    "=",
                    int(2, loc(18)),
                    loc(12),
                ),
            );
        });
        test("stops directive arguments at a block closing brace", () => {
            const source = "value = {\n @allow one\n}";
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                    "=",
                    block(
                        [
                            directive(
                                "@allow",
                                [identifier("one", locate(source, 18))],
                                locate(source, 11),
                            ),
                        ],
                        locate(source, 8),
                    ),
                    locate(source, 0),
                ),
            );
        });
        test("distinguishes an identifier argument from a modifier argument", () => {
            assertDocument(
                '@run task trim("name")\n',
                directive(
                    "@run",
                    [
                        identifier("task", loc(5)),
                        modifier(
                            "trim",
                            [string([text("name", loc(16))], false, loc(15))],
                            loc(10),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("does not treat a separate parenthesized value as a modifier", () => {
            assertDocument(
                '@run task (true => "a" | "b")\n',
                directive(
                    "@run",
                    [
                        identifier("task", loc(5)),
                        resolver(
                            [
                                branch(
                                    string([text("a", loc(20))], false, loc(19)),
                                    loc(11),
                                    bool(true, loc(11)),
                                ),
                                branch(string([text("b", loc(26))], false, loc(25)), loc(25)),
                            ],
                            loc(10),
                        ),
                    ],
                    loc(0),
                ),
            );
        });
        test("supports a block argument followed by more statements", () => {
            const source = "@export { $host }\nnext = 1\n";

            assertDocument(
                source,
                directive(
                    "@export",
                    [
                        block(
                            [
                                keyValue(
                                    keyPath(
                                        [varKey("$host", false, locate(source, 10))],
                                        locate(source, 10),
                                    ),
                                    "=",
                                    bool(true, locate(source, 10)),
                                    locate(source, 10),
                                ),
                            ],
                            locate(source, 8),
                        ),
                    ],
                    locate(source, 0),
                ),
                keyValue(
                    keyPath([identifier("next", locate(source, 18))], locate(source, 18)),
                    "=",
                    int(1, locate(source, 25)),
                    locate(source, 18),
                ),
            );
        });
        test("parses a trailing semicolon after a directive with a block argument", () => {
            const source = "@export { $host }; next = 1";

            assertDocument(
                source,
                directive(
                    "@export",
                    [
                        block(
                            [
                                keyValue(
                                    keyPath(
                                        [varKey("$host", false, locate(source, 10))],
                                        locate(source, 10),
                                    ),
                                    "=",
                                    bool(true, locate(source, 10)),
                                    locate(source, 10),
                                ),
                            ],
                            locate(source, 8),
                        ),
                    ],
                    locate(source, 0),
                ),
                keyValue(
                    keyPath([identifier("next", locate(source, 19))], locate(source, 19)),
                    "=",
                    int(1, locate(source, 26)),
                    locate(source, 19),
                ),
            );
        });
        test("keeps an argument after a parenthesized nested directive", () => {
            const source = "@parent (@inner a b) c d\n";

            assertDocument(
                source,
                directive(
                    "@parent",
                    [
                        resolver(
                            [
                                branch(
                                    directive(
                                        "@inner",
                                        [
                                            identifier("a", locate(source, 16)),
                                            identifier("b", locate(source, 18)),
                                        ],
                                        locate(source, 9),
                                    ),
                                    locate(source, 9),
                                ),
                            ],
                            locate(source, 8),
                        ),
                        identifier("c", locate(source, 21)),
                        identifier("d", locate(source, 23)),
                    ],
                    locate(source, 0),
                ),
            );
        });
        test("keeps an argument after a multi-line block", () => {
            const source = "@import {\n a = 1\n} extra\n";

            assertDocument(
                source,
                directive(
                    "@import",
                    [
                        block(
                            [
                                keyValue(
                                    keyPath(
                                        [identifier("a", locate(source, 11))],
                                        locate(source, 11),
                                    ),
                                    "=",
                                    int(1, locate(source, 15)),
                                    locate(source, 11),
                                ),
                            ],
                            locate(source, 8),
                        ),
                        identifier("extra", locate(source, 19)),
                    ],
                    locate(source, 0),
                ),
            );
        });
        test("keeps an argument after a multi-line array", () => {
            const source = "@allow [\n 1,\n 2,\n] tail\n";

            assertDocument(
                source,
                directive(
                    "@allow",
                    [
                        array(
                            [int(1, locate(source, 10)), int(2, locate(source, 14))],
                            locate(source, 7),
                        ),
                        identifier("tail", locate(source, 19)),
                    ],
                    locate(source, 0),
                ),
            );
        });
        test("keeps an argument after a multi-line modifier", () => {
            const source = '@allow trim(\n " x "\n) tail\n';

            assertDocument(
                source,
                directive(
                    "@allow",
                    [
                        modifier(
                            "trim",
                            [string([text(" x ", locate(source, 15))], false, locate(source, 14))],
                            locate(source, 7),
                        ),
                        identifier("tail", locate(source, 22)),
                    ],
                    locate(source, 0),
                ),
            );
        });
        test("keeps an argument after a multi-line string", () => {
            const source = '@allow """hi\nthere""" tail\n';

            assertDocument(
                source,
                directive(
                    "@allow",
                    [
                        string([text("hi\nthere", locate(source, 10))], true, locate(source, 7)),
                        identifier("tail", locate(source, 22)),
                    ],
                    locate(source, 0),
                ),
            );
        });
        test("rejects missing whitespace before a directive argument", () => {
            expect(() => parse('@allow"a"')).toThrow(
                /Expected whitespace before the directive argument/,
            );
        });
        test("rejects missing whitespace between directive arguments", () => {
            expect(() => parse('@allow "a""b"')).toThrow(
                /Expected whitespace before the directive argument/,
            );
        });
        test("rejects missing whitespace before a nested directive", () => {
            expect(() => parse("@allow@nested")).toThrow(
                /Expected whitespace before the directive argument/,
            );
        });
        test("rejects missing whitespace before a resolver argument", () => {
            expect(() => parse("@allow(1)")).toThrow(
                /Expected whitespace before the directive argument/,
            );
        });
        test("rejects an invalid directive argument", () => {
            expect(() => parse("@allow = 1")).toThrow(/Expected a newline or semicolon/);
        });
        test("rejects a comma-separated directive argument list", () => {
            expect(() => parse("@allow one, two")).toThrow(/Expected a newline or semicolon/);
        });
        test("rejects an unclosed resolver used as a directive argument", () => {
            expect(() => parse("@allow (true => 1")).toThrow(/Unclosed resolver/);
        });
    });
});

describe("Spreads", () => {
    test("parses spread items", () => {
        const source = "value = [1, ...$rest, 2]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        int(1, locate(source, 9)),
                        spread(
                            variable(
                                [varKey("$rest", false, locate(source, 15))],
                                locate(source, 15),
                            ),
                            locate(source, 12),
                        ),
                        int(2, locate(source, 22)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses spread array literals", () => {
        const source = "value = [...[1, 2], 3]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        spread(
                            array(
                                [int(1, locate(source, 13)), int(2, locate(source, 16))],
                                locate(source, 12),
                            ),
                            locate(source, 9),
                        ),
                        int(3, locate(source, 20)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a variable spread in an array", () => {
        const source = "value = [...$ports]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        spread(
                            variable(
                                [varKey("$ports", false, locate(source, 12))],
                                locate(source, 12),
                            ),
                            locate(source, 9),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a modifier spread in an array", () => {
        const source = "value = [...getPorts()]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [spread(modifier("getPorts", [], locate(source, 12)), locate(source, 9))],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a resolver spread in an array", () => {
        const source = "value = [...(true => [1, 2] | [3])]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        spread(
                            resolver(
                                [
                                    branch(
                                        array(
                                            [
                                                int(1, locate(source, 22)),
                                                int(2, locate(source, 25)),
                                            ],
                                            locate(source, 21),
                                        ),
                                        locate(source, 13),
                                        bool(true, locate(source, 13)),
                                    ),
                                    branch(
                                        array([int(3, locate(source, 31))], locate(source, 30)),
                                        locate(source, 30),
                                    ),
                                ],
                                locate(source, 12),
                            ),
                            locate(source, 9),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses an inline array spread", () => {
        const source = "value = [...[1, 2]]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        spread(
                            array(
                                [int(1, locate(source, 13)), int(2, locate(source, 16))],
                                locate(source, 12),
                            ),
                            locate(source, 9),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a block spread statement", () => {
        const source = "value = {\n ...$base\n port = 8080\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        spread(
                            variable(
                                [varKey("$base", false, locate(source, 14))],
                                locate(source, 14),
                            ),
                            locate(source, 11),
                        ),
                        keyValue(
                            keyPath([identifier("port", locate(source, 21))], locate(source, 21)),
                            "=",
                            int(8080, locate(source, 28)),
                            locate(source, 21),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses an inline block spread statement", () => {
        const source = 'value = {\n ...{ host = "localhost"; port = 80 }\n port = 8080\n}';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        spread(
                            block(
                                [
                                    keyValue(
                                        keyPath(
                                            [identifier("host", locate(source, 16))],
                                            locate(source, 16),
                                        ),
                                        "=",
                                        string(
                                            [text("localhost", locate(source, 24))],
                                            false,
                                            locate(source, 23),
                                        ),
                                        locate(source, 16),
                                    ),
                                    keyValue(
                                        keyPath(
                                            [identifier("port", locate(source, 36))],
                                            locate(source, 36),
                                        ),
                                        "=",
                                        int(80, locate(source, 43)),
                                        locate(source, 36),
                                    ),
                                ],
                                locate(source, 14),
                            ),
                            locate(source, 11),
                        ),
                        keyValue(
                            keyPath([identifier("port", locate(source, 49))], locate(source, 49)),
                            "=",
                            int(8080, locate(source, 56)),
                            locate(source, 49),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses multiple spreads", () => {
        const source = "value = {\n ...$a\n ...$b\n ...$c\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        spread(
                            variable([varKey("$a", false, locate(source, 14))], locate(source, 14)),
                            locate(source, 11),
                        ),
                        spread(
                            variable([varKey("$b", false, locate(source, 21))], locate(source, 21)),
                            locate(source, 18),
                        ),
                        spread(
                            variable([varKey("$c", false, locate(source, 28))], locate(source, 28)),
                            locate(source, 25),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("parses a trailing semicolon after a block spread", () => {
        const source = "value = { ...$items; }";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        spread(
                            variable(
                                [varKey("$items", false, locate(source, 13))],
                                locate(source, 13),
                            ),
                            locate(source, 10),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("rejects primitive spread sources", () => {
        expect(() => parse('value = [..."abc"]')).toThrow(/Expected a value/);
        expect(() => parse("value = [...1]")).toThrow(/Expected a value/);
        expect(() => parse("value = [...true]")).toThrow(/Expected a value/);
        expect(() => parse("value = [...null]")).toThrow(/Expected a value/);
    });

    test("rejects whitespace between the spread operator and source", () => {
        expect(() => parse("value = [... $items]")).toThrow(/Unexpected whitespace after `\.\.\.`/);
    });

    test("rejects a spread as a directive argument", () => {
        expect(() => parse("@allow ...$hosts")).toThrow(/Expected a newline or semicolon/);
    });
});

describe("Comments", () => {
    test("consumes a document containing only comments", () => {
        const source = "// first\n// second\n";

        expect(parse(source)).toStrictEqual(
            withComments(
                createDocumentNode([], locate(source, 0)),
                comment("// first", locate(source, 0)),
                comment("// second", locate(source, 9)),
            ),
        );
    });

    test("ignores a full-line comment", () => {
        const source = "// comment\nkey = 1\n";

        assertDocument(
            source,
            withLeading(
                keyValue(
                    keyPath([identifier("key", locate(source, 11))], locate(source, 11)),
                    "=",
                    int(1, locate(source, 17)),
                    locate(source, 11),
                ),
                comment("// comment", locate(source, 0)),
            ),
        );
    });

    test("skips inline comments", () => {
        const source = 'key = "value" // comment\nnext = 1\n';

        assertDocument(
            source,
            withTrailing(
                keyValue(
                    keyPath([identifier("key", locate(source, 0))], locate(source, 0)),
                    "=",
                    string([text("value", locate(source, 7))], false, locate(source, 6)),
                    locate(source, 0),
                ),
                comment("// comment", locate(source, 14)),
            ),
            keyValue(
                keyPath([identifier("next", locate(source, 25))], locate(source, 25)),
                "=",
                int(1, locate(source, 32)),
                locate(source, 25),
            ),
        );
    });

    test("does not treat comment markers inside strings as comments", () => {
        const source = 'value = "// not a comment"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([text("// not a comment", locate(source, 9))], false, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("does not treat comment markers inside multi-line strings as comments", () => {
        const source = 'value = """// not a comment"""';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string([text("// not a comment", locate(source, 11))], true, locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("ignores consecutive comments", () => {
        const source = "// one\n// two\n// three\nkey = 1\n";

        assertDocument(
            source,
            withLeading(
                keyValue(
                    keyPath([identifier("key", locate(source, 23))], locate(source, 23)),
                    "=",
                    int(1, locate(source, 29)),
                    locate(source, 23),
                ),
                comment("// one", locate(source, 0)),
                comment("// two", locate(source, 7)),
                comment("// three", locate(source, 14)),
            ),
        );
    });

    test("consumes all comment text tokens until a newline", () => {
        const source = "// first\x7Fsecond\nkey = 1\n";

        assertRecoveringDocument(
            source,
            withLeading(
                keyValue(
                    keyPath([identifier("key", locate(source, 16))], locate(source, 16)),
                    "=",
                    int(1, locate(source, 22)),
                    locate(source, 16),
                ),
                comment("// first\x7Fsecond", locate(source, 0), true),
            ),
        );
    });

    test("throws for an illegal character in a comment without recovery", () => {
        expect(() => parse("// first\x7Fsecond\nkey = 1\n")).toThrow(/in a comment/);
    });
});

describe("Comment attachment", () => {
    test("attaches a document footer comment to the document", () => {
        const source = "key = 1\n// footer\n";

        expect(parse(source)).toStrictEqual(
            withComments(
                createDocumentNode(
                    [
                        keyValue(
                            keyPath([identifier("key", locate(source, 0))], locate(source, 0)),
                            "=",
                            int(1, locate(source, 6)),
                            locate(source, 0),
                        ),
                    ],
                    locate(source, 0),
                ),
                comment("// footer", locate(source, 8)),
            ),
        );
    });

    test("attaches an inline comment at EOF to the preceding statement", () => {
        const source = "key = 1 // note";

        assertDocument(
            source,
            withTrailing(
                keyValue(
                    keyPath([identifier("key", locate(source, 0))], locate(source, 0)),
                    "=",
                    int(1, locate(source, 6)),
                    locate(source, 0),
                ),
                comment("// note", locate(source, 8)),
            ),
        );
    });

    test("attaches a comment in an empty block to the block", () => {
        const source = "value = {\n // only\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(block([], locate(source, 8)), comment("// only", locate(source, 11))),
                locate(source, 0),
            ),
        );
    });

    test("attaches a block footer comment to the block", () => {
        const source = "value = {\n a = 1\n // footer\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    block(
                        [
                            keyValue(
                                keyPath([identifier("a", locate(source, 11))], locate(source, 11)),
                                "=",
                                int(1, locate(source, 15)),
                                locate(source, 11),
                            ),
                        ],
                        locate(source, 8),
                    ),
                    comment("// footer", locate(source, 18)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a leading comment to the first array item", () => {
        const source = "value = [\n // first\n 1,\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        withLeading(
                            int(1, locate(source, 21)),
                            comment("// first", locate(source, 11)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a comment in an empty array to the array", () => {
        const source = "value = [\n // only\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(array([], locate(source, 8)), comment("// only", locate(source, 11))),
                locate(source, 0),
            ),
        );
    });

    test("attaches a leading comment to the first modifier argument", () => {
        const source = "value = trim(\n // first\n 1\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "trim",
                    [
                        withLeading(
                            int(1, locate(source, 25)),
                            comment("// first", locate(source, 15)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a comment in an empty modifier to the modifier", () => {
        const source = "value = trim(\n // only\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    modifier("trim", [], locate(source, 8)),
                    comment("// only", locate(source, 15)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a comment after a resolver pipe to the next branch", () => {
        const source = "value = (| // second\n 2\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        withLeading(
                            branch(int(2, locate(source, 22)), locate(source, 22)),
                            comment("// second", locate(source, 11)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("flushes a leading comment group after a blank line", () => {
        const source = "// one\n\nkey = 1\n";

        expect(parse(source)).toStrictEqual(
            withComments(
                createDocumentNode(
                    [
                        keyValue(
                            keyPath([identifier("key", locate(source, 8))], locate(source, 8)),
                            "=",
                            int(1, locate(source, 14)),
                            locate(source, 8),
                        ),
                    ],
                    locate(source, 0),
                ),
                comment("// one", locate(source, 0)),
            ),
        );
    });

    test("splits comment groups separated by a blank line", () => {
        const source = "// one\n\n// two\nkey = 1\n";

        expect(parse(source)).toStrictEqual(
            withComments(
                createDocumentNode(
                    [
                        withLeading(
                            keyValue(
                                keyPath(
                                    [identifier("key", locate(source, 15))],
                                    locate(source, 15),
                                ),
                                "=",
                                int(1, locate(source, 21)),
                                locate(source, 15),
                            ),
                            comment("// two", locate(source, 8)),
                        ),
                    ],
                    locate(source, 0),
                ),
                comment("// one", locate(source, 0)),
            ),
        );
    });

    test("attaches an own-line comment to the next statement", () => {
        const source = "foo = 1\n// note\nbar = 2\n";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("foo", locate(source, 0))], locate(source, 0)),
                "=",
                int(1, locate(source, 6)),
                locate(source, 0),
            ),
            withLeading(
                keyValue(
                    keyPath([identifier("bar", locate(source, 16))], locate(source, 16)),
                    "=",
                    int(2, locate(source, 22)),
                    locate(source, 16),
                ),
                comment("// note", locate(source, 8)),
            ),
        );
    });

    test("flushes an own-line comment before a blank line", () => {
        const source = "foo = 1\n// note\n\nbar = 2\n";

        expect(parse(source)).toStrictEqual(
            withComments(
                createDocumentNode(
                    [
                        keyValue(
                            keyPath([identifier("foo", locate(source, 0))], locate(source, 0)),
                            "=",
                            int(1, locate(source, 6)),
                            locate(source, 0),
                        ),
                        keyValue(
                            keyPath([identifier("bar", locate(source, 17))], locate(source, 17)),
                            "=",
                            int(2, locate(source, 23)),
                            locate(source, 17),
                        ),
                    ],
                    locate(source, 0),
                ),
                comment("// note", locate(source, 8)),
            ),
        );
    });

    test("flushes comments before an array comma to the array", () => {
        const source = "value = [1\n // note\n , 2]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    array(
                        [int(1, locate(source, 9)), int(2, locate(source, 23))],
                        locate(source, 8),
                    ),
                    comment("// note", locate(source, 12)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("flushes comments after an array comma when followed by a blank line", () => {
        const source = "value = [1,\n // note\n\n 2]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    array(
                        [int(1, locate(source, 9)), int(2, locate(source, 23))],
                        locate(source, 8),
                    ),
                    comment("// note", locate(source, 13)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("flushes comments before a modifier comma to the modifier", () => {
        const source = "value = trim(1\n // note\n , 2)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    modifier(
                        "trim",
                        [int(1, locate(source, 13)), int(2, locate(source, 27))],
                        locate(source, 8),
                    ),
                    comment("// note", locate(source, 16)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("flushes comments after a resolver pipe when followed by a blank line", () => {
        const source = "value = (| // note\n\n 2)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    resolver(
                        [branch(int(2, locate(source, 21)), locate(source, 21))],
                        locate(source, 8),
                    ),
                    comment("// note", locate(source, 11)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("flushes index comments separated by a blank line to the index", () => {
        const source = "value[\n // note\n\n 0] = 1";

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [
                        identifier("value", locate(source, 0)),
                        withInner(
                            index(0, locate(source, 5)),
                            comment("// note", locate(source, 8)),
                        ),
                    ],
                    locate(source, 0),
                ),
                "=",
                int(1, locate(source, 23)),
                locate(source, 0),
            ),
        );
    });

    test("flushes embedded comments separated from the value by a blank line", () => {
        const source = 'value = "${\n // note\n\n $name }"';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string(
                    [
                        withInner(
                            embedded(
                                variable(
                                    [varKey("$name", false, locate(source, 23))],
                                    locate(source, 23),
                                ),
                                locate(source, 9),
                            ),
                            comment("// note", locate(source, 13)),
                        ),
                    ],
                    false,
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("flushes embedded comments after a value to the chunk", () => {
        const source = 'value = "${$name\n // note\n}"';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string(
                    [
                        withInner(
                            embedded(
                                variable(
                                    [varKey("$name", false, locate(source, 11))],
                                    locate(source, 11),
                                ),
                                locate(source, 9),
                            ),
                            comment("// note", locate(source, 18)),
                        ),
                    ],
                    false,
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("flushes comments before a resolver arrow to the branch", () => {
        const source = "value = (true\n // note\n\n => 1)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        withInner(
                            branch(
                                int(1, locate(source, 28)),
                                locate(source, 9),
                                bool(true, locate(source, 9)),
                            ),
                            comment("// note", locate(source, 15)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a trailing comment to an embedded value", () => {
        const source = 'value = "${$name // note\n}"';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string(
                    [
                        embedded(
                            withTrailing(
                                variable(
                                    [varKey("$name", false, locate(source, 11))],
                                    locate(source, 11),
                                ),
                                comment("// note", locate(source, 17)),
                            ),
                            locate(source, 9),
                        ),
                    ],
                    false,
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a comment-only embedded value to a bad expression", () => {
        const source = 'value = "${ // only\n}"';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string(
                    [
                        embedded(
                            withLeading(
                                createBadExpression(locate(source, 20)),
                                comment("// only", locate(source, 12)),
                            ),
                            locate(source, 9),
                        ),
                    ],
                    false,
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches comments around a resolver arrow", () => {
        const source = "value = (true // cond\n => // value\n 1)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            withLeading(
                                int(1, locate(source, 36)),
                                comment("// value", locate(source, 26)),
                            ),
                            locate(source, 9),
                            withTrailing(
                                bool(true, locate(source, 9)),
                                comment("// cond", locate(source, 14)),
                            ),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches an inline comment after a directive to the directive", () => {
        const source = "@noop // note\n";

        assertDocument(
            source,
            withTrailing(
                directive("@noop", [], locate(source, 0)),
                comment("// note", locate(source, 6)),
            ),
        );
    });

    test("attaches a comment after a trailing array comma to the array", () => {
        const source = "value = [1, // tail\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    array([int(1, locate(source, 9))], locate(source, 8)),
                    comment("// tail", locate(source, 12)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a comment after a trailing modifier comma to the modifier", () => {
        const source = "value = trim(1, // tail\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                withInner(
                    modifier("trim", [int(1, locate(source, 13))], locate(source, 8)),
                    comment("// tail", locate(source, 16)),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches a resolver footer comment to the branch", () => {
        const source = "value = (1\n // footer\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        withInner(
                            branch(int(1, locate(source, 9)), locate(source, 9)),
                            comment("// footer", locate(source, 12)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches an inline comment after a semicolon to the preceding statement", () => {
        const source = "value = { a = 1; // tail\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        withTrailing(
                            keyValue(
                                keyPath([identifier("a", locate(source, 10))], locate(source, 10)),
                                "=",
                                int(1, locate(source, 14)),
                                locate(source, 10),
                            ),
                            comment("// tail", locate(source, 17)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });
});

describe("Error recovery", () => {
    test("produces a bad expression for an invalid value", () => {
        assertRecoveringDocument(
            "value = ",
            keyValue(
                keyPath([identifier("value", loc(0))], loc(0)),
                "=",
                createBadExpression(loc(8)),
                loc(0),
            ),
        );
    });

    test("produces a bad statement for an invalid statement start", () => {
        assertRecoveringDocument("= 1", createBadStatement(loc(0)));
    });

    test("recovers an array item at the next comma", () => {
        const source = "value = [1, =, 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        int(1, locate(source, 9)),
                        createBadExpression(locate(source, 12)),
                        int(2, locate(source, 15)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers from an unexpected closing brace at the document root", () => {
        const source = "}\nkey = 1\n";

        assertRecoveringDocument(
            source,
            createBadStatement(locate(source, 0)),
            keyValue(
                keyPath([identifier("key", locate(source, 2))], locate(source, 2)),
                "=",
                int(1, locate(source, 8)),
                locate(source, 2),
            ),
        );
    });

    test("recovers a bad block statement at the next newline", () => {
        const source = "value = { = 1\n key = 2\n}";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        createBadStatement(locate(source, 10)),
                        keyValue(
                            keyPath([identifier("key", locate(source, 15))], locate(source, 15)),
                            "=",
                            int(2, locate(source, 21)),
                            locate(source, 15),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers a bad block statement at the next semicolon", () => {
        const source = "value = { = 1; key = 2 }";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        createBadStatement(locate(source, 10)),
                        keyValue(
                            keyPath([identifier("key", locate(source, 15))], locate(source, 15)),
                            "=",
                            int(2, locate(source, 21)),
                            locate(source, 15),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers an array item at the closing bracket", () => {
        const source = "value = [1, =]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [int(1, locate(source, 9)), createBadExpression(locate(source, 12))],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers a bad modifier argument at the next comma", () => {
        const source = "value = trim(1, =, 2)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                modifier(
                    "trim",
                    [
                        int(1, locate(source, 13)),
                        createBadExpression(locate(source, 16)),
                        int(2, locate(source, 19)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers a bad resolver branch at the next pipe", () => {
        const source = "value = (true => 1 | = | 2)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            int(1, locate(source, 17)),
                            locate(source, 9),
                            bool(true, locate(source, 9)),
                        ),
                        branch(createBadExpression(locate(source, 21)), locate(source, 21)),
                        branch(int(2, locate(source, 25)), locate(source, 25)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers a nested modifier error without losing the array item", () => {
        const source = "value = [trim(1, =, 2), 3]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        modifier(
                            "trim",
                            [
                                int(1, locate(source, 14)),
                                createBadExpression(locate(source, 17)),
                                int(2, locate(source, 20)),
                            ],
                            locate(source, 9),
                        ),
                        int(3, locate(source, 24)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers an embedded block literal as a bad expression", () => {
        const source = 'value = "${{ a = 1 }}"';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                string(
                    [embedded(createBadExpression(locate(source, 11)), locate(source, 9))],
                    false,
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers an invalid spread source as a bad array item", () => {
        const source = "value = [...1]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array([createBadExpression(locate(source, 12))], locate(source, 8)),
                locate(source, 0),
            ),
        );
    });

    test("recovers an invalid resolver condition as a bad expression", () => {
        const source = 'value = (1 => "a" | "b")';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        branch(
                            string([text("a", locate(source, 15))], false, locate(source, 14)),
                            locate(source, 9),
                            createBadExpression(locate(source, 9)),
                        ),
                        branch(
                            string([text("b", locate(source, 21))], false, locate(source, 20)),
                            locate(source, 20),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers an empty quoted key and continues with the value", () => {
        const source = '"" = 1';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([createBadExpression(locate(source, 0))], locate(source, 0)),
                "=",
                int(1, locate(source, 5)),
                locate(source, 0),
            ),
        );
    });

    test("attaches leading comments to a bad statement", () => {
        const source = "value = { // c\n = 1\n key = 2\n}";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                block(
                    [
                        withLeading(
                            createBadStatement(locate(source, 16)),
                            comment("// c", locate(source, 10)),
                        ),
                        keyValue(
                            keyPath([identifier("key", locate(source, 21))], locate(source, 21)),
                            "=",
                            int(2, locate(source, 27)),
                            locate(source, 21),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers a bad index and continues with the assignment", () => {
        const source = "value[=] = 1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath(
                    [
                        identifier("value", locate(source, 0)),
                        createBadExpression(locate(source, 6)),
                    ],
                    locate(source, 0),
                ),
                "=",
                int(1, locate(source, 11)),
                locate(source, 0),
            ),
        );
    });

    test("recovers without stopping at delimiters inside nested values", () => {
        const source = "value = [= [1], 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [createBadExpression(locate(source, 9)), int(2, locate(source, 16))],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("attaches comments to a bad resolver branch", () => {
        const source = "value = ( // only\n)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                resolver(
                    [
                        withLeading(
                            branch(createBadExpression(locate(source, 18)), locate(source, 18)),
                            comment("// only", locate(source, 10)),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers an unterminated array as a bad expression", () => {
        const source = "value = [1, 2";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                createBadExpression(locate(source, 13)),
                locate(source, 0),
            ),
        );
    });

    test("recovers an unterminated block as a bad expression", () => {
        const source = "value = { a = 1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                createBadExpression(locate(source, 15)),
                locate(source, 0),
            ),
        );
    });

    test("recovers an unterminated modifier as a bad expression", () => {
        const source = "value = trim(1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                createBadExpression(locate(source, 14)),
                locate(source, 0),
            ),
        );
    });

    test("recovers an unterminated resolver as a bad expression", () => {
        const source = "value = (1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                createBadExpression(locate(source, 10)),
                locate(source, 0),
            ),
        );
    });

    test("collects comments encountered during recovery", () => {
        const source = "value = [= // note\n, 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                array(
                    [
                        withTrailing(
                            createBadExpression(locate(source, 9)),
                            comment("// note", locate(source, 11)),
                        ),
                        int(2, locate(source, 21)),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });

    test("recovers an error inside a directive argument", () => {
        const source = "value = @d (true => 1 | = | 2)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", locate(source, 0))], locate(source, 0)),
                "=",
                directive(
                    "@d",
                    [
                        resolver(
                            [
                                branch(
                                    int(1, locate(source, 20)),
                                    locate(source, 12),
                                    bool(true, locate(source, 12)),
                                ),
                                branch(createBadExpression(locate(source, 24)), locate(source, 24)),
                                branch(int(2, locate(source, 28)), locate(source, 28)),
                            ],
                            locate(source, 11),
                        ),
                    ],
                    locate(source, 8),
                ),
                locate(source, 0),
            ),
        );
    });
});

describe("Parser diagnostics", () => {
    test("does not throw on bad source", () => {
        expect(() => parseRecovering("= 1")).not.toThrow();
        expect(() => parseRecovering("value = ")).not.toThrow();
        expect(() => parseRecovering('value = "a\x01b"')).not.toThrow();
        expect(parseRecovering("= 1").document.type).toBe("doc");
    });

    test("returns illegal character diagnostics instead of throwing", () => {
        const commentResult = parseRecovering("// first\x7Fsecond\nkey = 1\n");
        const stringResult = parseRecovering('value = "a\x01b"');

        expect(commentResult.diagnostics[0]?.code).toBe("syntax.unexpected-character");
        expect(stringResult.diagnostics[0]?.code).toBe("syntax.unexpected-character");
        expect(stringResult.document.type).toBe("doc");
    });

    test("throws a BconfError with structured location and found token", () => {
        const error = getThrown(() => parseStrict("value = "));
        expect(error).toBeDefined();
        const failure = error as BconfError<"syntax.expected-value">;
        expect(failure).toBeInstanceOf(BconfError);
        expect(failure.code).toBe("syntax.expected-value");
        expect(failure.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
        expect(failure.params.found).toBe("end of input");
        expect(failure.filename).toBe(undefined);
    });

    test("attaches an explicit filename", () => {
        const error = getThrown(() => parseStrict("value = ", { filename: "main.bconf" }));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.filename).toBe("main.bconf");
        expect(error.message).toMatch(/at main\.bconf:1:9$/);
    });

    test("returns diagnostics from recovery mode", () => {
        const result = parseRecovering("value = ", { filename: "main.bconf" });

        expect(result.diagnostics.length).toBe(1);

        const [diagnostic] = result.diagnostics;
        expect(diagnostic).toBeDefined();
        expect(diagnostic!.severity).toBe("error");
        expect(diagnostic!.code).toBe("syntax.expected-value");
        expect(diagnostic!.filename).toBe("main.bconf");
        expect(diagnostic!.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test("returns diagnostics in source order", () => {
        const result = parseRecovering("= 1\n= 2");
        const offsets = result.diagnostics.map((diagnostic) => diagnostic.loc?.offset);

        const sorted = [...offsets];
        sorted.sort((left, right) => (left ?? 0) - (right ?? 0));

        expect(offsets).toStrictEqual(sorted);
    });

    test("prefers the lexer diagnostic for illegal characters", () => {
        const result = parseRecovering("// first\x7Fsecond\nkey = 1\n");

        expect(result.diagnostics.length).toBe(1);
        expect(result.diagnostics[0]?.code).toBe("syntax.unexpected-character");
    });

    test("returns every recovery diagnostic", () => {
        const result = parseRecovering("= 1\n= 2\n= 3");

        expect(result.diagnostics.length).toBe(3);
    });

    test("reports illegal characters with a string context", () => {
        const result = parseRecovering('value = "a\x01b"');

        expect(result.diagnostics.length).toBe(1);
        expect(result.diagnostics[0]?.code).toBe("syntax.unexpected-character");
        expect(result.diagnostics[0]?.reason ?? "").toMatch(/in a string/);
    });

    test("records related information for unclosed delimiters", () => {
        const result = parseRecovering("a = [1");
        const [diagnostic] = result.diagnostics;

        expect(diagnostic).toBeDefined();
        expect(diagnostic!.code).toBe("syntax.unclosed");
        expect(diagnostic!.related).toStrictEqual([
            { reason: "array opened here", loc: { offset: 4, row: 1, col: 5 } },
        ]);
    });

    test("reports missing whitespace before a directive argument", () => {
        const error = getThrown(() => parseStrict('@allow"x"'));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("syntax.missing-whitespace");
        expect(error.params).toStrictEqual({});
    });

    test("reports an unclosed embedded value", () => {
        const error = getThrown(() => parseStrict('value = "a${1'));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("syntax.unclosed");
        expect(error.params).toStrictEqual({ construct: "embedded value", expected: "`}`" });
    });
});

const endPositionCommentKeys = new Set([
    "leadingComments",
    "trailingComments",
    "innerComments",
    "comments",
]);

type EndPositionNode = { type: string; loc: SourceLocation };

function parseWithEnds(source: string): DocumentNode {
    const { tokens } = new Lexer(source, { recover: true }).tokenize();
    return new Parser(tokens, { recover: true, endPositions: true }).parseDocument();
}

function locAt(root: unknown, path: (string | number)[]): SourceLocation {
    let current: unknown = root;
    for (const step of path) {
        current = (current as Record<string, unknown>)[String(step)];
    }
    return (current as { loc: SourceLocation }).loc;
}

function rangeEnd(at: SourceLocation): number {
    if (typeof at.end !== "number") {
        throw new Error("Expected the location to have an end offset");
    }
    return at.end;
}

function endPositionSlice(source: string, at: SourceLocation): string {
    return source.slice(at.offset, rangeEnd(at));
}

function isEndPositionNode(value: unknown): value is EndPositionNode {
    if (value === null || typeof value !== "object") {
        return false;
    }

    const candidate = value as { type?: unknown; loc?: unknown };
    return (
        typeof candidate.type === "string" &&
        candidate.loc !== null &&
        typeof candidate.loc === "object"
    );
}

function structuralChildren(node: Record<string, unknown>): EndPositionNode[] {
    const children: EndPositionNode[] = [];
    for (const [key, value] of Object.entries(node)) {
        if (key === "loc" || endPositionCommentKeys.has(key)) {
            continue;
        }

        if (Array.isArray(value)) {
            for (const item of value) {
                if (isEndPositionNode(item)) {
                    children.push(item);
                }
            }
            continue;
        }

        if (isEndPositionNode(value)) {
            children.push(value);
        }
    }
    return children;
}

function assertEndPositionRanges(source: string, document: DocumentNode): void {
    const visit = (value: unknown): void => {
        if (Array.isArray(value)) {
            for (const item of value) {
                visit(item);
            }
            return;
        }

        if (value === null || typeof value !== "object") {
            return;
        }

        if (isEndPositionNode(value)) {
            const end = rangeEnd(value.loc);
            expect(value.loc.offset).toBeLessThanOrEqual(end);
            expect(end).toBeLessThanOrEqual(source.length);

            const children = structuralChildren(value);
            for (const child of children) {
                expect(child.loc.offset).toBeGreaterThanOrEqual(value.loc.offset);
                expect(rangeEnd(child.loc)).toBeLessThanOrEqual(end);
            }

            for (let position = 1; position < children.length; position++) {
                const previous = children[position - 1];
                const current = children[position];
                if (previous === undefined || current === undefined) {
                    throw new Error("Expected two sibling nodes");
                }

                const previousEnd = rangeEnd(previous.loc);
                const currentEnd = rangeEnd(current.loc);
                const ordered =
                    previousEnd <= current.loc.offset ||
                    (previous.loc.offset === current.loc.offset && previousEnd === currentEnd);
                expect(ordered).toBe(true);
            }
        }

        for (const [key, child] of Object.entries(value)) {
            if (key !== "loc") {
                visit(child);
            }
        }
    };

    visit(document);
}

describe("End positions", () => {
    type EndCase = {
        name: string;
        source: string;
        path: (string | number)[];
        expected: string;
    };

    const endCases: EndCase[] = [
        { name: "document", source: "a = 1\n", path: [], expected: "a = 1\n" },
        { name: "empty document", source: "", path: [], expected: "" },
        { name: "key-value", source: "a = 1 // tail\n", path: ["body", 0], expected: "a = 1" },
        { name: "key path", source: "a = 1 // tail\n", path: ["body", 0, "path"], expected: "a" },
        {
            name: "identifier",
            source: "a = 1 // tail\n",
            path: ["body", 0, "path", "segments", 0],
            expected: "a",
        },
        { name: "integer", source: "a = 1 // tail\n", path: ["body", 0, "value"], expected: "1" },
        {
            name: "trailing comment",
            source: "a = 1 // tail\n",
            path: ["body", 0, "trailingComments", 0],
            expected: "// tail",
        },
        { name: "shorthand key-value", source: "debug", path: ["body", 0], expected: "debug" },
        {
            name: "shorthand key path",
            source: "debug",
            path: ["body", 0, "path"],
            expected: "debug",
        },
        {
            name: "shorthand implied true",
            source: "debug",
            path: ["body", 0, "value"],
            expected: "debug",
        },
        {
            name: "quoted key",
            source: '"a b" = 1',
            path: ["body", 0, "path", "segments", 0],
            expected: '"a b"',
        },
        {
            name: "key path with index",
            source: "a.b[0] = 1",
            path: ["body", 0, "path"],
            expected: "a.b[0]",
        },
        { name: "string", source: 'a = "hi"', path: ["body", 0, "value"], expected: '"hi"' },
        {
            name: "text chunk",
            source: 'a = "hi"',
            path: ["body", 0, "value", "chunks", 0],
            expected: "hi",
        },
        {
            name: "escape sequence chunk",
            source: String.raw`a = "\n"`,
            path: ["body", 0, "value", "chunks", 0],
            expected: String.raw`\n`,
        },
        {
            name: "embedded value chunk",
            source: 'a = "${$name}"',
            path: ["body", 0, "value", "chunks", 0],
            expected: "${$name}",
        },
        {
            name: "variable",
            source: 'a = "${$name}"',
            path: ["body", 0, "value", "chunks", 0, "value"],
            expected: "$name",
        },
        {
            name: "variable key component",
            source: 'a = "${$name}"',
            path: ["body", 0, "value", "chunks", 0, "value", "segments", 0],
            expected: "$name",
        },
        {
            name: "multi-line string with CRLF",
            source: 'a = """x\r\ny"""',
            path: ["body", 0, "value"],
            expected: '"""x\r\ny"""',
        },
        {
            name: "text chunk with CRLF",
            source: 'a = """x\r\ny"""',
            path: ["body", 0, "value", "chunks", 0],
            expected: "x\r\ny",
        },
        { name: "array", source: "a = [1, 2]", path: ["body", 0, "value"], expected: "[1, 2]" },
        {
            name: "array with comment",
            source: "a = [1, // one\n 2]",
            path: ["body", 0, "value"],
            expected: "[1, // one\n 2]",
        },
        {
            name: "comment inside array",
            source: "a = [1, // one\n 2]",
            path: ["body", 0, "value", "values", 1, "leadingComments", 0],
            expected: "// one",
        },
        {
            name: "comment after array item",
            source: "a = [1\n // note\n , 2]",
            path: ["body", 0, "value", "innerComments", 0],
            expected: "// note",
        },
        {
            name: "block",
            source: "a = { b = 1 }",
            path: ["body", 0, "value"],
            expected: "{ b = 1 }",
        },
        {
            name: "block with comment",
            source: "a = {\n // c\n}",
            path: ["body", 0, "value"],
            expected: "{\n // c\n}",
        },
        {
            name: "comment inside block",
            source: "a = {\n // c\n}",
            path: ["body", 0, "value", "innerComments", 0],
            expected: "// c",
        },
        {
            name: "modifier",
            source: "a = trim(1, 2)",
            path: ["body", 0, "value"],
            expected: "trim(1, 2)",
        },
        {
            name: "comment inside modifier",
            source: "a = trim(\n // c\n)",
            path: ["body", 0, "value", "innerComments", 0],
            expected: "// c",
        },
        {
            name: "resolver",
            source: "a = (true => 1 | 2)",
            path: ["body", 0, "value"],
            expected: "(true => 1 | 2)",
        },
        {
            name: "conditional resolver branch",
            source: "a = (true => 1 | 2)",
            path: ["body", 0, "value", "branches", 0],
            expected: "true => 1",
        },
        {
            name: "unconditional resolver branch",
            source: "a = (true => 1 | 2)",
            path: ["body", 0, "value", "branches", 1],
            expected: "2",
        },
        {
            name: "comment inside resolver",
            source: "a = (| // c\n 2\n)",
            path: ["body", 0, "value", "branches", 0, "leadingComments", 0],
            expected: "// c",
        },
        {
            name: "index key component",
            source: "a[0] = 1",
            path: ["body", 0, "path", "segments", 1],
            expected: "[0]",
        },
        {
            name: "index key component with comment",
            source: "a[0 // c\n] = 1",
            path: ["body", 0, "path", "segments", 1],
            expected: "[0 // c\n]",
        },
        {
            name: "float across tokens",
            source: "a = 1.5e3",
            path: ["body", 0, "value"],
            expected: "1.5e3",
        },
        { name: "boolean", source: "a = true", path: ["body", 0, "value"], expected: "true" },
        { name: "null", source: "a = null", path: ["body", 0, "value"], expected: "null" },
        { name: "directive", source: "@noop", path: ["body", 0], expected: "@noop" },
        {
            name: "directive with arguments",
            source: '@allow "a" "b"',
            path: ["body", 0],
            expected: '@allow "a" "b"',
        },
        { name: "nested directive", source: "@a 1 @b 2", path: ["body", 0], expected: "@a 1 @b 2" },
        {
            name: "nested directive node",
            source: "@a 1 @b 2",
            path: ["body", 0, "args", 1],
            expected: "@b 2",
        },
        {
            name: "spread",
            source: "a = [...$items]",
            path: ["body", 0, "value", "values", 0],
            expected: "...$items",
        },
        {
            name: "spread source",
            source: "a = [...$items]",
            path: ["body", 0, "value", "values", 0, "source"],
            expected: "$items",
        },
        {
            name: "zero-width bad expression",
            source: "value = ",
            path: ["body", 0, "value"],
            expected: "",
        },
        { name: "bad statement", source: "= 1\n", path: ["body", 0], expected: "= 1" },
        {
            name: "bad array item",
            source: "value = [1, =, 2]",
            path: ["body", 0, "value", "values", 1],
            expected: "=",
        },
        {
            name: "bad node stops before trivia",
            source: "value = = 1 // c\n",
            path: ["body", 0, "value"],
            expected: "= 1",
        },
        {
            name: "bad node trailing comment",
            source: "value = = 1 // c\n",
            path: ["body", 0, "value", "trailingComments", 0],
            expected: "// c",
        },
        {
            name: "document footer",
            source: "a = 1\n// footer\n",
            path: [],
            expected: "a = 1\n// footer\n",
        },
        {
            name: "document footer comment",
            source: "a = 1\n// footer\n",
            path: ["comments", 0],
            expected: "// footer",
        },
    ];

    test.each(endCases)("$name", (testCase) => {
        const document = parseWithEnds(testCase.source);
        expect(endPositionSlice(testCase.source, locAt(document, testCase.path))).toBe(
            testCase.expected,
        );
    });

    test("every child range is inside its parent and siblings do not overlap", () => {
        const sources = [
            'a = 1\nb = "two"\n',
            'server {\n host = "localhost" // inline\n port = 8080\n nested { enabled }\n}\n',
            'value = [1, "two", true, null, [3]]',
            'value = trim(lower(" X "), 2)',
            'value = (true => "yes" | eq($env, "prod") => 443 | 8080)',
            "value = { ...$base, ...{ a = 1 } }",
            "@import [1, 2] { $host }\nnext = 1\n",
            'value = "Hello, ${$name} ${trim(" x ")} ${(true => "a" | "b")}"',
            'value = """line one\r\nline two ${$x}"""',
            'foo[0].bar["key"] = $config.hosts[1].name',
            String.raw`value = "\n\u0041"`,
            "// lead\nvalue = 1 // tail\n// footer\n",
            "value = ",
            "= 1\n",
            "value = [1, =, 2]",
            "value = { a = 1",
            "value = trim(1 2)",
            "value = (true => 1",
            'value = "unterminated',
            "value[abc] = 1",
            'value = "${$x"',
            "a = 1 b = 2",
            "// first\x7Fsecond\nkey = 1\n",
            "value = [1,,2]",
            "value = { = 1 }",
            'value = (1 => "a" | "b")',
            "value[0 // comment",
        ];

        for (const source of sources) {
            assertEndPositionRanges(source, parseWithEnds(source));
        }
    });

    test("leaves every node without an end property when the option is off", () => {
        const sources = [
            'a = 1\nb = "two"\n',
            'server {\n host = "localhost" // inline\n port = 8080\n nested { enabled }\n}\n',
            'value = [1, "two", true, null, [3]]',
            'value = trim(lower(" X "), 2)',
            'value = (true => "yes" | eq($env, "prod") => 443 | 8080)',
            "value = { ...$base\n ...{ a = 1 }\n }",
            "@import [1, 2] { $host }\nnext = 1\n",
            'value = "Hello, ${$name}"',
            "a[0] = 1",
        ];

        const visit = (value: unknown): void => {
            if (Array.isArray(value)) {
                for (const item of value) {
                    visit(item);
                }
                return;
            }

            if (value === null || typeof value !== "object") {
                return;
            }

            expect(Object.hasOwn(value, "end")).toBe(false);
            for (const child of Object.values(value as Record<string, unknown>)) {
                visit(child);
            }
        };

        for (const source of sources) {
            visit(parse(source));
        }
    });
});
