import { describe, expect, test } from "vitest";
import { BconfError } from "../diagnostics/index.js";
import { Lexer } from "../lexer/index.js";
import { Parser } from "./parser.js";
import type { ParserOpts } from "./types.d.ts";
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
import type { Diagnostic } from "../diagnostics/index.d.ts";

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

function parse(source: string, opts?: ParserOpts): DocumentNode {
    return new Parser(source, { comments: true, ...opts }).parse().document;
}

function parseRecovering(
    input: string,
    opts?: { filename?: string | undefined; maxDepth?: number },
): { document: DocumentNode; diagnostics: Diagnostic[] } {
    const parser = new Parser(input, { ...opts, recover: true, comments: true });
    const { document, diagnostics } = parser.parse();
    diagnostics.sort((left, right) => (left.loc?.offset ?? -1) - (right.loc?.offset ?? -1));
    return { document, diagnostics };
}

function comment(value: string, at: number, invalid = false): CommentNode {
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
    expect(parse(source)).toStrictEqual(createDocumentNode(body, source, 0));
}

function assertRecoveringDocument(source: string, ...body: Statement[]): void {
    expect(parseRecovering(source).document).toStrictEqual(createDocumentNode(body, source, 0));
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
            keyValue(keyPath([identifier("one", 0)], 0), "=", int(1, 6), 0),
            keyValue(
                keyPath([identifier("two", 8)], 8),
                "=",
                string([text("two", 15)], false, 14),
                8,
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
            keyValue(keyPath([identifier("first", 0)], 0), "=", int(1, 8), 0),
            keyValue(keyPath([identifier("second", 10)], 10), "=", int(2, 19), 10),
            keyValue(keyPath([identifier("third", 21)], 21), "=", int(3, 29), 21),
        );
    });

    test("parses semicolon separated statements on one line", () => {
        assertDocument(
            "a = 1; b = 2; c = 3",
            keyValue(keyPath([identifier("a", 0)], 0), "=", int(1, 4), 0),
            keyValue(keyPath([identifier("b", 7)], 7), "=", int(2, 11), 7),
            keyValue(keyPath([identifier("c", 14)], 14), "=", int(3, 18), 14),
        );
    });

    test("ignores empty statements", () => {
        const source = ";;;\na = 1\n;;\n";

        assertDocument(source, keyValue(keyPath([identifier("a", 4)], 4), "=", int(1, 8), 4));
    });

    test("rejects an unexpected closing brace at the root", () => {
        expect(() => parse("}")).toThrow(/Expected a statement/);
    });
});

describe("Parsing", () => {
    test("throws by default and collects diagnostics with recover", () => {
        expect(() => new Parser("value = ").parse()).toThrow(/Expected a value/);

        const parser = new Parser("value = ", { recover: true, filename: "main.bconf" });

        const result = parser.parse();
        expect(result.document.type).toBe("doc");
        expect(result.diagnostics).toHaveLength(1);
        expect(result.diagnostics[0]?.code).toBe("syntax.expected-value");
        expect(result.diagnostics[0]?.filename).toBe("main.bconf");
    });

    test("returns the tokens it parsed", () => {
        const source = "a = [1, // one\n2] ?";
        const parser = new Parser(source, { recover: true });

        expect(parser.parse().tokens).toStrictEqual(
            new Lexer(source, { recover: true }).tokenize().tokens,
        );
    });

    test("leaves out comments by default", () => {
        const source = "// one\na = [1, // two\n2] // three";
        const { document, tokens } = new Parser(source).parse();

        expect(document).toStrictEqual(
            createDocumentNode(
                [
                    keyValue(
                        keyPath([identifier("a", 7)], 7),
                        "=",
                        array([int(1, 12), int(2, 22)], 11),
                        7,
                    ),
                ],
                source,
                0,
            ),
        );
        expect(tokens.map((token) => token.type)).not.toContain("Comment");
    });

    test.each([
        "port = // todo",
        "port = // todo\nhost = 1",
        "port = [1, // todo",
        "port = [1 // todo\n2]",
        "port = trim// todo\n",
        "port = (true => // todo",
        "a.// todo",
        "...// todo",
        "a b // todo",
        "a[1 // todo\n= 2",
        'a = "${ // todo\n"',
    ])("reports the same errors in %j with and without comments", (source) => {
        const plain = new Parser(source, { recover: true }).parse();
        const commented = new Parser(source, { recover: true, comments: true }).parse();

        expect(plain.diagnostics).not.toStrictEqual([]);
        expect(plain.diagnostics).toStrictEqual(commented.diagnostics);
    });

    test("names a comment that is found instead of a value", () => {
        expect(() => new Parser("port = // todo\n").parse()).toThrow(
            "Expected a value but found a comment at 1:8",
        );
    });

    test("combines lexer and parser diagnostics with recover", () => {
        const parser = new Parser("value = $\nother = ", { recover: true });

        const result = parser.parse();
        expect(result.document.type).toBe("doc");
        expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toStrictEqual([
            "syntax.missing-name",
            "syntax.expected-value",
        ]);
    });

    test("reports a missing index integer at the end of the source", () => {
        expect(() => new Parser("foo[").parse()).toThrow(/Expected an integer array index/);
    });

    test("reports a missing index closing bracket at the end of the source", () => {
        expect(() => new Parser("foo[1").parse()).toThrow(/Unclosed array index: expected `]`/);
    });

    test("reports a missing modifier closing parenthesis at the end of the source", () => {
        expect(() => new Parser("key = trim(1").parse()).toThrow(/Unclosed modifier arguments/);
    });

    test("reports a missing spread source at the end of the source", () => {
        expect(() => new Parser("...").parse()).toThrow(/Expected a value/);
    });

    test("reports a missing array spread source", () => {
        expect(() => new Parser("key = [...]").parse()).toThrow(/Expected a value/);
    });

    test("reports an unterminated string at the end of the source", () => {
        expect(() => new Parser('key = "').parse()).toThrow(/Unclosed string/);
    });

    test("reports an unterminated array at the end of the source", () => {
        expect(() => new Parser("key = [").parse()).toThrow(/Unclosed array/);
    });

    test("reports an unterminated resolver at the end of the source", () => {
        expect(() => new Parser("key = (1").parse()).toThrow(/Unclosed resolver/);
    });

    test("reports an unterminated block at the end of the source", () => {
        expect(() => new Parser("key = {").parse()).toThrow(/Unclosed block/);
    });
});

