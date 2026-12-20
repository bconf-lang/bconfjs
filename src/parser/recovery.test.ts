import { describe, expect, test } from "vitest";
import { getThrown, parse, parseRecovering } from "../../test/helpers.ts";
import {
    array,
    badExpression,
    badStatement,
    block,
    bool,
    branch,
    directive,
    documentNode,
    embedded,
    identifier,
    int,
    keyPath,
    keyValue,
    modifier,
    resolver,
    spread,
    string,
    text,
    varKey,
    variable,
    word,
} from "../../test/nodes.ts";
import type { Statement } from "./ast.d.ts";

function assertRecoveringDocument(source: string, ...body: Statement[]): void {
    expect(parseRecovering(source).document).toStrictEqual(documentNode(body, source, 0));
}

describe("Error recovery", () => {
    test("produces a bad expression for an invalid value", () => {
        assertRecoveringDocument(
            "value = ",
            keyValue(keyPath([identifier("value", 0)], 0), "=", badExpression(8), 0),
        );
    });

    test("produces a bad statement for an invalid statement start", () => {
        assertRecoveringDocument("= 1", badStatement(0));
    });

    test("recovers an array item at the next comma", () => {
        const source = "value = [1, =, 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([int(1, 9), badExpression(12), int(2, 15)], 8),
                0,
            ),
        );
    });

    test("recovers from an unexpected closing brace at the document root", () => {
        const source = "}\nkey = 1\n";

        assertRecoveringDocument(
            source,
            badStatement(0),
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
                        badStatement(10),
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
                        badStatement(10),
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
                array([int(1, 9), badExpression(12)], 8),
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
                modifier("trim", [int(1, 13), badExpression(16), int(2, 19)], 8),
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
                        branch(badExpression(21), undefined, 21),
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
                    [modifier("trim", [int(1, 14), badExpression(17), int(2, 20)], 9), int(3, 24)],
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
                string([embedded(badExpression(11), 9)], false, 8),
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
                array([spread(badExpression(12), 9)], 8),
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
                        branch(string([text("a", 15)], false, 14), badExpression(9), 9),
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
            keyValue(keyPath([badExpression(0)], 0), "=", int(1, 5), 0),
        );
    });

    test("skips a comment before a bad statement", () => {
        const source = "value = { // c\n = 1\n key = 2\n}";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                block(
                    [
                        badStatement(16),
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
            keyValue(keyPath([identifier("value", 0), badExpression(6)], 0), "=", int(1, 11), 0),
        );
    });

    test("recovers without stopping at delimiters inside nested values", () => {
        const source = "value = [= [1], 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([badExpression(9), int(2, 16)], 8),
                0,
            ),
        );
    });

    test("skips a comment before a bad resolver branch", () => {
        const source = "value = ( // only\n)";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                resolver([branch(badExpression(18), undefined, 18)], 8),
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
                array([int(1, 9), int(2, 12), badExpression(13)], 8),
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
                        badStatement(15),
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
                modifier("trim", [int(1, 13), badExpression(14)], 8),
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
                    [branch(int(1, 9), undefined, 9), branch(badExpression(10), undefined, 10)],
                    8,
                ),
                0,
            ),
        );
    });

    test("skips comments during recovery", () => {
        const source = "value = [= // note\n, 2]";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("value", 0)], 0),
                "=",
                array([badExpression(9), int(2, 21)], 8),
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
                                branch(badExpression(24), undefined, 24),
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

    test("reports wrong indentation in a multi-line string and continues", () => {
        const source = 'a = """\n    Hello\n  world\n    """\nb = 2';
        const { document, diagnostics } = parseRecovering(source);

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]).toMatchObject({
            code: "syntax.unexpected",
            reason: "Expected indentation `    ` at the start of the line but found `  world`",
            loc: { offset: 18, row: 3, col: 1 },
        });
        expect(document.body.map(({ type, start }) => ({ type, start }))).toStrictEqual([
            { type: "keyValue", start: 0 },
            { type: "keyValue", start: 34 },
        ]);
    });

    test("keeps a directive's word arguments before the next statement", () => {
        const source = "@run foo bar\nnext = 1";

        assertRecoveringDocument(
            source,
            directive("@run", [word("foo", 5), word("bar", 9)], 0),
            keyValue(keyPath([identifier("next", 13)], 13), "=", int(1, 20), 13),
        );
    });

    test("recovers after an invalid character following a word", () => {
        const { document, diagnostics } = parseRecovering("@f foo$bar\nnext = 1");

        expect(document.body).toStrictEqual([
            directive("@f", [word("foo", 3)], 0),
            keyValue(keyPath([identifier("next", 11)], 11), "=", int(1, 18), 11),
        ]);
        expect(
            diagnostics.map(({ code, reason, loc }) => [code, reason, loc?.offset]),
        ).toStrictEqual([
            [
                "syntax.unexpected",
                "Expected whitespace or a delimiter after the word but found `$`",
                6,
            ],
        ]);
    });

    test("recovers after a name that is not a value", () => {
        const { document, diagnostics } = parseRecovering(
            "a = yes\nb = [no, 1]\nc = trim (1)\nd = 2",
        );

        expect(diagnostics.map(({ reason }) => reason)).toStrictEqual([
            "Expected a value but found identifier `yes`",
            "Expected a value but found identifier `no`",
            "Unexpected whitespace before `(`",
        ]);
        expect(document.body).toHaveLength(4);
    });
});

