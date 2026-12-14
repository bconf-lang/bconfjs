import { describe, expect, test } from "vitest";
import { BconfError } from "../diagnostics/index.js";
import {
    createEmbeddedValueChunk as embedded,
    createIdentifierNode as identifier,
    createIndexKeyComponent as index,
    createKeyPathNode as keyPath,
    createStringLiteralNode as string,
    createTextChunk as text,
    createVariableKeyComponent as varKey,
    createVariablePathNode as variable,
} from "../../test/nodes.ts";
import { parseKeyPath } from "./parser.js";

function getThrown(run: () => unknown): BconfError {
    try {
        run();
    } catch (error) {
        expect(error).toBeInstanceOf(BconfError);
        return error as BconfError;
    }

    throw new Error("Expected the callback to throw");
}

describe("Key paths", () => {
    test("parses a bare key", () => {
        expect(parseKeyPath("a")).toStrictEqual(keyPath([identifier("a", 0)], 0));
    });

    test("parses dotted and indexed keys", () => {
        expect(parseKeyPath("a.b[0]")).toStrictEqual(
            keyPath([identifier("a", 0), identifier("b", 2), index(0, 3)], 0),
        );
    });

    test("parses quoted keys", () => {
        expect(parseKeyPath('"a b".c')).toStrictEqual(
            keyPath([string([text("a b", 1)], false, 0), identifier("c", 6)], 0),
        );
    });

    test("keeps escapes and comment-like text inside quoted keys", () => {
        for (const source of [String.raw`"a\nb"`, '"a // b"']) {
            const path = parseKeyPath(source);
            expect(path.type).toBe("keyPath");
            expect(path.segments[0]?.type).toBe("string");
        }
    });

    test("parses negative indexes", () => {
        expect(parseKeyPath("a[-1]")).toStrictEqual(keyPath([identifier("a", 0), index(-1, 1)], 0));
    });

    test("parses an index with a comment inside", () => {
        expect(parseKeyPath("a[// index\n 0]").segments[1]).toMatchObject(index(0, 1));
    });

    test("parses variable keys", () => {
        expect(parseKeyPath("$key")).toStrictEqual(keyPath([varKey("$key", 0)], 0));
    });

    test("parses embedded values in quoted keys", () => {
        expect(parseKeyPath('"${$x}_a".b')).toStrictEqual(
            keyPath(
                [
                    string([embedded(variable([varKey("$x", 3)], 3), 1), text("_a", 6)], false, 0),
                    identifier("b", 10),
                ],
                0,
            ),
        );
    });

    test("rejects anything outside the key path", () => {
        const cases = [
            {
                source: "",
                code: "syntax.unexpected",
                reason: "Expected a key but found end of input",
            },
            { source: "[0]", code: "syntax.unexpected", reason: "Expected a key but found `[`" },
            {
                source: " a",
                code: "syntax.unexpected",
                reason: "Unexpected whitespace before the key path",
            },
            {
                source: "\uFEFFa",
                code: "syntax.unexpected",
                reason: "Unexpected whitespace before the key path",
            },
            {
                source: "// c\na",
                code: "syntax.unexpected",
                reason: "Expected a key but found a comment",
            },
            {
                source: "a ",
                code: "syntax.unexpected",
                reason: "Unexpected whitespace after the key path",
            },
            {
                source: "a\n",
                code: "syntax.unexpected",
                reason: "Expected the end of the key path but found a newline",
            },
            {
                source: "a // comment",
                code: "syntax.unexpected",
                reason: "Expected the end of the key path but found a comment",
            },
            {
                source: "a = 1",
                code: "syntax.unexpected",
                reason: "Expected the end of the key path but found `=`",
            },
            {
                source: "a {",
                code: "syntax.unexpected",
                reason: "Expected the end of the key path but found `{`",
            },
            {
                source: "a,b",
                code: "syntax.unexpected",
                reason: "Expected the end of the key path but found `,`",
            },
            {
                source: "a b",
                code: "syntax.unexpected",
                reason: "Expected the end of the key path but found identifier `b`",
            },
        ];

        for (const { source, code, reason } of cases) {
            const error = getThrown(() => parseKeyPath(source));
            expect(error.code).toBe(code);
            expect(error.reason).toBe(reason);
        }
    });

    test.each([
        ["server..hosts", 7],
        ["hosts[x].name", 6],
        ["a b", 2],
        [" a", 0],
        ["a.b  ", 3],
        ["a.", 2],
    ])("locates the problem in %j", (source, offset) => {
        expect(getThrown(() => parseKeyPath(source)).loc?.offset).toBe(offset);
    });
});