describe("Key-value pairs", () => {
    test("parses a simple key-value pair", () => {
        assertDocument(
            'key = "value"',
            keyValue(
                keyPath([identifier("key", 0)], 0),
                "=",
                string([text("value", 7)], false, 6),
                0,
            ),
        );
    });

    test("parses conditional assignment", () => {
        assertDocument(
            'key ?= "value"',
            keyValue(
                keyPath([identifier("key", 0)], 0),
                "?=",
                string([text("value", 8)], false, 7),
                0,
            ),
        );
    });

    test("parses append assignment", () => {
        assertDocument(
            'key << "value"',
            keyValue(
                keyPath([identifier("key", 0)], 0),
                "<<",
                string([text("value", 8)], false, 7),
                0,
            ),
        );
    });

    test("parses block shorthand as an assignment to a block", () => {
        assertDocument(
            "config { port = 8080 }",
            keyValue(
                keyPath([identifier("config", 0)], 0),
                null,
                block([keyValue(keyPath([identifier("port", 9)], 9), "=", int(8080, 16), 9)], 7),
                0,
            ),
        );
    });

    test("parses a standalone key without an operator or value", () => {
        assertDocument("enabled", keyValue(keyPath([identifier("enabled", 0)], 0), null, null, 0));
    });

    test("distinguishes standalone keys from explicit assignments", () => {
        assertDocument("a", keyValue(keyPath([identifier("a", 0)], 0), null, null, 0));
        assertDocument(
            "a = true",
            keyValue(keyPath([identifier("a", 0)], 0), "=", bool(true, 4), 0),
        );
        assertDocument("$a", keyValue(keyPath([varKey("$a", false, 0)], 0), null, null, 0));
        assertDocument(
            '"a"',
            keyValue(keyPath([string([text("a", 1)], false, 0)], 0), null, null, 0),
        );
        assertDocument("c { }", keyValue(keyPath([identifier("c", 0)], 0), null, block([], 2), 0));
        assertDocument("c = { }", keyValue(keyPath([identifier("c", 0)], 0), "=", block([], 4), 0));
        assertDocument(
            "a.b",
            keyValue(keyPath([identifier("a", 0), identifier("b", 2)], 0), null, null, 0),
        );
    });

    test("parses nested block shorthand", () => {
        assertDocument(
            "server { http { enabled } }",
            keyValue(
                keyPath([identifier("server", 0)], 0),
                null,
                block(
                    [
                        keyValue(
                            keyPath([identifier("http", 9)], 9),
                            null,
                            block(
                                [
                                    keyValue(
                                        keyPath([identifier("enabled", 16)], 16),
                                        null,
                                        null,
                                        16,
                                    ),
                                ],
                                14,
                            ),
                            9,
                        ),
                    ],
                    7,
                ),
                0,
            ),
        );
    });

    test("parses a trailing semicolon after a key-value statement", () => {
        const source = "value = 1;";

        assertDocument(source, keyValue(keyPath([identifier("value", 0)], 0), "=", int(1, 8), 0));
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
            keyValue(keyPath([identifier("true", 0)], 0), "=", int(1, 7), 0),
            keyValue(keyPath([identifier("false", 9)], 9), "=", int(2, 17), 9),
            keyValue(keyPath([identifier("null", 19)], 19), "=", int(3, 26), 19),
        );
    });

    test("allows numeric identifiers as bare keys", () => {
        assertDocument(
            "1234 = true",
            keyValue(keyPath([identifier("1234", 0)], 0), "=", bool(true, 7), 0),
        );
    });

    test("parses quoted keys", () => {
        assertDocument(
            '"another key" = true',
            keyValue(
                keyPath([string([text("another key", 1)], false, 0)], 0),
                "=",
                bool(true, 16),
                0,
            ),
        );
    });

    test("allows a quoted key containing only an embedded value", () => {
        const source = '"${$key}" = 1';

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [string([embedded(variable([varKey("$key", false, 3)], 3), 1)], false, 0)],
                    0,
                ),
                "=",
                int(1, 12),
                0,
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
                                embedded(variable([varKey("$prefix", false, 3)], 3), 1),
                                text("_name", 11),
                            ],
                            false,
                            0,
                        ),
                    ],
                    0,
                ),
                "=",
                bool(true, 20),
                0,
            ),
        );
    });

    test("parses dotted key paths", () => {
        assertDocument(
            'a.b."c".d = true',
            keyValue(
                keyPath(
                    [
                        identifier("a", 0),
                        identifier("b", 2),
                        string([text("c", 5)], false, 4),
                        identifier("d", 8),
                    ],
                    0,
                ),
                "=",
                bool(true, 12),
                0,
            ),
        );
    });

    test("flattens array indexes into the key path", () => {
        assertDocument(
            "foo[0][1] = true",
            keyValue(
                keyPath([identifier("foo", 0), index(0, 3), index(1, 6)], 0),
                "=",
                bool(true, 12),
                0,
            ),
        );
    });

    test("parses boolean and numeric keys after a dot", () => {
        const source = "value.true.123 = 1";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0), identifier("true", 6), identifier("123", 11)], 0),
                "=",
                int(1, 17),
                0,
            ),
        );
    });

    test("parses dotted key paths with indexes on each segment", () => {
        assertDocument(
            "a[0].b[1].c = true",
            keyValue(
                keyPath(
                    [
                        identifier("a", 0),
                        index(0, 1),
                        identifier("b", 5),
                        index(1, 6),
                        identifier("c", 10),
                    ],
                    0,
                ),
                "=",
                bool(true, 14),
                0,
            ),
        );
    });

    test("parses negative and explicitly positive indexes", () => {
        assertDocument(
            "foo[-2][+3] = true",
            keyValue(
                keyPath([identifier("foo", 0), index(-2, 3), index(3, 7)], 0),
                "=",
                bool(true, 14),
                0,
            ),
        );
    });

    test("parses signed indexes with underscores", () => {
        assertDocument(
            "foo[+1_000][-0] = true",
            keyValue(
                keyPath([identifier("foo", 0), index(1000, 3), index(-0, 11)], 0),
                "=",
                bool(true, 18),
                0,
            ),
        );
    });

    test("parses a comment inside an index", () => {
        const source = "value[\n 0 // index\n] = 1";

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [identifier("value", 0), withTrailing(index(0, 5), comment("// index", 10))],
                    0,
                ),
                "=",
                int(1, 23),
                0,
            ),
        );
    });

    test("parses a comment before an index integer", () => {
        const source = "value[// index\n 0] = 1";

        assertDocument(
            source,
            keyValue(
                keyPath(
                    [identifier("value", 0), withLeading(index(0, 5), comment("// index", 6))],
                    0,
                ),
                "=",
                int(1, 21),
                0,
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
            keyValue(keyPath([varKey("$foo", false, 0)], 0), "=", bool(true, 7), 0),
        );
    });

    test("parses constant variable keys", () => {
        assertDocument(
            "$$CONFIG = true",
            keyValue(keyPath([varKey("$$CONFIG", true, 0)], 0), "=", bool(true, 11), 0),
        );
    });

    test("parses dotted variable keys", () => {
        assertDocument(
            "$config.port = 8080",
            keyValue(
                keyPath([varKey("$config", false, 0), identifier("port", 8)], 0),
                "=",
                int(8080, 15),
                0,
            ),
        );
    });

    test("parses mutable variables", () => {
        const source = "value = $foo";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                variable([varKey("$foo", false, 8)], 8),
                0,
            ),
        );
    });

    test("parses constants", () => {
        const source = "value = $$CONFIG";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                variable([varKey("$$CONFIG", true, 8)], 8),
                0,
            ),
        );
    });

    test("parses property access", () => {
        const source = "value = $config.port";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                variable([varKey("$config", false, 8), identifier("port", 16)], 8),
                0,
            ),
        );
    });

    test("parses index access", () => {
        const source = "value = $config.hosts[0]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                variable([varKey("$config", false, 8), identifier("hosts", 16), index(0, 21)], 8),
                0,
            ),
        );
    });

    test("parses chained property and index access", () => {
        const source = "value = $config.hosts[0].name";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                variable(
                    [
                        varKey("$config", false, 8),
                        identifier("hosts", 16),
                        index(0, 21),
                        identifier("name", 25),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses quoted property access", () => {
        const source = 'value = $config."a key"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                variable([varKey("$config", false, 8), string([text("a key", 17)], false, 16)], 8),
                0,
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
        assertDocument(source, keyValue(keyPath([identifier("value", 0)], 0), "=", int(42, 8), 0));
    });

    test("parses negative integers", () => {
        const source = "value = -42";
        assertDocument(source, keyValue(keyPath([identifier("value", 0)], 0), "=", int(-42, 8), 0));
    });

    test("parses explicitly positive integers", () => {
        const source = "value = +42";
        assertDocument(source, keyValue(keyPath([identifier("value", 0)], 0), "=", int(42, 8), 0));
    });

    test("parses negative zero as the integer zero", () => {
        expect(parse("value = -0").body[0]).toMatchObject({ value: { type: "int", value: 0 } });
    });

    test("parses integers with underscores", () => {
        const source = "value = 1_000_000";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", int(1_000_000, 8), 0),
        );
    });

    test("parses explicitly positive integers with underscores", () => {
        const source = "value = +1_000";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", int(1000, 8), 0),
        );
    });

    test("parses negative integers with underscores", () => {
        const source = "value = -1_000";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", int(-1000, 8), 0),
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
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(123.4, 8), 0),
        );
    });

    test("parses negative decimal floats", () => {
        const source = "value = -1.5";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(-1.5, 8), 0),
        );
    });

    test("parses exponent floats", () => {
        const source = "value = 1.2E10";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(1.2e10, 8), 0),
        );
    });

    test("parses negative exponent floats", () => {
        const source = "value = -2e-2";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(-2e-2, 8), 0),
        );
    });

    test("parses explicitly positive exponent floats", () => {
        const source = "value = 2e+2";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(2e2, 8), 0),
        );
    });

    test("parses floats with underscores in both parts", () => {
        const source = "value = 5_349.123_456";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(5349.123456, 8), 0),
        );
    });

    test("parses explicitly positive floats with underscores", () => {
        const source = "value = +5_349.123_456";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(5349.123456, 8), 0),
        );
    });

    test("parses negative floats with underscores", () => {
        const source = "value = -5_349.123_456";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(-5349.123456, 8), 0),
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
                keyValue(keyPath([identifier("value", 0)], 0), "=", float(expected, 8), 0),
            );
        }
    });

    test("rejects numeric literals that overflow", () => {
        expect(() => parse("value = 1e400")).toThrow(/out of range/);
        expect(() => parse("value = -1e400")).toThrow(/out of range/);
    });

    test("accepts numeric literals that underflow", () => {
        const source = "value = 1e-400";
        assertDocument(source, keyValue(keyPath([identifier("value", 0)], 0), "=", float(0, 8), 0));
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
            keyValue(keyPath([identifier("value", 0)], 0), "=", bool(true, 8), 0),
        );
    });

    test("parses false", () => {
        const source = "value = false";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", bool(false, 8), 0),
        );
    });
});

describe("Null", () => {
    test("parses null", () => {
        const source = "value = null";
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", nullLiteral(8), 0),
        );
    });
});