describe("Recovering broken containers", () => {
    test("continues with statements after an unclosed array", () => {
        const source = "a = [1, 2\nb = 3\nc = 4";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array([int(1, 5), int(2, 8), badExpression(10)], 4),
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
                array([int(1, 5), badExpression(8)], 4),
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
                array([int(1, 5), badExpression(7), int(3, 10)], 4),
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
                modifier("f", [int(1, 6), int(2, 9), badExpression(11)], 4),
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
                        branch(variable([varKey("$x", 17)], 17), undefined, 17),
                        branch(badExpression(20), undefined, 20),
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
                modifier("f", [array([int(1, 7), int(2, 10), badExpression(11)], 6)], 4),
                0,
            ),
            keyValue(keyPath([identifier("b", 13)], 13), "=", int(3, 17), 13),
        );
    });

    test("keeps a block closed by an enclosing block", () => {
        const source = "s = {\n a = [1, 2\n}\nb = 3";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("s", 0)], 0),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("a", 7)], 7),
                            "=",
                            array([int(1, 12), int(2, 15), badExpression(17)], 11),
                            7,
                        ),
                    ],
                    4,
                ),
                0,
            ),
            keyValue(keyPath([identifier("b", 19)], 19), "=", int(3, 23), 19),
        );
    });

    test("recovers after a key followed by a block", () => {
        const source = "s { port = 1 }\nb = 3";
        const { document, diagnostics } = parseRecovering(source);

        expect(document.body.map(({ type, start }) => ({ type, start }))).toStrictEqual([
            { type: "keyValue", start: 0 },
            { type: "keyValue", start: 15 },
        ]);
        expect(diagnostics.map((diagnostic) => diagnostic.reason)).toStrictEqual([
            "Expected a newline or semicolon after the statement but found `{`",
        ]);
    });

    test("keeps the statements of an unclosed block", () => {
        const source = 's = {\n host = "x"\n port = 1';

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("s", 0)], 0),
                "=",
                block(
                    [
                        keyValue(
                            keyPath([identifier("host", 7)], 7),
                            "=",
                            string([text("x", 15)], false, 14),
                            7,
                        ),
                        keyValue(keyPath([identifier("port", 19)], 19), "=", int(1, 26), 19),
                        badStatement(27),
                    ],
                    4,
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
                                badStatement(13),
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
            keyValue(keyPath([identifier("foo", 0), badExpression(6)], 0), "=", int(1, 8), 0),
            keyValue(keyPath([identifier("b", 10)], 10), "=", int(2, 14), 10),
        );
    });

    test("keeps a directive argument closed before a statement", () => {
        const source = "@use [1, 2\nb = 3";

        assertRecoveringDocument(
            source,
            directive("@use", [array([int(1, 6), int(2, 9), badExpression(11)], 5)], 0),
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
                string([embedded(modifier("f", [int(1, 9), badExpression(10)], 7), 5)], false, 4),
                0,
            ),
        );
    });

    test("skips comments inside an unclosed array", () => {
        const source = "a = [1, // one\n// two\n2";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array([int(1, 5), int(2, 22), badExpression(23)], 4),
                0,
            ),
        );
    });

    test("skips a comment after a bad item and continues with the next statement", () => {
        const source = "a = [1, 2 = // note\nb = 3";

        assertRecoveringDocument(
            source,
            keyValue(
                keyPath([identifier("a", 0)], 0),
                "=",
                array([int(1, 5), int(2, 8), badExpression(10)], 4),
                0,
            ),
            keyValue(keyPath([identifier("b", 20)], 20), "=", int(3, 24), 20),
        );
    });

    test.each([
        "b.c = 2",
        "b[0] = 2",
        "b[0][1] = 2",
        "b[0].c = 2",
        '"b" = 2',
        "'b' = 2",
        '"b ${"x"}" = 2',
        '"b ${$c}" = 2',
        "$b = 2",
        "b = {}",
        "b ?= 2",
    ])("continues with the statement %j after an unclosed array", (statement) => {
        const { document } = parseRecovering(`a = [1\n${statement}`);

        expect(document.body.map(({ type, start }) => ({ type, start }))).toStrictEqual([
            { type: "keyValue", start: 0 },
            { type: "keyValue", start: 7 },
        ]);
    });

    test.each(["b[0\n] = 2", "[2]\n", "b.[0] = 2", "b\n", "b."])(
        "does not start a statement at %j",
        (statement) => {
            const { document } = parseRecovering(`a = [1\n${statement}`);

            expect(document.body.map(({ type, start }) => ({ type, start }))).toStrictEqual([
                { type: "keyValue", start: 0 },
            ]);
        },
    );

    test("skips a block after a bad argument", () => {
        const first = parseRecovering("a = f(1 {\nb = 2\n}\nc = 3");
        expect(first.document.body.map(({ type, start }) => ({ type, start }))).toStrictEqual([
            { type: "keyValue", start: 0 },
            { type: "keyValue", start: 18 },
        ]);

        const second = parseRecovering("a = [! {\nx = 1\n}\n]\nb = 2");
        expect(second.document.body.map(({ type, start }) => ({ type, start }))).toStrictEqual([
            { type: "keyValue", start: 0 },
            { type: "keyValue", start: 19 },
        ]);
        expect(second.diagnostics.map((diagnostic) => diagnostic.loc?.offset)).toStrictEqual([5]);
    });
});

