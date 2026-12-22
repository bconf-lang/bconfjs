import { describe, expect, test } from "vitest";
import { Lexer } from "../lexer/lexer.js";
import { Parser, parseTokens } from "../tooling.js";
import { getThrown, parse, parseRecovering } from "../../test/helpers.ts";
import {
    array,
    block,
    bool,
    branch,
    directive,
    documentNode,
    embedded,
    escape,
    float,
    identifier,
    index,
    int,
    keyPath,
    keyValue,
    modifier,
    nullLiteral,
    resolver,
    spread,
    string,
    text,
    varKey,
    variable,
    word,
} from "../../test/nodes.ts";
import type { Statement } from "./ast.d.ts";

function assertDocument(source: string, ...body: Statement[]): void {
    expect(parse(source)).toStrictEqual(documentNode(body, source, 0));
}

function assertRecoveringDocument(source: string, ...body: Statement[]): void {
    expect(parseRecovering(source).document).toStrictEqual(documentNode(body, source, 0));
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

    test("parses semicolon-separated statements on one line", () => {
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

describe("Parser API", () => {
    test.each([
        ["y = [1e999 ~]", "syntax.number-out-of-range"],
        ["''\u0001", "syntax.empty-key"],
    ])("reports the first of two errors in %j", (source, code) => {
        expect(getThrown(() => new Parser(source).parse()).code).toBe(code);
    });

    test("throws by default and collects diagnostics with recover", () => {
        expect(() => new Parser("value = ").parse()).toThrow(/Expected a value/);

        const parser = new Parser("value = ", { recover: true, filename: "main.bconf" });

        const result = parser.parse();
        expect(result.document.type).toBe("doc");
        expect(result.diagnostics).toHaveLength(1);
        expect(result.diagnostics[0]?.code).toBe("syntax.unexpected");
        expect(result.diagnostics[0]?.reason).toBe("Expected a value but found end of input");
        expect(result.diagnostics[0]?.filename).toBe("main.bconf");
    });

    test("throws the first error in the source, whether the lexer or the parser finds it", () => {
        expect(() => new Parser("a = ]\nb = ?").parse()).toThrow(/found `]` at 1:5/);
        expect(() => new Parser("a = ?\nb = ]").parse()).toThrow(/character `\?` at 1:5/);
    });

    test("leaves comments out of the document", () => {
        const source = "// one\na = [1, // two\n2] // three";
        const { document } = new Parser(source).parse();

        expect(document).toStrictEqual(
            documentNode(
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
    });

    describe("parseTokens", () => {
        // Long enough for the parser to free tokens while it reads them.
        const long = Array.from({ length: 500 }, (_, i) => `k${i}.a = [1, "${i}"] // c`).join("\n");

        test.each([
            { name: "a valid document", source: long },
            { name: "an empty document", source: "" },
            { name: "syntax errors", source: `${long}\na = [1, // one\nb = ?\nc = {\n${long}` },
        ])("parses $name like the parser does", ({ source }) => {
            const opts = { recover: true, endPositions: true, filename: "main.bconf" };
            const { tokens, diagnostics: lexed } = new Lexer(source, opts).tokenize();
            const before = structuredClone(tokens);
            const { document, diagnostics } = parseTokens(tokens, source, opts);

            expect({ document, diagnostics: [...lexed, ...diagnostics] }).toStrictEqual(
                new Parser(source, opts).parse(),
            );
            expect(tokens).toStrictEqual(before);
        });

        test.each([
            "@type int : { min = 1 }",
            "@fetch https://example.com/a?b=1#top { a = 1 }",
            "@run git tag 1.10",
            "@a @b x y",
            "@directive 123 (@exec) pwd",
            "x = [@d 1.5, 2]",
            'x = f(@d x, "y")',
            "x = (@d 1.5 | 2)",
            's = "a ${@d x} b"',
            "@d { a = 1 } more",
            "@d {\n a = 1\n} more",
            "@d $a .b",
            "@d $a.b",
            "@d $a [0]",
            "@d $a[0]",
            "@d\tx\r\ny = 1",
            "@d x // comment\ny = 1",
            "@d x; y = 1",
            "@d http://x.com/a//b",
        ])("parses %j like Parser", (source) => {
            const { tokens } = new Lexer(source).tokenize();

            expect(parseTokens(tokens, source)).toStrictEqual(new Parser(source).parse());
        });

        test.each([
            "@f foo$bar",
            "@d:x",
            "@d x ]",
            '@f foo"bar"',
            "x = f(@d x, y)",
            "@type int : { min = 1 }",
            "@fetch https://example.com/a { a = 1 }",
        ])("parses %j like Parser with recover", (source) => {
            const opts = { recover: true };
            const { tokens, diagnostics } = new Lexer(source, opts).tokenize();
            const parsed = parseTokens(tokens, source, opts);

            expect({
                document: parsed.document,
                diagnostics: [...diagnostics, ...parsed.diagnostics],
            }).toStrictEqual(new Parser(source, opts).parse());
        });

        test("throws on an illegal token unless it recovers", () => {
            const source = "a = ?";
            const { tokens } = new Lexer(source, { recover: true }).tokenize();

            expect(() => parseTokens(tokens, source)).toThrow(
                "Expected a value but found illegal character `?` at 1:5",
            );
            expect(parseTokens(tokens, source, { recover: true }).diagnostics).toStrictEqual([]);
        });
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
        expect(result.diagnostics.map((diagnostic) => diagnostic.reason)).toStrictEqual([
            "Expected a name after `$`",
            "Expected a value but found end of input",
        ]);
    });

    test("attaches an explicit filename", () => {
        const error = getThrown(() => parse("value = ", { filename: "main.bconf" }));
        expect(error.filename).toBe("main.bconf");
        expect(error.message).toMatch(/at main\.bconf:1:9$/);
    });

    test("remembers a filename given as a URL", () => {
        const url = new URL("file:///tmp/main.bconf");
        const document = new Parser("a = 1", { filename: url }).parse().document;

        expect(document.filename).toBe(url.href);
        expect(new Parser("a = 1").parse().document.filename).toBe(undefined);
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

    test("rejects two less-than signs", () => {
        const error = getThrown(() => parse('key << "value"'));
        expect(error.code).toBe("syntax.unexpected");
        expect(error.reason).toBe("Unexpected character `<`");
        expect(error.loc).toStrictEqual({ offset: 4, row: 1, col: 5 });
    });

    test("rejects a key followed by a block", () => {
        const error = getThrown(() => parse("config { port = 8080 }"));
        expect(error.code).toBe("syntax.unexpected");
        expect(error.reason).toBe(
            "Expected a newline or semicolon after the statement but found `{`",
        );
        expect(error.loc?.offset).toBe(7);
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
        assertDocument("$a", keyValue(keyPath([varKey("$a", 0)], 0), null, null, 0));
        assertDocument(
            '"a"',
            keyValue(keyPath([string([text("a", 1)], false, 0)], 0), null, null, 0),
        );
        assertDocument(
            "a.b",
            keyValue(keyPath([identifier("a", 0), identifier("b", 2)], 0), null, null, 0),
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

    test("throws when a bare identifier is used as a value", () => {
        expect(() => parse("a = identifier")).toThrow(
            "Expected a value but found identifier `identifier` at 1:5",
        );
    });

    test("reports a reserved character in unquoted text at that character", () => {
        expect(() => parse("a = http://example.com")).toThrow("Unexpected character `:` at 1:9");
        expect(() => parse("#port = 8080")).toThrow("Unexpected character `#` at 1:1");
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
                keyPath([string([embedded(variable([varKey("$key", 3)], 3), 1)], false, 0)], 0),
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
                            [embedded(variable([varKey("$prefix", 3)], 3), 1), text("_name", 11)],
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
                keyPath([identifier("foo", 0), index(1000, 3), index(0, 11)], 0),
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
            keyValue(keyPath([identifier("value", 0), index(0, 5)], 0), "=", int(1, 23), 0),
        );
    });

    test("parses a comment before an index integer", () => {
        const source = "value[// index\n 0] = 1";

        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0), index(0, 5)], 0), "=", int(1, 21), 0),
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
        expect(() => parse("'''key''' = 1")).toThrow(/Expected a statement/);
    });

    test("parses a single-line raw string as a key", () => {
        const source = "'example.com' = 1";
        assertDocument(
            source,
            keyValue(
                keyPath([string([text("example.com", 1)], false, 0, true)], 0),
                "=",
                int(1, 16),
                0,
            ),
        );
    });

    test("rejects a missing index integer at the end of the source", () => {
        expect(() => new Parser("foo[").parse()).toThrow(/Expected an integer array index/);
    });

    test("rejects a missing index closing bracket at the end of the source", () => {
        expect(() => new Parser("foo[1").parse()).toThrow(/Unclosed array index: expected `]`/);
    });
});

describe("Variables", () => {
    test("parses mutable variable keys", () => {
        assertDocument(
            "$foo = true",
            keyValue(keyPath([varKey("$foo", 0)], 0), "=", bool(true, 7), 0),
        );
    });

    test("rejects a doubled `$` before a name", () => {
        const error = getThrown(() => parse("$$CONFIG = true"));
        expect(error.code).toBe("syntax.unexpected");
        expect(error.reason).toBe("Expected a name after `$`");
        expect(error.loc?.offset).toBe(0);
    });

    test("parses dotted variable keys", () => {
        assertDocument(
            "$config.port = 8080",
            keyValue(
                keyPath([varKey("$config", 0), identifier("port", 8)], 0),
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
                variable([varKey("$foo", 8)], 8),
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
                        varKey("$config", 8),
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
                variable([varKey("$config", 8), string([text("a key", 17)], false, 16)], 8),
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
            "Expected a value but found identifier `07` at 1:9",
        );
    });

    test("rejects consecutive number underscores", () => {
        expect(() => parse("value = 1__000")).toThrow(
            "Expected a value but found identifier `1__000` at 1:9",
        );
    });

    test.each([
        ["9007199254740991", Number.MAX_SAFE_INTEGER],
        ["-9007199254740991", Number.MIN_SAFE_INTEGER],
        ["9007199254740992", 9007199254740992n],
        ["+9_007_199_254_740_993", 9007199254740993n],
        ["9223372036854775807", 9223372036854775807n],
        ["-9223372036854775808", -9223372036854775808n],
    ])("keeps %s exact", (literal, expected) => {
        assertDocument(
            `value = ${literal}`,
            keyValue(keyPath([identifier("value", 0)], 0), "=", int(expected, 8), 0),
        );
    });

    test.each(["9223372036854775808", "-9223372036854775809", `1${"0".repeat(400)}`])(
        "rejects %s",
        (literal) => {
            const error = getThrown(() => parse(`value = ${literal}`));

            expect(error.code).toBe("syntax.number-out-of-range");
            expect(error.reason).toBe(`Numeric literal \`${literal}\` is out of range`);
            expect(error.loc?.offset).toBe(8);
        },
    );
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

    test.each([
        { source: "value = 0.05", expected: 0.05 },
        { source: "value = 1.05", expected: 1.05 },
        { source: "value = 1.005e2", expected: 100.5 },
        { source: "value = 1.0_5", expected: 1.05 },
    ])("parses $source with leading zeros in the fractional part", ({ source, expected }) => {
        assertDocument(
            source,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(expected, 8), 0),
        );
    });

    test.each([
        ["1e-07", 1e-7],
        ["1.05e+007", 1.05e7],
        ["-0.0", 0],
        ["-1e-400", 0],
        ["8e3", 8000],
    ])("parses %s as the float %d", (literal, expected) => {
        assertDocument(
            `value = ${literal}`,
            keyValue(keyPath([identifier("value", 0)], 0), "=", float(expected, 8), 0),
        );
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
            "Expected a value but found identifier `4e` at 1:9",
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

    test("parses single-line raw strings without escapes or embedded values", () => {
        const source = String.raw`value = 'C:\Users\me'`;
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text(String.raw`C:\Users\me`, 9)], false, 8, true),
                0,
            ),
        );

        const embeddedLike = "value = 'Hello, ${name}!'";
        assertDocument(
            embeddedLike,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("Hello, ${name}!", 9)], false, 8, true),
                0,
            ),
        );
    });

    test("parses multi-line raw strings", () => {
        const source = "value = '''line one\nline two'''";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                string([text("line one\nline two", 11)], true, 8, true),
                0,
            ),
        );
    });

    test("trims whitespace at both ends of multi-line strings", () => {
        const source = 'message = """\n    Hello\n      world\n    """';
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("message", 0)], 0),
                "=",
                string([text("Hello\n      world", 18)], true, 10),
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

    test("rejects an unterminated string at the end of the source", () => {
        expect(() => new Parser('key = "').parse()).toThrow(/Unclosed string/);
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
                            embedded(variable([varKey("$name", 18)], 18), 16),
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
                    string([embedded(directive("@exec", [word("pwd", 17)], 11), 9)], false, 8),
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
                            embedded(variable([varKey("$a", 11)], 11), 9),
                            text("-", 14),
                            embedded(variable([varKey("$b", 17)], 17), 15),
                            text("-", 20),
                            embedded(variable([varKey("$c", 23)], 23), 21),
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
                    string([embedded(variable([varKey("$name", 13)], 13), 9)], false, 8),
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
                    string([embedded(variable([varKey("$name", 13)], 13), 9)], false, 8),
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
                    string([embedded(variable([varKey("$name", 18)], 18), 9)], false, 8),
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

    test("parses newline-separated statements", () => {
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

    test("parses semicolon-separated statements", () => {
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
        const source = "value = {\n outer = {\n  inner = true\n }\n}";
        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("outer", 11)], 11),
                            "=",
                            block(
                                [
                                    keyValue(
                                        keyPath([identifier("inner", 23)], 23),
                                        "=",
                                        bool(true, 31),
                                        23,
                                    ),
                                ],
                                19,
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
                        keyValue(keyPath([identifier("a", 25)], 25), "=", int(1, 29), 25),
                        keyValue(keyPath([identifier("b", 32)], 32), "=", int(2, 36), 32),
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

    test("rejects an unterminated block at the end of the source", () => {
        expect(() => new Parser("key = {").parse()).toThrow(/Unclosed block/);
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

    test("parses a trailing comma", () => {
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
                array([int(1, 11), int(2, 22)], 8),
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
                array([int(1, 11), int(2, 22)], 8),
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

    test("rejects an unterminated array at the end of the source", () => {
        expect(() => new Parser("key = [").parse()).toThrow(/Unclosed array/);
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

    test("parses a trailing comma", () => {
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
                        spread(variable([varKey("$hosts", 19)], 19), 16),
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
                modifier("string", [directive("@exec", [word("pwd", 21)], 15)], 8),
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
                modifier("string", [variable([varKey("$value", 15)], 15)], 8),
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
                modifier("trim", [int(1, 15), int(2, 26)], 8),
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
                modifier("trim", [int(1, 15)], 8),
                0,
            ),
        );
    });

    test("rejects an identifier as a modifier argument", () => {
        expect(() => parse("value = trim(identifier)")).toThrow(
            "Expected a value but found identifier `identifier` at 1:14",
        );
    });

    test("rejects whitespace between a modifier name and its arguments", () => {
        expect(() => parse("value = trim (1)")).toThrow("Unexpected whitespace before `(` at 1:14");
    });

    test("rejects a missing modifier call after an identifier", () => {
        expect(() => parse("value = trim 1")).toThrow(
            "Expected a value but found identifier `trim` at 1:9",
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
                                    variable([varKey("$env", 12)], 12),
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
                        branch(int(443, 21), variable([varKey("$is_prod", 9)], 9), 9),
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
                                    variable([varKey("$env", 16)], 16),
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
                    [branch(int(1, 30), bool(true, 22), 22), branch(int(2, 35), undefined, 35)],
                    8,
                ),
                0,
            ),
        );
    });

    test("skips comments around a resolver branch", () => {
        const source = "value = (\n | // branch\n true => 1 // value\n)";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver([branch(int(1, 32), bool(true, 24), 24)], 8),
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

    test.each([
        'value = (1 => "a" | "b")',
        'value = ("x" => "a" | "b")',
        'value = (null => "a" | "b")',
    ])("rejects the primitive resolver condition in %s", (source) => {
        expect(() => parse(source)).toThrow(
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
                directive("@emit", [word("ok", 15)], 9),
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
                        directive("@allow", [word("localhost", 18)], 11),
                        keyValue(keyPath([identifier("port", 29)], 29), "=", int(8080, 36), 29),
                    ],
                    8,
                ),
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
        test("parses array and block arguments", () => {
            assertDocument(
                "@import [1, 2] { $host }\n",
                directive(
                    "@import",
                    [
                        array([int(1, 9), int(2, 12)], 8),
                        block([keyValue(keyPath([varKey("$host", 17)], 17), null, null, 17)], 15),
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
                        variable([varKey("$ports", 7)], 7),
                        modifier("trim", [variable([varKey("$name", 19)], 19)], 14),
                    ],
                    0,
                ),
            );
        });
        test("parses a variable path argument before a separated array argument", () => {
            assertDocument(
                "@d $a.b [0]",
                directive(
                    "@d",
                    [variable([varKey("$a", 3), identifier("b", 6)], 3), array([int(0, 9)], 8)],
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
                directive("@wrapper", [directive("@inner", [word("arg", 16)], 9)], 0),
            );
        });
        test("parses nested directives left to right", () => {
            assertDocument(
                "@directive arg1 @nested arg2 arg3\n",
                directive(
                    "@directive",
                    [
                        word("arg1", 11),
                        directive("@nested", [word("arg2", 24), word("arg3", 29)], 16),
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
                        word("1", 3),
                        directive(
                            "@b",
                            [word("2", 8), directive("@c", [word("3", 13), word("4", 15)], 10)],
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
                        word("a", 6),
                        directive("@child", [word("b", 15), word("c", 17), word("d", 19)], 8),
                    ],
                    0,
                ),
            );
        });
        test("stops directive arguments at a newline", () => {
            const source = "@first one\ntwo = 2\n";

            assertDocument(
                source,
                directive("@first", [word("one", 7)], 0),
                keyValue(keyPath([identifier("two", 11)], 11), "=", int(2, 17), 11),
            );
        });
        test("stops directive arguments at a semicolon", () => {
            assertDocument(
                "@first one; two = 2",
                directive("@first", [word("one", 7)], 0),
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
                    block([directive("@allow", [word("one", 18)], 11)], 8),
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
                        word("task", 5),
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
                        word("task", 5),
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
                    [block([keyValue(keyPath([varKey("$host", 10)], 10), null, null, 10)], 8)],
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
                    [block([keyValue(keyPath([varKey("$host", 10)], 10), null, null, 10)], 8)],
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
                                    directive("@inner", [word("a", 16), word("b", 18)], 9),
                                    undefined,
                                    9,
                                ),
                            ],
                            8,
                        ),
                        word("c", 21),
                        word("d", 23),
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
                        word("extra", 19),
                    ],
                    0,
                ),
            );
        });
        test("keeps an argument after a multi-line array", () => {
            const source = "@allow [\n 1,\n 2,\n] tail\n";

            assertDocument(
                source,
                directive("@allow", [array([int(1, 10), int(2, 14)], 7), word("tail", 19)], 0),
            );
        });
        test("keeps an argument after a multi-line modifier", () => {
            const source = '@allow trim(\n " x "\n) tail\n';

            assertDocument(
                source,
                directive(
                    "@allow",
                    [modifier("trim", [string([text(" x ", 15)], false, 14)], 7), word("tail", 22)],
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
                    [string([text("hi\nthere", 10)], true, 7), word("tail", 22)],
                    0,
                ),
            );
        });
        test("rejects missing whitespace before a directive argument", () => {
            const error = getThrown(() => parse('@allow"x"'));
            expect(error.code).toBe("syntax.unexpected");
            expect(error.reason).toBe("Expected whitespace before the directive argument");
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
        test("rejects a comma-separated directive argument list", () => {
            expect(() => parse("@allow one, two")).toThrow(/Expected a newline or semicolon/);
        });
        test("rejects an unclosed resolver used as a directive argument", () => {
            expect(() => parse("@allow (true => 1")).toThrow(/Unclosed resolver/);
        });
    });

    describe("Words", () => {
        test("parses the command example as words", () => {
            assertDocument(
                "@run docker run -p 8080:80 nginx:latest",
                directive(
                    "@run",
                    [
                        word("docker", 5),
                        word("run", 12),
                        word("-p", 16),
                        word("8080:80", 19),
                        word("nginx:latest", 27),
                    ],
                    0,
                ),
            );
        });

        test("parses numbers, booleans, null, and other text as words", () => {
            const source =
                "@f 8080 true false null 1.10 007 https://x.com/a?b=1#top docker:latest foo=bar";

            assertDocument(
                source,
                directive(
                    "@f",
                    [
                        word("8080", 3),
                        word("true", 8),
                        word("false", 13),
                        word("null", 19),
                        word("1.10", 24),
                        word("007", 29),
                        word("https://x.com/a?b=1#top", 33),
                        word("docker:latest", 57),
                        word("foo=bar", 71),
                    ],
                    0,
                ),
            );
        });

        test("gives words the value of their text when it is a literal", () => {
            assertDocument(
                "@f 1.10 true null -5 007 abc 1e400",
                directive(
                    "@f",
                    [
                        { type: "word", text: "1.10", value: float(1.1, 3), start: 3 },
                        { type: "word", text: "true", value: bool(true, 8), start: 8 },
                        { type: "word", text: "null", value: nullLiteral(13), start: 13 },
                        { type: "word", text: "-5", value: int(-5, 18), start: 18 },
                        { type: "word", text: "007", value: null, start: 21 },
                        { type: "word", text: "abc", value: null, start: 25 },
                        { type: "word", text: "1e400", value: null, start: 29 },
                    ],
                    0,
                ),
            );
        });

        test("gives a word's value the same range with endPositions", () => {
            const source = "@f 1.10 true";
            const statement = parse(source, { endPositions: true }).body[0];

            expect(statement).toStrictEqual({
                type: "directive",
                name: "@f",
                args: [
                    {
                        type: "word",
                        text: "1.10",
                        value: { type: "float", value: 1.1, start: 3, end: 7 },
                        start: 3,
                        end: 7,
                    },
                    {
                        type: "word",
                        text: "true",
                        value: { type: "boolean", value: true, start: 8, end: 12 },
                        start: 8,
                        end: 12,
                    },
                ],
                start: 0,
                end: 12,
            });
        });

        test("keeps // inside a word and starts a comment at the start of an argument", () => {
            const source = "@fetch https://example.com/a?b=1#top  // comment\nnext = 1";

            assertDocument(
                source,
                directive("@fetch", [word("https://example.com/a?b=1#top", 7)], 0),
                keyValue(keyPath([identifier("next", 49)], 49), "=", int(1, 56), 49),
            );

            assertDocument(
                "@f foo//bar http://x/a//b",
                directive("@f", [word("foo//bar", 3), word("http://x/a//b", 12)], 0),
            );
            assertDocument("@f // comment", directive("@f", [], 0));
        });

        test("parses words and strings in the same argument list", () => {
            const source = '@run npm install "@types/node" "--prefix=${$dir}"';

            assertDocument(
                source,
                directive(
                    "@run",
                    [
                        word("npm", 5),
                        word("install", 9),
                        string([text("@types/node", 18)], false, 17),
                        string(
                            [
                                text("--prefix=", 32),
                                embedded(variable([varKey("$dir", 43)], 43), 41),
                            ],
                            false,
                            31,
                        ),
                    ],
                    0,
                ),
            );
        });

        test("ends arguments at delimiters that belong to the enclosing value", () => {
            assertDocument(
                "value = [@f foo, 1]",
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    array([directive("@f", [word("foo", 12)], 9), int(1, 17)], 8),
                    0,
                ),
            );
            assertDocument(
                "value = trim(@f foo)",
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    modifier("trim", [directive("@f", [word("foo", 16)], 13)], 8),
                    0,
                ),
            );
            assertDocument(
                "value = [@f foo]",
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    array([directive("@f", [word("foo", 12)], 9)], 8),
                    0,
                ),
            );
            assertDocument(
                "value = { @f foo }",
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    block([directive("@f", [word("foo", 13)], 10)], 8),
                    0,
                ),
            );
            assertDocument(
                'value = (@f foo | "b")',
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    resolver(
                        [
                            branch(directive("@f", [word("foo", 12)], 9), undefined, 9),
                            branch(string([text("b", 19)], false, 18), undefined, 18),
                        ],
                        8,
                    ),
                    0,
                ),
            );
            assertDocument(
                'value = (@f foo => "yes" | "no")',
                keyValue(
                    keyPath([identifier("value", 0)], 0),
                    "=",
                    resolver(
                        [
                            branch(
                                string([text("yes", 20)], false, 19),
                                directive("@f", [word("foo", 12)], 9),
                                9,
                            ),
                            branch(string([text("no", 28)], false, 27), undefined, 27),
                        ],
                        8,
                    ),
                    0,
                ),
            );
        });

        test("treats an identifier followed immediately by ( as a modifier", () => {
            assertDocument(
                "@allow foo(1)",
                directive("@allow", [modifier("foo", [int(1, 11)], 7)], 0),
            );
        });

        test.each([
            ["@run npm install --prefix=$dir", "$", 26],
            ["@f foo.bar(1)", "(", 10],
            ["@f 1(1)", "(", 4],
            ["@f true(1)", "(", 7],
            ['@f foo"bar"', '"', 6],
        ])("rejects %j directly after a word", (source, found, offset) => {
            const error = getThrown(() => parse(source));

            expect(error.code).toBe("syntax.unexpected");
            expect(error.reason).toBe(
                `Expected whitespace or a delimiter after the word but found \`${found}\``,
            );
            expect(error.loc?.offset).toBe(offset);
        });

        test.each([
            ["@f = 1", "="],
            ["@f ?= 1", "?="],
            ["@f ...x", "..."],
        ])("rejects %j starting a directive argument", (source, found) => {
            const error = getThrown(() => parse(source));

            expect(error.code).toBe("syntax.unexpected");
            expect(error.reason).toBe(
                `Expected a newline or semicolon after the statement but found \`${found}\``,
            );
        });

        test("allows = and ? inside a word when they are not at its start", () => {
            assertDocument(
                "@f a=b foo?=bar ?query",
                directive("@f", [word("a=b", 3), word("foo?=bar", 7), word("?query", 16)], 0),
            );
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
                array([int(1, 9), spread(variable([varKey("$rest", 15)], 15), 12), int(2, 22)], 8),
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

    test("parses a block spread statement", () => {
        const source = "value = {\n ...$base\n port = 8080\n}";

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        spread(variable([varKey("$base", 14)], 14), 11),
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
                        spread(variable([varKey("$a", 14)], 14), 11),
                        spread(variable([varKey("$b", 21)], 21), 18),
                        spread(variable([varKey("$c", 28)], 28), 25),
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
                block([spread(variable([varKey("$items", 13)], 13), 10)], 8),
                0,
            ),
        );
    });

    test("rejects a missing spread source at the end of the source", () => {
        expect(() => new Parser("...").parse()).toThrow(/Expected a value/);
    });

    test("rejects a missing array spread source", () => {
        expect(() => new Parser("key = [...]").parse()).toThrow(/Expected a value/);
    });

    test.each(['value = [..."abc"]', "value = [...1]", "value = [...true]", "value = [...null]"])(
        "rejects the primitive spread source in %s",
        (source) => {
            expect(() => parse(source)).toThrow(/Expected a value/);
        },
    );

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

        expect(parse(source)).toStrictEqual(documentNode([], source, 0));
    });

    test("skips inline comments", () => {
        const source = 'key = "value" // comment\nnext = 1\n';

        assertDocument(
            source,
            keyValue(
                keyPath([identifier("key", 0)], 0),
                "=",
                string([text("value", 7)], false, 6),
                0,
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

        assertDocument(source, keyValue(keyPath([identifier("key", 23)], 23), "=", int(1, 29), 23));
    });

    test("recovers past an illegal character in a comment", () => {
        const source = "// first\x7Fsecond\nkey = 1\n";

        assertRecoveringDocument(
            source,
            keyValue(keyPath([identifier("key", 16)], 16), "=", int(1, 22), 16),
        );
    });

    test.each([
        "key = 1 // note",
        "key = 1; // note\n",
        "@noop // note\n",
        "value = {\n // only\n}",
        "value = {\n a = 1 // note\n // footer\n}",
        "value = [\n // only\n]",
        "value = [ // one\n 1 // two\n // three\n , // four\n\n 2, // five\n]",
        "value = trim(\n // only\n)",
        "value = trim( // one\n 1 // two\n // three\n , // four\n\n 2, // five\n)",
        "value = ( // one\n | // two\n true // three\n => // four\n 1 // five\n | // six\n 2 // seven\n)",
        "value[ // one\n 0 // two\n // three\n] = 1",
        'value = "${ // one\n $name // two\n // three\n}"',
    ])("reads %j as if its comments were spaces", (source) => {
        const opts = { endPositions: true };
        const blanked = source.replaceAll(/\/\/.*/g, (comment) => " ".repeat(comment.length));

        expect(blanked).not.toContain("//");
        expect(parse(source).body).toStrictEqual(parse(blanked).body);
        expect(parseRecovering(source, opts).document.body).toStrictEqual(
            parseRecovering(blanked, opts).document.body,
        );
    });

    test("throws for an illegal character in a comment without recovery", () => {
        expect(() => parse("// first\x7Fsecond\nkey = 1\n")).toThrow(/in a comment/);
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
        expect(error.reason).toBe(`Nesting is deeper than ${limit} levels`);
        expect(error.loc?.offset).toBe(overOffset);
    });

    test.each(kinds)("recovers from $name past the limit", ({ build, overOffset }) => {
        const source = `${build(limit + 1)}\nb = 1`;
        const { document, diagnostics } = parseRecovering(source, { maxDepth: limit });
        const next = source.indexOf("b = 1");

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.code).toBe("syntax.too-deep");
        expect(diagnostics[0]?.reason).toBe(`Nesting is deeper than ${limit} levels`);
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
        expect(error.reason).toBe(`Nesting is deeper than ${limit} levels`);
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
        expect(error.reason).toBe(`Nesting is deeper than ${limit} levels`);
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