describe("Strings", () => {
    test("parses single-line strings", () => {
        const source = 'value = "hello world"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("hello world", 9)], false, 8),
                0,
            ),
        );
    });

    test("parses empty strings", () => {
        const source = 'value = ""';
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", string([], false, 8), 0),
        );
    });

    test("parses multi-line strings", () => {
        const source = 'value = """line one\n\tline two"""';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("line one\n\tline two", 11)], true, 8),
                0,
            ),
        );
    });

    test("normalizes CRLF in multi-line strings", () => {
        const source = 'value = """line one\r\nline two"""';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("line one\nline two", 11)], true, 8),
                0,
            ),
        );
    });

    test("parses all simple escape sequences", () => {
        const source = String.raw`value = "\b\f\n\r\t\"\$\\"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string(
                    [
                        escape("\b", 9),
                        escape("\f", 11),
                        escape("\n", 13),
                        escape("\r", 15),
                        escape("\t", 17),
                        escape('"', 19),
                        escape("$", 21),
                        escape("\\", 23),
                    ],
                    false,
                    8,
                ),
                0,
            ),
        );
    });

    test("decodes short unicode escapes", () => {
        const source = String.raw`value = "\u0041"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([escape("A", 9)], false, 8),
                0,
            ),
        );
    });

    test("decodes hexadecimal escapes with lowercase letters", () => {
        const source = String.raw`value = "\u00e9"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([escape("é", 9)], false, 8),
                0,
            ),
        );
    });

    test("decodes long unicode escapes", () => {
        const source = String.raw`value = "\U0001F30D"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([escape("🌍", 9)], false, 8),
                0,
            ),
        );
    });

    test("keeps string text and escapes as separate chunks", () => {
        const source = String.raw`value = "hello\nworld"`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("hello", 9), escape("\n", 14), text("world", 16)], false, 8),
                0,
            ),
        );
    });

    test("allows unicode string content", () => {
        const source = 'value = "日本語 你好 🌍"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("日本語 你好 🌍", 9)], false, 8),
                0,
            ),
        );
    });

    test("treats a bare dollar sign as string content", () => {
        const source = 'value = "The total is $10.99"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("The total is $10.99", 9)], false, 8),
                0,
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
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [
                            text("Hello, ", 9),
                            embedded(variable([varKey("$name", false, 18)], 18), 16),
                            text("!", 24),
                        ],
                        false,
                        8,
                    ),
                    0,
                ),
            );
        });
        test("parses a modifier embedded in a string", () => {
            const source = 'value = "${trim(" value ")}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [
                            embedded(
                                modifier("trim", [string([text(" value ", 17)], false, 16)], 11),
                                9,
                            ),
                        ],
                        false,
                        8,
                    ),
                    0,
                ),
            );
        });
        test("parses a directive embedded in a string", () => {
            const source = 'value = "${@exec pwd}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [embedded(directive("@exec", [identifier("pwd", 17)], 11), 9)],
                        false,
                        8,
                    ),
                    0,
                ),
            );
        });
        test("parses a resolver embedded in a string", () => {
            const source = 'value = "${(true => "yes" | "no")}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [
                            embedded(
                                resolver(
                                    [
                                        branch(
                                            string([text("yes", 21)], false, 20),
                                            bool(true, 12),
                                            12,
                                        ),
                                        branch(string([text("no", 29)], false, 28), undefined, 28),
                                    ],
                                    11,
                                ),
                                9,
                            ),
                        ],
                        false,
                        8,
                    ),
                    0,
                ),
            );
        });
        test("parses nested strings inside embedded values", () => {
            const source = 'value = "${"nested ${"deeply nested"}"}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [
                            embedded(
                                string(
                                    [
                                        text("nested ", 12),
                                        embedded(
                                            string([text("deeply nested", 22)], false, 21),
                                            19,
                                        ),
                                    ],
                                    false,
                                    11,
                                ),
                                9,
                            ),
                        ],
                        false,
                        8,
                    ),
                    0,
                ),
            );
        });
        test("parses multiple embedded values in one string", () => {
            const source = 'value = "${$a}-${$b}-${$c}"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [
                            embedded(variable([varKey("$a", false, 11)], 11), 9),
                            text("-", 14),
                            embedded(variable([varKey("$b", false, 17)], 17), 15),
                            text("-", 20),
                            embedded(variable([varKey("$c", false, 23)], 23), 21),
                        ],
                        false,
                        8,
                    ),
                    0,
                ),
            );
        });
        test("parses embedded values in multi-line strings", () => {
            const source = 'value = """multi${"-line"}"""';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [text("multi", 11), embedded(string([text("-line", 19)], false, 18), 16)],
                        true,
                        8,
                    ),
                    0,
                ),
            );
        });
        test("supports whitespace inside an embedded value", () => {
            const source = 'value = "${  $name  }"';
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string([embedded(variable([varKey("$name", false, 13)], 13), 9)], false, 8),
                    0,
                ),
            );
        });
        test("parses a newline after an embedded value", () => {
            const source = 'value = "${\n $name\n}"';

            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string([embedded(variable([varKey("$name", false, 13)], 13), 9)], false, 8),
                    0,
                ),
            );
        });
        test("parses a comment inside an embedded value", () => {
            const source = 'value = "${ // c\n $name }"';

            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    string(
                        [
                            embedded(
                                withLeading(
                                    variable([varKey("$name", false, 18)], 18),
                                    comment("// c", 12),
                                ),
                                9,
                            ),
                        ],
                        false,
                        8,
                    ),
                    0,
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
            keyValue(keyPath([identifier("value", 0)], 0), "=", block([], 8), 0),
        );
    });

    test("parses newline separated statements", () => {
        const source = 'value = {\n host = "localhost"\n port = 8080\n}';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("host", 11)], 11),
                            "=",
                            string([text("localhost", 19)], false, 18),
                            11,
                        ),
                        keyValue(keyPath([identifier("port", 31)], 31), "=", int(8080, 38), 31),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses semicolon separated statements", () => {
        const source = 'value = { host = "localhost"; port = 8080 }';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("host", 10)], 10),
                            "=",
                            string([text("localhost", 18)], false, 17),
                            10,
                        ),
                        keyValue(keyPath([identifier("port", 30)], 30), "=", int(8080, 37), 30),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses nested blocks", () => {
        const source = "value = {\n outer {\n  inner = true\n }\n}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("outer", 11)], 11),
                            null,
                            block(
                                [
                                    keyValue(
                                        keyPath([identifier("inner", 21)], 21),
                                        "=",
                                        bool(true, 29),
                                        21,
                                    ),
                                ],
                                17,
                            ),
                            11,
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses blocks inside arrays", () => {
        const source = 'value = [{"a" = 1}, { b = 2 }]';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [
                        block(
                            [
                                keyValue(
                                    keyPath([string([text("a", 11)], false, 10)], 10),
                                    "=",
                                    int(1, 16),
                                    10,
                                ),
                            ],
                            9,
                        ),
                        block(
                            [keyValue(keyPath([identifier("b", 22)], 22), "=", int(2, 26), 22)],
                            20,
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("consumes comments inside blocks", () => {
        const source = "value = {\n // a comment\n a = 1\n b = 2 // inline comment\n}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        withLeading(
                            keyValue(keyPath([identifier("a", 25)], 25), "=", int(1, 29), 25),
                            comment("// a comment", 11),
                        ),
                        withTrailing(
                            keyValue(keyPath([identifier("b", 32)], 32), "=", int(2, 36), 32),
                            comment("// inline comment", 38),
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses a trailing semicolon inside an inline block", () => {
        const source = "value = { a = 1; }";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block([keyValue(keyPath([identifier("a", 10)], 10), "=", int(1, 14), 10)], 8),
                0,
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
            keyValue(keyPath([identifier("value", 0)], 0), "=", array([], 8), 0),
        );
    });

    test("parses primitive items", () => {
        const source = 'value = [1, "two", true, null]';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [
                        int(1, 9),
                        string([text("two", 13)], false, 12),
                        bool(true, 19),
                        nullLiteral(25),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses nested arrays", () => {
        const source = "value = [[1], [2, [3]]]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [array([int(1, 10)], 9), array([int(2, 15), array([int(3, 19)], 18)], 14)],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses trailing commas", () => {
        const source = "value = [1, 2, 3,]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([int(1, 9), int(2, 12), int(3, 15)], 8),
                0,
            ),
        );
    });

    test("parses multi-line arrays", () => {
        const source = "value = [\n 1,\n 2,\n]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([int(1, 11), int(2, 15)], 8),
                0,
            ),
        );
    });

    test("parses a comment inside an array", () => {
        const source = "value = [\n 1, // one\n 2,\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([int(1, 11), withLeading(int(2, 22), comment("// one", 14))], 8),
                0,
            ),
        );
    });

    test("parses a comment after an array item", () => {
        const source = "value = [\n 1 // one\n, 2\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([withTrailing(int(1, 11), comment("// one", 13)), int(2, 22)], 8),
                0,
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
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("getNumActiveConnections", [], 8),
                0,
            ),
        );
    });

    test("parses a modifier with one argument", () => {
        const source = 'value = ref("server.port")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("ref", [string([text("server.port", 13)], false, 12)], 8),
                0,
            ),
        );
    });

    test("parses a modifier with multiple arguments", () => {
        const source = 'value = date("2025-10-09", "UTC")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier(
                    "date",
                    [
                        string([text("2025-10-09", 14)], false, 13),
                        string([text("UTC", 28)], false, 27),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses trailing commas", () => {
        const source = 'value = date("2025-10-09", "UTC",)';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier(
                    "date",
                    [
                        string([text("2025-10-09", 14)], false, 13),
                        string([text("UTC", 28)], false, 27),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses nested modifiers", () => {
        const source = 'value = trim(lower(" VALUE "))';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier(
                    "trim",
                    [modifier("lower", [string([text(" VALUE ", 20)], false, 19)], 13)],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses spread arguments", () => {
        const source = 'value = getHost(...$hosts, "example.com")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier(
                    "getHost",
                    [
                        spread(variable([varKey("$hosts", false, 19)], 19), 16),
                        string([text("example.com", 28)], false, 27),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses resolvers as arguments", () => {
        const source = 'value = trim((true => "a" | "b"))';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier(
                    "trim",
                    [
                        resolver(
                            [
                                branch(string([text("a", 23)], false, 22), bool(true, 14), 14),
                                branch(string([text("b", 29)], false, 28), undefined, 28),
                            ],
                            13,
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses blocks as arguments", () => {
        const source = "value = keys({ a = 1; b = 2 })";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier(
                    "keys",
                    [
                        block(
                            [
                                keyValue(keyPath([identifier("a", 15)], 15), "=", int(1, 19), 15),
                                keyValue(keyPath([identifier("b", 22)], 22), "=", int(2, 26), 22),
                            ],
                            13,
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses multi-line argument lists", () => {
        const source = "value = clamp(\n 5,\n 1,\n 10,\n)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("clamp", [int(5, 16), int(1, 20), int(10, 24)], 8),
                0,
            ),
        );
    });

    test("parses directives as arguments", () => {
        const source = "value = string(@exec pwd)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("string", [directive("@exec", [identifier("pwd", 21)], 15)], 8),
                0,
            ),
        );
    });

    test("parses modifier arguments that are arrays", () => {
        const source = 'value = concat(["a", "b"], ["c"])';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier(
                    "concat",
                    [
                        array(
                            [
                                string([text("a", 17)], false, 16),
                                string([text("b", 22)], false, 21),
                            ],
                            15,
                        ),
                        array([string([text("c", 29)], false, 28)], 27),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses variables as modifier arguments", () => {
        const source = "value = string($value)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("string", [variable([varKey("$value", false, 15)], 15)], 8),
                0,
            ),
        );
    });

    test("parses a comment inside a modifier", () => {
        const source = "value = trim(\n 1, // one\n 2,\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("trim", [int(1, 15), withLeading(int(2, 26), comment("// one", 18))], 8),
                0,
            ),
        );
    });

    test("parses a comment after a modifier argument", () => {
        const source = "value = trim(\n 1 // one\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("trim", [withTrailing(int(1, 15), comment("// one", 17))], 8),
                0,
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
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver([branch(string([text("value", 10)], false, 9), undefined, 9)], 8),
                0,
            ),
        );
    });

    test("parses multiple unconditional branches", () => {
        const source = 'value = ("a" | "b" | "c")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(string([text("a", 10)], false, 9), undefined, 9),
                        branch(string([text("b", 16)], false, 15), undefined, 15),
                        branch(string([text("c", 22)], false, 21), undefined, 21),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses a leading pipe", () => {
        const source = 'value = (| "a" | "b")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(string([text("a", 12)], false, 11), undefined, 11),
                        branch(string([text("b", 18)], false, 17), undefined, 17),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses conditional branches", () => {
        const source = 'value = (eq($env, "prod") => 443 | 8080)';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(
                            int(443, 29),
                            modifier(
                                "eq",
                                [
                                    variable([varKey("$env", false, 12)], 12),
                                    string([text("prod", 19)], false, 18),
                                ],
                                9,
                            ),
                            9,
                        ),
                        branch(int(8080, 35), undefined, 35),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses boolean literal conditions", () => {
        const source = 'value = (true => "yes" | "no")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(string([text("yes", 18)], false, 17), bool(true, 9), 9),
                        branch(string([text("no", 26)], false, 25), undefined, 25),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses variable conditions", () => {
        const source = "value = ($is_prod => 443 | 8080)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(int(443, 21), variable([varKey("$is_prod", false, 9)], 9), 9),
                        branch(int(8080, 27), undefined, 27),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses nested resolvers as values", () => {
        const source = 'value = (true => (false => "a" | "b") | "c")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(
                            resolver(
                                [
                                    branch(string([text("a", 28)], false, 27), bool(false, 18), 18),
                                    branch(string([text("b", 34)], false, 33), undefined, 33),
                                ],
                                17,
                            ),
                            bool(true, 9),
                            9,
                        ),
                        branch(string([text("c", 41)], false, 40), undefined, 40),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses nested resolvers as conditions", () => {
        const source = 'value = ((true => true | false) => "a" | "b")';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(
                            string([text("a", 36)], false, 35),
                            resolver(
                                [
                                    branch(bool(true, 18), bool(true, 10), 10),
                                    branch(bool(false, 25), undefined, 25),
                                ],
                                9,
                            ),
                            9,
                        ),
                        branch(string([text("b", 42)], false, 41), undefined, 41),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses multi-line resolvers", () => {
        const source = 'value = (\n | eq($env, "prod") => 443\n | 8080\n)';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(
                            int(443, 33),
                            modifier(
                                "eq",
                                [
                                    variable([varKey("$env", false, 16)], 16),
                                    string([text("prod", 23)], false, 22),
                                ],
                                13,
                            ),
                            13,
                        ),
                        branch(int(8080, 40), undefined, 40),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses blocks and arrays as branch values", () => {
        const source = "value = (true => { a = 1 } | [1, 2])";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(
                            block(
                                [keyValue(keyPath([identifier("a", 19)], 19), "=", int(1, 23), 19)],
                                17,
                            ),
                            bool(true, 9),
                            9,
                        ),
                        branch(array([int(1, 30), int(2, 33)], 29), undefined, 29),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses a comment inside a resolver", () => {
        const source = "value = (\n // branch\n true => 1\n | 2\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        withLeading(
                            branch(int(1, 30), bool(true, 22), 22),
                            comment("// branch", 11),
                        ),
                        branch(int(2, 35), undefined, 35),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses comments around a resolver branch", () => {
        const source = "value = (\n | // branch\n true => 1 // value\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        withLeading(
                            branch(
                                withTrailing(int(1, 32), comment("// value", 34)),
                                bool(true, 24),
                                24,
                            ),
                            comment("// branch", 13),
                        ),
                    ],
                    8,
                ),
                0,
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
        expect(() => parse('value = (true "a")')).toThrow(/Expected `\|` or `\)`/);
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
        assertDocument("@noop\n", directive("@noop", [], 0));
    });

    test("parses string arguments", () => {
        assertDocument(
            '@include "./base.bconf"\n',
            directive("@include", [string([text("./base.bconf", 10)], false, 9)], 0),
        );
    });

    test("parses multiple string arguments", () => {
        assertDocument(
            '@allow "192.168.1.1" "192.168.1.2"\n',
            directive(
                "@allow",
                [
                    string([text("192.168.1.1", 8)], false, 7),
                    string([text("192.168.1.2", 22)], false, 21),
                ],
                0,
            ),
        );
    });

    test("parses a directive as a value", () => {
        assertDocument(
            "result = @emit ok",
            keyValue(
                keyPath([identifier("result", 0)], 0),
                "=",
                directive("@emit", [identifier("ok", 15)], 9),
                0,
            ),
        );
    });

    test("parses a directive inside an array", () => {
        const source = 'value = [@emit "first", "second"]';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [
                        directive("@emit", [string([text("first", 16)], false, 15)], 9),
                        string([text("second", 25)], false, 24),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses a directive inside a block", () => {
        const source = "value = {\n @allow localhost\n port = 8080\n}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        directive("@allow", [identifier("localhost", 18)], 11),
                        keyValue(keyPath([identifier("port", 29)], 29), "=", int(8080, 36), 29),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses a directive as a modifier argument", () => {
        const source = "value = string(@exec pwd)";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("string", [directive("@exec", [identifier("pwd", 21)], 15)], 8),
                0,
            ),
        );
    });

    test("parses a trailing semicolon after a directive", () => {
        const source = "@noop; key = 1";

        assertDocument(
            source,
            directive("@noop", [], 0),
            keyValue(keyPath([identifier("key", 7)], 7), "=", int(1, 13), 7),
        );
    });

    describe("Arguments", () => {
        test("parses bare identifier arguments", () => {
            assertDocument("@deny ssh\n", directive("@deny", [identifier("ssh", 6)], 0));
        });
        test("parses number, boolean, and null arguments", () => {
            assertDocument(
                "@values 123 true false null\n",
                directive(
                    "@values",
                    [int(123, 8), bool(true, 12), bool(false, 17), nullLiteral(23)],
                    0,
                ),
            );
        });
        test("parses array and block arguments", () => {
            assertDocument(
                "@import [1, 2] { $host }\n",
                directive(
                    "@import",
                    [
                        array([int(1, 9), int(2, 12)], 8),
                        block(
                            [keyValue(keyPath([varKey("$host", false, 17)], 17), null, null, 17)],
                            15,
                        ),
                    ],
                    0,
                ),
            );
        });
        test("parses variable and modifier arguments", () => {
            assertDocument(
                "@allow $ports trim($name)\n",
                directive(
                    "@allow",
                    [
                        variable([varKey("$ports", false, 7)], 7),
                        modifier("trim", [variable([varKey("$name", false, 19)], 19)], 14),
                    ],
                    0,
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
                                branch(string([text("a", 17)], false, 16), bool(true, 8), 8),
                                branch(string([text("b", 23)], false, 22), undefined, 22),
                            ],
                            7,
                        ),
                    ],
                    0,
                ),
            );
        });
        test("parses a directive argument that is itself a directive", () => {
            assertDocument(
                "@wrapper @inner arg\n",
                directive("@wrapper", [directive("@inner", [identifier("arg", 16)], 9)], 0),
            );
        });
        test("parses nested directives left to right", () => {
            assertDocument(
                "@directive arg1 @nested arg2 arg3\n",
                directive(
                    "@directive",
                    [
                        identifier("arg1", 11),
                        directive("@nested", [identifier("arg2", 24), identifier("arg3", 29)], 16),
                    ],
                    0,
                ),
            );
        });
        test("gives nested directives all of the remaining arguments", () => {
            assertDocument(
                "@a 1 @b 2 @c 3 4\n",
                directive(
                    "@a",
                    [
                        int(1, 3),
                        directive(
                            "@b",
                            [int(2, 8), directive("@c", [int(3, 13), int(4, 15)], 10)],
                            5,
                        ),
                    ],
                    0,
                ),
            );
        });
        test("treats whitespace separated identifiers after a nested directive as its arguments", () => {
            assertDocument(
                "@root a @child b c d\n",
                directive(
                    "@root",
                    [
                        identifier("a", 6),
                        directive(
                            "@child",
                            [identifier("b", 15), identifier("c", 17), identifier("d", 19)],
                            8,
                        ),
                    ],
                    0,
                ),
            );
        });
        test("stops directive arguments at a newline", () => {
            const source = "@first one\ntwo = 2\n";

            assertDocument(
                source,
                directive("@first", [identifier("one", 7)], 0),
                keyValue(keyPath([identifier("two", 11)], 11), "=", int(2, 17), 11),
            );
        });
        test("stops directive arguments at a semicolon", () => {
            assertDocument(
                "@first one; two = 2",
                directive("@first", [identifier("one", 7)], 0),
                keyValue(keyPath([identifier("two", 12)], 12), "=", int(2, 18), 12),
            );
        });
        test("stops directive arguments at a block closing brace", () => {
            const source = "value = {\n @allow one\n}";
            assertDocument(
                source,
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    block([directive("@allow", [identifier("one", 18)], 11)], 8),
                    0,
                ),
            );
        });
        test("distinguishes an identifier argument from a modifier argument", () => {
            assertDocument(
                '@run task trim("name")\n',
                directive(
                    "@run",
                    [
                        identifier("task", 5),
                        modifier("trim", [string([text("name", 16)], false, 15)], 10),
                    ],
                    0,
                ),
            );
        });
        test("does not treat a separate parenthesized value as a modifier", () => {
            assertDocument(
                '@run task (true => "a" | "b")\n',
                directive(
                    "@run",
                    [
                        identifier("task", 5),
                        resolver(
                            [
                                branch(string([text("a", 20)], false, 19), bool(true, 11), 11),
                                branch(string([text("b", 26)], false, 25), undefined, 25),
                            ],
                            10,
                        ),
                    ],
                    0,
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
                            [keyValue(keyPath([varKey("$host", false, 10)], 10), null, null, 10)],
                            8,
                        ),
                    ],
                    0,
                ),
                keyValue(keyPath([identifier("next", 18)], 18), "=", int(1, 25), 18),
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
                            [keyValue(keyPath([varKey("$host", false, 10)], 10), null, null, 10)],
                            8,
                        ),
                    ],
                    0,
                ),
                keyValue(keyPath([identifier("next", 19)], 19), "=", int(1, 26), 19),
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
                                        [identifier("a", 16), identifier("b", 18)],
                                        9,
                                    ),
                                    undefined,
                                    9,
                                ),
                            ],
                            8,
                        ),
                        identifier("c", 21),
                        identifier("d", 23),
                    ],
                    0,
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
                            [keyValue(keyPath([identifier("a", 11)], 11), "=", int(1, 15), 11)],
                            8,
                        ),
                        identifier("extra", 19),
                    ],
                    0,
                ),
            );
        });
        test("keeps an argument after a multi-line array", () => {
            const source = "@allow [\n 1,\n 2,\n] tail\n";

            assertDocument(
                source,
                directive(
                    "@allow",
                    [array([int(1, 10), int(2, 14)], 7), identifier("tail", 19)],
                    0,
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
                        modifier("trim", [string([text(" x ", 15)], false, 14)], 7),
                        identifier("tail", 22),
                    ],
                    0,
                ),
            );
        });
        test("keeps an argument after a multi-line string", () => {
            const source = '@allow """hi\nthere""" tail\n';

            assertDocument(
                source,
                directive(
                    "@allow",
                    [string([text("hi\nthere", 10)], true, 7), identifier("tail", 22)],
                    0,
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
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [int(1, 9), spread(variable([varKey("$rest", false, 15)], 15), 12), int(2, 22)],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses spread array literals", () => {
        const source = "value = [...[1, 2], 3]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([spread(array([int(1, 13), int(2, 16)], 12), 9), int(3, 20)], 8),
                0,
            ),
        );
    });

    test("parses a variable spread in an array", () => {
        const source = "value = [...$ports]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([spread(variable([varKey("$ports", false, 12)], 12), 9)], 8),
                0,
            ),
        );
    });

    test("parses a modifier spread in an array", () => {
        const source = "value = [...getPorts()]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([spread(modifier("getPorts", [], 12), 9)], 8),
                0,
            ),
        );
    });

    test("parses a resolver spread in an array", () => {
        const source = "value = [...(true => [1, 2] | [3])]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [
                        spread(
                            resolver(
                                [
                                    branch(array([int(1, 22), int(2, 25)], 21), bool(true, 13), 13),
                                    branch(array([int(3, 31)], 30), undefined, 30),
                                ],
                                12,
                            ),
                            9,
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses an inline array spread", () => {
        const source = "value = [...[1, 2]]";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([spread(array([int(1, 13), int(2, 16)], 12), 9)], 8),
                0,
            ),
        );
    });

    test("parses a block spread statement", () => {
        const source = "value = {\n ...$base\n port = 8080\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        spread(variable([varKey("$base", false, 14)], 14), 11),
                        keyValue(keyPath([identifier("port", 21)], 21), "=", int(8080, 28), 21),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses an inline block spread statement", () => {
        const source = 'value = {\n ...{ host = "localhost"; port = 80 }\n port = 8080\n}';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        spread(
                            block(
                                [
                                    keyValue(
                                        keyPath([identifier("host", 16)], 16),
                                        "=",
                                        string([text("localhost", 24)], false, 23),
                                        16,
                                    ),
                                    keyValue(
                                        keyPath([identifier("port", 36)], 36),
                                        "=",
                                        int(80, 43),
                                        36,
                                    ),
                                ],
                                14,
                            ),
                            11,
                        ),
                        keyValue(keyPath([identifier("port", 49)], 49), "=", int(8080, 56), 49),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses multiple spreads", () => {
        const source = "value = {\n ...$a\n ...$b\n ...$c\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        spread(variable([varKey("$a", false, 14)], 14), 11),
                        spread(variable([varKey("$b", false, 21)], 21), 18),
                        spread(variable([varKey("$c", false, 28)], 28), 25),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("parses a trailing semicolon after a block spread", () => {
        const source = "value = { ...$items; }";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block([spread(variable([varKey("$items", false, 13)], 13), 10)], 8),
                0,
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
                createDocumentNode([], source, 0),
                comment("// first", 0),
                comment("// second", 9),
            ),
        );
    });

    test("ignores a full-line comment", () => {
        const source = "// comment\nkey = 1\n";

        assertDocument(
            source,
            withLeading(
                keyValue(keyPath([identifier("key", 11)], 11), "=", int(1, 17), 11),
                comment("// comment", 0),
            ),
        );
    });

    test("skips inline comments", () => {
        const source = 'key = "value" // comment\nnext = 1\n';

        assertDocument(
            source,
            withTrailing(
                keyValue(
                    keyPath([identifier("key", 0)], 0),
                    "=",
                    string([text("value", 7)], false, 6),
                    0,
                ),
                comment("// comment", 14),
            ),
            keyValue(keyPath([identifier("next", 25)], 25), "=", int(1, 32), 25),
        );
    });

    test("does not treat comment markers inside strings as comments", () => {
        const source = 'value = "// not a comment"';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("// not a comment", 9)], false, 8),
                0,
            ),
        );
    });

    test("does not treat comment markers inside multi-line strings as comments", () => {
        const source = 'value = """// not a comment"""';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("// not a comment", 11)], true, 8),
                0,
            ),
        );
    });

    test("ignores consecutive comments", () => {
        const source = "// one\n// two\n// three\nkey = 1\n";

        assertDocument(
            source,
            withLeading(
                keyValue(keyPath([identifier("key", 23)], 23), "=", int(1, 29), 23),
                comment("// one", 0),
                comment("// two", 7),
                comment("// three", 14),
            ),
        );
    });

    test("consumes all comment text tokens until a newline", () => {
        const source = "// first\x7Fsecond\nkey = 1\n";

        assertRecoveringDocument(
            source,
            withLeading(
                keyValue(keyPath([identifier("key", 16)], 16), "=", int(1, 22), 16),
                comment("// first\x7Fsecond", 0, true),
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
                    [keyValue(keyPath([identifier("key", 0)], 0), "=", int(1, 6), 0)],
                    source,
                    0,
                ),
                comment("// footer", 8),
            ),
        );
    });

    test("attaches an inline comment at EOF to the preceding statement", () => {
        const source = "key = 1 // note";

        assertDocument(
            source,
            withTrailing(
                keyValue(keyPath([identifier("key", 0)], 0), "=", int(1, 6), 0),
                comment("// note", 8),
            ),
        );
    });

    test("attaches a comment in an empty block to the block", () => {
        const source = "value = {\n // only\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(block([], 8), comment("// only", 11)),
                0,
            ),
        );
    });

    test("attaches a block footer comment to the block", () => {
        const source = "value = {\n a = 1\n // footer\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(
                    block([keyValue(keyPath([identifier("a", 11)], 11), "=", int(1, 15), 11)], 8),
                    comment("// footer", 18),
                ),
                0,
            ),
        );
    });

    test("attaches a leading comment to the first array item", () => {
        const source = "value = [\n // first\n 1,\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([withLeading(int(1, 21), comment("// first", 11))], 8),
                0,
            ),
        );
    });

    test("attaches a comment in an empty array to the array", () => {
        const source = "value = [\n // only\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(array([], 8), comment("// only", 11)),
                0,
            ),
        );
    });

    test("attaches a leading comment to the first modifier argument", () => {
        const source = "value = trim(\n // first\n 1\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("trim", [withLeading(int(1, 25), comment("// first", 15))], 8),
                0,
            ),
        );
    });

    test("attaches a comment in an empty modifier to the modifier", () => {
        const source = "value = trim(\n // only\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(modifier("trim", [], 8), comment("// only", 15)),
                0,
            ),
        );
    });

    test("attaches a comment after a resolver pipe to the next branch", () => {
        const source = "value = (| // second\n 2\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [withLeading(branch(int(2, 22), undefined, 22), comment("// second", 11))],
                    8,
                ),
                0,
            ),
        );
    });

    test("flushes a leading comment group after a blank line", () => {
        const source = "// one\n\nkey = 1\n";

        expect(parse(source)).toStrictEqual(
            withComments(
                createDocumentNode(
                    [keyValue(keyPath([identifier("key", 8)], 8), "=", int(1, 14), 8)],
                    source,
                    0,
                ),
                comment("// one", 0),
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
                            keyValue(keyPath([identifier("key", 15)], 15), "=", int(1, 21), 15),
                            comment("// two", 8),
                        ),
                    ],
                    source,
                    0,
                ),
                comment("// one", 0),
            ),
        );
    });

    test("attaches an own-line comment to the next statement", () => {
        const source = "foo = 1\n// note\nbar = 2\n";

        assertDocument(
            source,
            keyValue(keyPath([identifier("foo", 0)], 0), "=", int(1, 6), 0),
            withLeading(
                keyValue(keyPath([identifier("bar", 16)], 16), "=", int(2, 22), 16),
                comment("// note", 8),
            ),
        );
    });

    test("flushes an own-line comment before a blank line", () => {
        const source = "foo = 1\n// note\n\nbar = 2\n";

        expect(parse(source)).toStrictEqual(
            withComments(
                createDocumentNode(
                    [
                        keyValue(keyPath([identifier("foo", 0)], 0), "=", int(1, 6), 0),
                        keyValue(keyPath([identifier("bar", 17)], 17), "=", int(2, 23), 17),
                    ],
                    source,
                    0,
                ),
                comment("// note", 8),
            ),
        );
    });

    test("flushes comments before an array comma to the array", () => {
        const source = "value = [1\n // note\n , 2]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(array([int(1, 9), int(2, 23)], 8), comment("// note", 12)),
                0,
            ),
        );
    });

    test("flushes comments after an array comma when followed by a blank line", () => {
        const source = "value = [1,\n // note\n\n 2]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(array([int(1, 9), int(2, 23)], 8), comment("// note", 13)),
                0,
            ),
        );
    });

    test("flushes comments before a modifier comma to the modifier", () => {
        const source = "value = trim(1\n // note\n , 2)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(modifier("trim", [int(1, 13), int(2, 27)], 8), comment("// note", 16)),
                0,
            ),
        );
    });

    test("flushes comments after a resolver pipe when followed by a blank line", () => {
        const source = "value = (| // note\n\n 2)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(resolver([branch(int(2, 21), undefined, 21)], 8), comment("// note", 11)),
                0,
            ),
        );
    });

    test("flushes index comments separated by a blank line to the index", () => {
        const source = "value[\n // note\n\n 0] = 1";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0), withInner(index(0, 5), comment("// note", 8))], 0),
                "=",
                int(1, 23),
                0,
            ),
        );
    });

    test("flushes embedded comments separated from the value by a blank line", () => {
        const source = 'value = "${\n // note\n\n $name }"';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string(
                    [
                        withInner(
                            embedded(variable([varKey("$name", false, 23)], 23), 9),
                            comment("// note", 13),
                        ),
                    ],
                    false,
                    8,
                ),
                0,
            ),
        );
    });

    test("flushes embedded comments after a value to the chunk", () => {
        const source = 'value = "${$name\n // note\n}"';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string(
                    [
                        withInner(
                            embedded(variable([varKey("$name", false, 11)], 11), 9),
                            comment("// note", 18),
                        ),
                    ],
                    false,
                    8,
                ),
                0,
            ),
        );
    });

    test("flushes comments before a resolver arrow to the branch", () => {
        const source = "value = (true\n // note\n\n => 1)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [withInner(branch(int(1, 28), bool(true, 9), 9), comment("// note", 15))],
                    8,
                ),
                0,
            ),
        );
    });

    test("attaches a trailing comment to an embedded value", () => {
        const source = 'value = "${$name // note\n}"';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string(
                    [
                        embedded(
                            withTrailing(
                                variable([varKey("$name", false, 11)], 11),
                                comment("// note", 17),
                            ),
                            9,
                        ),
                    ],
                    false,
                    8,
                ),
                0,
            ),
        );
    });

    test("attaches a comment-only embedded value to a bad expression", () => {
        const source = 'value = "${ // only\n}"';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string(
                    [embedded(withLeading(createBadExpression(20), comment("// only", 12)), 9)],
                    false,
                    8,
                ),
                0,
            ),
        );
    });

    test("attaches comments around a resolver arrow", () => {
        const source = "value = (true // cond\n => // value\n 1)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(
                            withLeading(int(1, 36), comment("// value", 26)),
                            withTrailing(bool(true, 9), comment("// cond", 14)),
                            9,
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("attaches an inline comment after a directive to the directive", () => {
        const source = "@noop // note\n";

        assertDocument(source, withTrailing(directive("@noop", [], 0), comment("// note", 6)));
    });

    test("attaches a comment after a trailing array comma to the array", () => {
        const source = "value = [1, // tail\n]";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(array([int(1, 9)], 8), comment("// tail", 12)),
                0,
            ),
        );
    });

    test("attaches a comment after a trailing modifier comma to the modifier", () => {
        const source = "value = trim(1, // tail\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                withInner(modifier("trim", [int(1, 13)], 8), comment("// tail", 16)),
                0,
            ),
        );
    });

    test("attaches a resolver footer comment to the branch", () => {
        const source = "value = (1\n // footer\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver([withInner(branch(int(1, 9), undefined, 9), comment("// footer", 12))], 8),
                0,
            ),
        );
    });

    test("attaches an inline comment after a semicolon to the preceding statement", () => {
        const source = "value = { a = 1; // tail\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        withTrailing(
                            keyValue(keyPath([identifier("a", 10)], 10), "=", int(1, 14), 10),
                            comment("// tail", 17),
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });
});