describe("First error without recovery", () => {
    const rows = [
        {
            source: "a = [1, 2",
            code: "syntax.unclosed",
            reason: "Unclosed array: expected `]` before end of input",
            offset: 9,
        },
        {
            source: "a = [1, 2\nb = 3\nc = 4",
            code: "syntax.unexpected",
            reason: "Expected `,` or `]` but found identifier `b`",
            offset: 10,
        },
        {
            source: "a = [1,\nb = 2",
            code: "syntax.unexpected",
            reason: "Expected a value but found identifier `b`",
            offset: 8,
        },
        {
            source: "a = [1 2, 3]",
            code: "syntax.unexpected",
            reason: "Expected `,` or `]` but found number `2`",
            offset: 7,
        },
        {
            source: "a = f(1, 2\nb = 3",
            code: "syntax.unexpected",
            reason: "Expected `,` or `)` but found identifier `b`",
            offset: 11,
        },
        {
            source: "a = (true => 1 | $x\nb = 3",
            code: "syntax.unexpected",
            reason: "Expected `|` or `)` but found identifier `b`",
            offset: 20,
        },
        {
            source: "a = f([1, 2)\nb = 3",
            code: "syntax.unexpected",
            reason: "Expected `,` or `]` but found `)`",
            offset: 11,
        },
        {
            source: "s = {\n a = [1, 2\n}\nb = 3",
            code: "syntax.unexpected",
            reason: "Expected `,` or `]` but found `}`",
            offset: 17,
        },
        {
            source: 's = {\n host = "x"\n port = 1',
            code: "syntax.unclosed",
            reason: "Unclosed block: expected `}` before end of input",
            offset: 27,
        },
        {
            source: "a = [{ b = 1 ]\nc = 2",
            code: "syntax.unexpected",
            reason: "Expected a newline or semicolon after the statement but found `]`",
            offset: 13,
        },
        {
            source: "foo[0 = 1\nb = 2",
            code: "syntax.unexpected",
            reason: "Expected `]` to close the array index but found `=`",
            offset: 6,
        },
        {
            source: "@use [1, 2\nb = 3",
            code: "syntax.unexpected",
            reason: "Expected `,` or `]` but found identifier `b`",
            offset: 11,
        },
        {
            source: 'a = "${f(1}"',
            code: "syntax.unexpected",
            reason: "Expected `,` or `)` but found `}`",
            offset: 10,
        },
    ];

    test.each(rows)(
        "strict mode keeps its first error for $source",
        ({ source, code, offset, reason }) => {
            const error = getThrown(() => parse(source));

            expect(error.code).toBe(code);
            expect(error.reason).toBe(reason);
            expect(error.loc?.offset).toBe(offset);
        },
    );
});

