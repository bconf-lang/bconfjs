import { describe, expect, test } from "vitest";
import { parseKeyPath } from "./parser.js";
import { getThrown } from "../../test/helpers.ts";
import {
    embedded,
    identifier,
    index,
    keyPath,
    string,
    text,
    varKey,
    variable,
} from "../../test/nodes.ts";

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

    test("parses single-line raw quoted keys", () => {
        expect(parseKeyPath("'a.b'.c")).toStrictEqual(
            keyPath([string([text("a.b", 1)], false, 0, true), identifier("c", 6)], 0),
        );
    });

    test("accepts escapes and comment-like text inside quoted keys", () => {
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

    test.each([
        ["", "Expected a key but found end of input"],
        ["[0]", "Expected a key but found `[`"],
        ["'''a'''", "Expected a key but found a string"],
        [" a", "Unexpected whitespace before the key path"],
        ["\uFEFFa", "Unexpected whitespace before the key path"],
        ["// c\na", "Expected a key but found a comment"],
        ["a ", "Unexpected whitespace after the key path"],
        ["a\n", "Expected the end of the key path but found a newline"],
        ["a // comment", "Expected the end of the key path but found a comment"],
        ["a = 1", "Expected the end of the key path but found `=`"],
        ["a {", "Expected the end of the key path but found `{`"],
        ["a,b", "Expected the end of the key path but found `,`"],
        ["a b", "Expected the end of the key path but found identifier `b`"],
    ])("rejects %j as a key path", (source, reason) => {
        const error = getThrown(() => parseKeyPath(source));
        expect(error.code).toBe("syntax.unexpected");
        expect(error.reason).toBe(reason);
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