describe("Error recovery", () => {
    test("produces a bad expression for an invalid value", () => {
        assertRecoveringDocument(
            "value = ",
            keyValue(keyPath([identifier("value", 0)], 0), "=", createBadExpression(8), 0),
        );
    });

    test("produces a bad statement for an invalid statement start", () => {
        assertRecoveringDocument("= 1", createBadStatement(0));
    });

    test("recovers an array item at the next comma", () => {
        const source = "value = [1, =, 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([int(1, 9), createBadExpression(12), int(2, 15)], 8),
                0,
            ),
        );
    });

    test("recovers from an unexpected closing brace at the document root", () => {
        const source = "}\nkey = 1\n";

        assertRecoveringDocument(
            source,
            createBadStatement(0),
            keyValue(keyPath([identifier("key", 2)], 2), "=", int(1, 8), 2),
        );
    });

    test("recovers a bad block statement at the next newline", () => {
        const source = "value = { = 1\n key = 2\n}";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        createBadStatement(10),
                        keyValue(keyPath([identifier("key", 15)], 15), "=", int(2, 21), 15),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers a bad block statement at the next semicolon", () => {
        const source = "value = { = 1; key = 2 }";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        createBadStatement(10),
                        keyValue(keyPath([identifier("key", 15)], 15), "=", int(2, 21), 15),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers an array item at the closing bracket", () => {
        const source = "value = [1, =]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([int(1, 9), createBadExpression(12)], 8),
                0,
            ),
        );
    });

    test("recovers a bad modifier argument at the next comma", () => {
        const source = "value = trim(1, =, 2)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("trim", [int(1, 13), createBadExpression(16), int(2, 19)], 8),
                0,
            ),
        );
    });

    test("recovers a bad resolver branch at the next pipe", () => {
        const source = "value = (true => 1 | = | 2)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(int(1, 17), bool(true, 9), 9),
                        branch(createBadExpression(21), undefined, 21),
                        branch(int(2, 25), undefined, 25),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers a nested modifier error without losing the array item", () => {
        const source = "value = [trim(1, =, 2), 3]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [
                        modifier("trim", [int(1, 14), createBadExpression(17), int(2, 20)], 9),
                        int(3, 24),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers an embedded block literal as a bad expression", () => {
        const source = 'value = "${{ a = 1 }}"';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([embedded(createBadExpression(11), 9)], false, 8),
                0,
            ),
        );
    });

    test("recovers an invalid spread source as a spread of a bad expression", () => {
        const source = "value = [...1]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([spread(createBadExpression(12), 9)], 8),
                0,
            ),
        );
    });

    test("recovers inside the array after a number that is out of range", () => {
        const { document, diagnostics } = parseRecovering("x = [1e999, 2]\ny = 1");

        expect(diagnostics.map((diagnostic) => diagnostic.code)).toStrictEqual([
            "syntax.number-out-of-range",
        ]);
        expect(document.body).toHaveLength(2);
    });

    test("recovers an invalid resolver condition as a bad expression", () => {
        const source = 'value = (1 => "a" | "b")';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(string([text("a", 15)], false, 14), createBadExpression(9), 9),
                        branch(string([text("b", 21)], false, 20), undefined, 20),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers an empty quoted key and continues with the value", () => {
        const source = '"" = 1';

        assertRecoveringDocument(
            source,
            keyValue(keyPath([createBadExpression(0)], 0), "=", int(1, 5), 0),
        );
    });

    test("attaches leading comments to a bad statement", () => {
        const source = "value = { // c\n = 1\n key = 2\n}";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        withLeading(createBadStatement(16), comment("// c", 10)),
                        keyValue(keyPath([identifier("key", 21)], 21), "=", int(2, 27), 21),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers a bad index and continues with the assignment", () => {
        const source = "value[=] = 1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0), createBadExpression(6)], 0),
                "=",
                int(1, 11),
                0,
            ),
        );
    });

    test("recovers without stopping at delimiters inside nested values", () => {
        const source = "value = [= [1], 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([createBadExpression(9), int(2, 16)], 8),
                0,
            ),
        );
    });

    test("attaches comments to a bad resolver branch", () => {
        const source = "value = ( // only\n)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        withLeading(
                            branch(createBadExpression(18), undefined, 18),
                            comment("// only", 10),
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers an unterminated array and keeps its items", () => {
        const source = "value = [1, 2";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([int(1, 9), int(2, 12), createBadExpression(13)], 8),
                0,
            ),
        );
    });

    test("recovers an unterminated block and keeps its statements", () => {
        const source = "value = { a = 1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        keyValue(keyPath([identifier("a", 10)], 10), "=", int(1, 14), 10),
                        createBadStatement(15),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers an unterminated modifier and keeps its arguments", () => {
        const source = "value = trim(1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                modifier("trim", [int(1, 13), createBadExpression(14)], 8),
                0,
            ),
        );
    });

    test("recovers an unterminated resolver and keeps its branches", () => {
        const source = "value = (1";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver(
                    [
                        branch(int(1, 9), undefined, 9),
                        branch(createBadExpression(10), undefined, 10),
                    ],
                    8,
                ),
                0,
            ),
        );
    });

    test("collects comments encountered during recovery", () => {
        const source = "value = [= // note\n, 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array(
                    [withTrailing(createBadExpression(9), comment("// note", 11)), int(2, 21)],
                    8,
                ),
                0,
            ),
        );
    });

    test("recovers an error inside a directive argument", () => {
        const source = "value = @d (true => 1 | = | 2)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                directive(
                    "@d",
                    [
                        resolver(
                            [
                                branch(int(1, 20), bool(true, 12), 12),
                                branch(createBadExpression(24), undefined, 24),
                                branch(int(2, 28), undefined, 28),
                            ],
                            11,
                        ),
                    ],
                    8,
                ),
                0,
            ),
        );
    });
});

