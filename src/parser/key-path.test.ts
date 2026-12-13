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
} from "../ast/builders.js";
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
        expect(parseKeyPath("$key")).toStrictEqual(keyPath([varKey("$key", false, 0)], 0));
    });

    test("parses embedded values in quoted keys", () => {
        expect(parseKeyPath('"${$x}_a".b')).toStrictEqual(
            keyPath(
                [
                    string(
                        [embedded(variable([varKey("$x", false, 3)], 3), 1), text("_a", 6)],
                        false,
                        0,
                    ),
                    identifier("b", 10),
                ],
                0,
            ),
        );
    });

    test("rejects anything outside the key path", () => {
        const cases = [
            { source: "", code: "syntax.expected-key" },
            { source: "[0]", code: "syntax.expected-key" },
            { source: " a", code: "syntax.unexpected-whitespace" },
            { source: "\uFEFFa", code: "syntax.unexpected-whitespace" },
            { source: "// c\na", code: "syntax.expected-key" },
            { source: "a ", code: "syntax.unexpected-whitespace" },
            { source: "a\n", code: "syntax.expected-token" },
            { source: "a // comment", code: "syntax.expected-token" },
            { source: "a = 1", code: "syntax.expected-token" },
            { source: "a {", code: "syntax.expected-token" },
            { source: "a,b", code: "syntax.expected-token" },
            { source: "a b", code: "syntax.expected-token" },
        ];

        for (const { source, code } of cases) {
            const error = getThrown(() => parseKeyPath(source));
            expect(error.code).toBe(code);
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