describe("Diagnostics", () => {
    test("terminates when a bad statement starts at the same token", () => {
        const source = "// comment\n}";

        assertRecoveringDocument(source, badStatement(11));
    });

    test("returns illegal character diagnostics instead of throwing", () => {
        const commentResult = parseRecovering("// first\x7Fsecond\nkey = 1\n");
        const stringResult = parseRecovering('value = "a\x01b"');

        expect(commentResult.diagnostics.length).toBe(1);
        expect(stringResult.diagnostics.length).toBe(1);
        expect(commentResult.diagnostics[0]?.code).toBe("syntax.unexpected");
        expect(commentResult.diagnostics[0]?.reason).toBe(
            "Unexpected character `\\u007f` in a comment",
        );
        expect(stringResult.diagnostics[0]?.code).toBe("syntax.unexpected");
        expect(stringResult.diagnostics[0]?.reason).toBe(
            "Unexpected character `\\u0001` in a string",
        );
        expect(stringResult.document.type).toBe("doc");
    });

    test("throws an error with its code, location and reason", () => {
        const error = getThrown(() => parse("value = "));
        expect(error.code).toBe("syntax.unexpected");
        expect(error.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
        expect(error.reason).toBe("Expected a value but found end of input");
        expect(error.filename).toBe(undefined);
    });

    test("returns diagnostics from recovery mode", () => {
        const result = parseRecovering("value = ", { filename: "main.bconf" });

        expect(result.diagnostics.length).toBe(1);

        const [diagnostic] = result.diagnostics;
        expect(diagnostic).toBeDefined();
        expect(diagnostic!.severity).toBe("error");
        expect(diagnostic!.code).toBe("syntax.unexpected");
        expect(diagnostic!.reason).toBe("Expected a value but found end of input");
        expect(diagnostic!.filename).toBe("main.bconf");
        expect(diagnostic!.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test("returns the lexer diagnostics before the parser diagnostics", () => {
        const result = parseRecovering("value = \n\x01");

        expect(result.diagnostics.map((diagnostic) => diagnostic.loc?.offset)).toStrictEqual([
            9, 8,
        ]);
    });

    test("returns every recovery diagnostic", () => {
        const result = parseRecovering("= 1\n= 2\n= 3");

        expect(result.diagnostics.map((diagnostic) => diagnostic.loc?.offset)).toStrictEqual([
            0, 4, 8,
        ]);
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

    test("reports an unclosed embedded value", () => {
        const error = getThrown(() => parse('value = "a${1'));
        expect(error.code).toBe("syntax.unclosed");
        expect(error.reason).toBe("Unclosed embedded value: expected `}` before end of input");
    });
});