describe("Recovering broken containers", () => {
    test("keeps the items of an unclosed array", () => {
        const source = "a = [1, 2";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array([int(1, 5), int(2, 8), createBadExpression(9)], 4),
                0,
            ),
        );
    });

    test("continues with statements after an unclosed array", () => {
        const source = "a = [1, 2\nb = 3\nc = 4";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array([int(1, 5), int(2, 8), createBadExpression(10)], 4),
                0,
            ),
            keyValue(keyPath([identifier("b", 10)], 10), "=", int(3, 14), 10),
            keyValue(keyPath([identifier("c", 16)], 16), "=", int(4, 20), 16),
        );
    });

    test("stops an array before a statement that follows its separator", () => {
        const source = "a = [1,\nb = 2";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array([int(1, 5), createBadExpression(8)], 4),
                0,
            ),
            keyValue(keyPath([identifier("b", 8)], 8), "=", int(2, 12), 8),
        );
    });

    test("keeps array items on both sides of a bad separator", () => {
        const source = "a = [1 2, 3]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array([int(1, 5), createBadExpression(7), int(3, 10)], 4),
                0,
            ),
        );
    });

    test("keeps modifier arguments before a statement", () => {
        const source = "a = f(1, 2\nb = 3";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                modifier("f", [int(1, 6), int(2, 9), createBadExpression(11)], 4),
                0,
            ),
            keyValue(keyPath([identifier("b", 11)], 11), "=", int(3, 15), 11),
        );
    });

    test("keeps resolver branches before a statement", () => {
        const source = "a = (true => 1 | $x\nb = 3";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                resolver(
                    [
                        branch(int(1, 13), bool(true, 5), 5),
                        branch(variable([varKey("$x", false, 17)], 17), undefined, 17),
                        branch(createBadExpression(20), undefined, 20),
                    ],
                    4,
                ),
                0,
            ),
            keyValue(keyPath([identifier("b", 20)], 20), "=", int(3, 24), 20),
        );
    });

    test("keeps an array inside a modifier that closes after it", () => {
        const source = "a = f([1, 2)\nb = 3";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                modifier("f", [array([int(1, 7), int(2, 10), createBadExpression(11)], 6)], 4),
                0,
            ),
            keyValue(keyPath([identifier("b", 13)], 13), "=", int(3, 17), 13),
        );
    });

    test("keeps a block closed by an enclosing block", () => {
        const source = "s {\n a = [1, 2\n}\nb = 3";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("s", 0)], 0),
                null,
                block(
                    [
                        keyValue(
                            keyPath([identifier("a", 5)], 5),
                            "=",
                            array([int(1, 10), int(2, 13), createBadExpression(15)], 9),
                            5,
                        ),
                    ],
                    2,
                ),
                0,
            ),
            keyValue(keyPath([identifier("b", 17)], 17), "=", int(3, 21), 17),
        );
    });

    test("keeps the statements of an unclosed block", () => {
        const source = 's {\n host = "x"\n port = 1';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("s", 0)], 0),
                null,
                block(
                    [
                        keyValue(
                            keyPath([identifier("host", 5)], 5),
                            "=",
                            string([text("x", 13)], false, 12),
                            5,
                        ),
                        keyValue(keyPath([identifier("port", 17)], 17), "=", int(1, 24), 17),
                        createBadStatement(25),
                    ],
                    2,
                ),
                0,
            ),
        );
    });

    test("keeps a block closed through an enclosing array", () => {
        const source = "a = [{ b = 1 ]\nc = 2";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array(
                    [
                        block(
                            [
                                keyValue(keyPath([identifier("b", 7)], 7), "=", int(1, 11), 7),
                                createBadStatement(13),
                            ],
                            5,
                        ),
                    ],
                    4,
                ),
                0,
            ),
            keyValue(keyPath([identifier("c", 15)], 15), "=", int(2, 19), 15),
        );
    });

    test("recovers a key path index at the assignment operator", () => {
        const source = "foo[0 = 1\nb = 2";

        assertRecoveringDocument(
            source,
            keyValue(keyPath([identifier("foo", 0), createBadExpression(6)], 0), "=", int(1, 8), 0),
            keyValue(keyPath([identifier("b", 10)], 10), "=", int(2, 14), 10),
        );
    });

    test("keeps a directive argument closed before a statement", () => {
        const source = "@use [1, 2\nb = 3";

        assertRecoveringDocument(
            source,
            directive("@use", [array([int(1, 6), int(2, 9), createBadExpression(11)], 5)], 0),
            keyValue(keyPath([identifier("b", 11)], 11), "=", int(3, 15), 11),
        );
    });

    test("keeps an embedded modifier that stops at the embedded closer", () => {
        const source = 'a = "${f(1}"';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                string(
                    [embedded(modifier("f", [int(1, 9), createBadExpression(10)], 7), 5)],
                    false,
                    4,
                ),
                0,
            ),
        );
    });

    const rows = [
        { source: "a = [1, 2", code: "syntax.unclosed", offset: 9 },
        { source: "a = [1, 2\nb = 3\nc = 4", code: "syntax.expected-token", offset: 10 },
        { source: "a = [1,\nb = 2", code: "syntax.expected-token", offset: 10 },
        { source: "a = [1 2, 3]", code: "syntax.expected-token", offset: 7 },
        { source: "a = f(1, 2\nb = 3", code: "syntax.expected-token", offset: 11 },
        { source: "a = (true => 1 | $x\nb = 3", code: "syntax.expected-token", offset: 20 },
        { source: "a = f([1, 2)\nb = 3", code: "syntax.expected-token", offset: 11 },
        { source: "s {\n a = [1, 2\n}\nb = 3", code: "syntax.expected-token", offset: 15 },
        { source: 's {\n host = "x"\n port = 1', code: "syntax.unclosed", offset: 25 },
        {
            source: "a = [{ b = 1 ]\nc = 2",
            code: "syntax.expected-statement-terminator",
            offset: 13,
        },
        { source: "foo[0 = 1\nb = 2", code: "syntax.expected-token", offset: 6 },
        { source: "@use [1, 2\nb = 3", code: "syntax.expected-token", offset: 11 },
        { source: 'a = "${f(1}"', code: "syntax.expected-token", offset: 10 },
    ];

    test.each(rows)("strict mode keeps its first error for $source", ({ source, code, offset }) => {
        const error = getThrown(() => parse(source));

        expect(error.code).toBe(code);
        expect(error.loc?.offset).toBe(offset);
    });

    test("keeps comments inside an unclosed array", () => {
        const source = "a = [1, // one\n// two\n2";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array(
                    [
                        int(1, 5),
                        withLeading(int(2, 22), comment("// one", 8), comment("// two", 15)),
                        createBadExpression(23),
                    ],
                    4,
                ),
                0,
            ),
        );
    });

    test("attaches skipped comments to the recovered bad item", () => {
        const source = "a = [1, 2 = // note\nb = 3";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array(
                    [
                        int(1, 5),
                        int(2, 8),
                        withTrailing(createBadExpression(10), comment("// note", 12)),
                    ],
                    4,
                ),
                0,
            ),
            keyValue(keyPath([identifier("b", 20)], 20), "=", int(3, 24), 20),
        );
    });
});

describe("Nesting limits", () => {
    const limit = 25;

    // The offset is the opening token that goes one level past the limit.
    const kinds = [
        {
            name: "arrays",
            build: (depth: number): string => `a = ${"[".repeat(depth)}${"]".repeat(depth)}`,
            overOffset: 4 + limit,
        },
        {
            name: "blocks",
            build: (depth: number): string => `a = ${"{y = ".repeat(depth)}1${"}".repeat(depth)}`,
            overOffset: 4 + 5 * limit,
        },
        {
            name: "modifier calls",
            build: (depth: number): string => `a = ${"f(".repeat(depth)}1${")".repeat(depth)}`,
            overOffset: 4 + 2 * limit,
        },
        {
            name: "resolvers",
            build: (depth: number): string =>
                `a = ${"(".repeat(depth)}true => 1${")".repeat(depth)}`,
            overOffset: 4 + limit,
        },
        {
            name: "values embedded in strings",
            build: (depth: number): string => `a = ${'"${'.repeat(depth)}1${'}"'.repeat(depth)}`,
            overOffset: 4 + 3 * limit,
        },
    ];

    test.each(kinds)("parses $name at the limit", ({ build }) => {
        expect(() => parse(build(limit), { maxDepth: limit })).not.toThrow();
        expect(parseRecovering(build(limit), { maxDepth: limit }).diagnostics).toStrictEqual([]);
    });

    test.each(kinds)("rejects $name one level past the limit", ({ build, overOffset }) => {
        const error = getThrown(() => parse(build(limit + 1), { maxDepth: limit }));

        expect(error.code).toBe("syntax.too-deep");
        expect(error.params).toStrictEqual({ limit });
        expect(error.loc?.offset).toBe(overOffset);
    });

    test.each(kinds)("recovers from $name past the limit", ({ build, overOffset }) => {
        const source = `${build(limit + 1)}\nb = 1`;
        const { document, diagnostics } = parseRecovering(source, { maxDepth: limit });
        const next = source.indexOf("b = 1");

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.code).toBe("syntax.too-deep");
        expect(diagnostics[0]?.params).toStrictEqual({ limit });
        expect(diagnostics[0]?.loc?.offset).toBe(overOffset);
        expect(document.body).toHaveLength(2);
        expect(document.body[1]).toStrictEqual(
            keyValue(keyPath([identifier("b", next)], next), "=", int(1, next + 4), next),
        );
    });

    test("counts key path segments toward the limit", () => {
        expect(() => parse(`a${".b".repeat(limit - 1)} = 1`, { maxDepth: limit })).not.toThrow();

        const error = getThrown(() => parse(`a${".b".repeat(limit)} = 1`, { maxDepth: limit }));

        expect(error.code).toBe("syntax.too-deep");
        expect(error.params).toStrictEqual({ limit });
        expect(error.loc?.offset).toBe(1 + 2 * (limit - 1));
    });

    test("recovers from a key path past the limit", () => {
        const source = `a${".b".repeat(limit)} = 1\nc = 2`;
        const { document, diagnostics } = parseRecovering(source, { maxDepth: limit });

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.code).toBe("syntax.too-deep");
        expect(document.body).toHaveLength(2);
        expect(document.body[1]?.type).toBe("keyValue");
    });

    test("counts directives together with the containers around them", () => {
        const error = getThrown(() => parse(`x = ${"[@a @a ".repeat(limit)}`, { maxDepth: limit }));

        expect(error.code).toBe("syntax.too-deep");
    });

    test("limits directive arguments that are directives", () => {
        expect(() => parse(`@a${" @a".repeat(limit)}`, { maxDepth: limit })).not.toThrow();

        const error = getThrown(() => parse(`@a${" @a".repeat(limit + 1)}`, { maxDepth: limit }));

        expect(error.code).toBe("syntax.too-deep");
        expect(error.params).toStrictEqual({ limit });
        expect(error.loc?.offset).toBe(3 * (limit + 1));
    });

    test("recovers from a long directive chain", () => {
        const source = `@a${" @a".repeat(limit + 1)}\nc = 2`;
        const { document, diagnostics } = parseRecovering(source, { maxDepth: limit });

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.code).toBe("syntax.too-deep");
        expect(document.body).toHaveLength(2);
    });

    test("handles 100,000 nested brackets in both modes", () => {
        const deep = `a = ${"[".repeat(100_000)}${"]".repeat(100_000)}`;

        const error = getThrown(() => parse(deep, { maxDepth: limit }));
        expect(error.code).toBe("syntax.too-deep");

        const { document, diagnostics } = parseRecovering(`${deep}\nb = 1`, { maxDepth: limit });
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.code).toBe("syntax.too-deep");
        expect(document.body).toHaveLength(2);
        expect(document.body[1]?.type).toBe("keyValue");
    });

    test("handles 100,000 chained directives without overflowing the stack", () => {
        const source = `@a${" @a".repeat(100_000)}\nc = 2`;
        const { diagnostics } = parseRecovering(source, { maxDepth: limit });

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.code).toBe("syntax.too-deep");
    });
});

describe("Parser diagnostics", () => {
    test("does not throw on bad source", () => {
        expect(() => parseRecovering("= 1")).not.toThrow();
        expect(() => parseRecovering("value = ")).not.toThrow();
        expect(() => parseRecovering('value = "a\x01b"')).not.toThrow();
        expect(parseRecovering("= 1").document.type).toBe("doc");
    });

    test("terminates when a bad statement starts at the same token", () => {
        const source = "// comment\n}";

        assertRecoveringDocument(
            source,
            withLeading(createBadStatement(11), comment("// comment", 0)),
        );
    });

    test("returns illegal character diagnostics instead of throwing", () => {
        const commentResult = parseRecovering("// first\x7Fsecond\nkey = 1\n");
        const stringResult = parseRecovering('value = "a\x01b"');

        expect(commentResult.diagnostics[0]?.code).toBe("syntax.unexpected-character");
        expect(stringResult.diagnostics[0]?.code).toBe("syntax.unexpected-character");
        expect(stringResult.document.type).toBe("doc");
    });

    test("throws a BconfError with structured location and found token", () => {
        const error = getThrown(() => parse("value = "));
        expect(error).toBeDefined();
        const failure = error as BconfError<"syntax.expected-value">;
        expect(failure).toBeInstanceOf(BconfError);
        expect(failure.code).toBe("syntax.expected-value");
        expect(failure.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
        expect(failure.params.found).toBe("end of input");
        expect(failure.filename).toBe(undefined);
    });

    test("attaches an explicit filename", () => {
        const error = getThrown(() => parse("value = ", { filename: "main.bconf" }));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.filename).toBe("main.bconf");
        expect(error.message).toMatch(/at main\.bconf:1:9$/);
    });

    test("remembers a filename given as a URL", () => {
        const url = new URL("file:///tmp/main.bconf");
        const document = new Parser("a = 1", { filename: url }).parse().document;

        expect(document.filename).toBe(url.href);
        expect(new Parser("a = 1").parse().document.filename).toBe(undefined);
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
        const error = getThrown(() => parse('@allow"x"'));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("syntax.missing-whitespace");
        expect(error.params).toStrictEqual({});
    });

    test("reports an unclosed embedded value", () => {
        const error = getThrown(() => parse('value = "a${1'));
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

type EndPositionNode = { type: string; start: number; end?: number };

function parseWithEnds(source: string): DocumentNode {
    return new Parser(source, { recover: true, endPositions: true, comments: true }).parse()
        .document;
}

function nodeAt(root: unknown, path: (string | number)[]): EndPositionNode {
    let current: unknown = root;
    for (const step of path) {
        current = (current as Record<string, unknown>)[String(step)];
    }
    return current as EndPositionNode;
}

function rangeEnd(node: EndPositionNode): number {
    if (typeof node.end !== "number") {
        throw new Error("Expected the node to have an end offset");
    }
    return node.end;
}

function endPositionSlice(source: string, node: EndPositionNode): string {
    return source.slice(node.start, rangeEnd(node));
}

function isEndPositionNode(value: unknown): value is EndPositionNode {
    if (value === null || typeof value !== "object") {
        return false;
    }

    const candidate = value as { type?: unknown; start?: unknown };
    return typeof candidate.type === "string" && typeof candidate.start === "number";
}

function structuralChildren(node: Record<string, unknown>): EndPositionNode[] {
    const children: EndPositionNode[] = [];
    for (const [key, value] of Object.entries(node)) {
        if (key === "start" || key === "end" || endPositionCommentKeys.has(key)) {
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
            const end = rangeEnd(value);
            expect(value.start).toBeLessThanOrEqual(end);
            expect(end).toBeLessThanOrEqual(source.length);

            const children = structuralChildren(value);
            for (const child of children) {
                expect(child.start).toBeGreaterThanOrEqual(value.start);
                expect(rangeEnd(child)).toBeLessThanOrEqual(end);
            }

            for (let position = 1; position < children.length; position++) {
                const previous = children[position - 1];
                const current = children[position];
                if (previous === undefined || current === undefined) {
                    throw new Error("Expected two sibling nodes");
                }

                const previousEnd = rangeEnd(previous);
                const currentEnd = rangeEnd(current);
                const ordered =
                    previousEnd <= current.start ||
                    (previous.start === current.start && previousEnd === currentEnd);
                expect(ordered).toBe(true);
            }
        }

        for (const [key, child] of Object.entries(value)) {
            if (key !== "start" && key !== "end") {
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
        { name: "standalone key", source: "a", path: ["body", 0], expected: "a" },
        { name: "standalone dotted key", source: "a.b", path: ["body", 0], expected: "a.b" },
        { name: "standalone variable key", source: "$a", path: ["body", 0], expected: "$a" },
        { name: "standalone quoted key", source: '"a"', path: ["body", 0], expected: '"a"' },
        { name: "explicit boolean", source: "a = true", path: ["body", 0], expected: "a = true" },
        { name: "block shorthand", source: "c { }", path: ["body", 0], expected: "c { }" },
        { name: "explicit block", source: "c = { }", path: ["body", 0], expected: "c = { }" },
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
        expect(endPositionSlice(testCase.source, nodeAt(document, testCase.path))).toBe(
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
            "a = [1, 2",
            "a = [1, 2\nb = 3\nc = 4",
            "a = [1,\nb = 2",
            "a = [1 2, 3]",
            "a = f(1, 2\nb = 3",
            "a = (true => 1 | $x\nb = 3",
            "a = f([1, 2)\nb = 3",
            "s {\n a = [1, 2\n}\nb = 3",
            's {\n host = "x"\n port = 1',
            "a = [{ b = 1 ]\nc = 2",
            "foo[0 = 1\nb = 2",
            "@use [1, 2\nb = 3",
            'a = "${f(1}"',
            "a = [1, // one\n// two\n2",
            "a = [1, 2 = // note\nb = 3",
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
