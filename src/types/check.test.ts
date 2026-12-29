import { describe, expect, test } from "vitest";
import { BlockValue } from "../core.js";
import {
    describeMismatch,
    findKeyTypes,
    findMismatches,
    type FindMismatchesOpts,
    type Mismatch,
} from "../tooling.js";
import { createEvaluator, evalSource, getRejection, parse } from "../../test/helpers.ts";
import type { Value } from "../eval/types.d.ts";

// Evaluates a document and returns the runtime values of `$T` and `$v`.
async function read(source: string): Promise<{ type: BlockValue; value: Value }> {
    const variables = new Map<string, Value>();
    const modifiers = {
        keep: ([name, value]: readonly Value[]): null => {
            variables.set(name as string, value ?? null);
            return null;
        },
        // Stands for a value that is not known.
        unknown: (): BlockValue => new BlockValue([["is", "unknown"]]),
    };
    await createEvaluator({ modifiers }).evaluate(
        parse(`$v = null\n${source}\n_ = [keep("T", $T), keep("v", $v)]`),
    );
    return { type: variables.get("T") as BlockValue, value: variables.get("v") ?? null };
}

const isUnknown = (value: Value): boolean =>
    value instanceof BlockValue && value.get("is") === "unknown";

const isPartial = (): boolean => true;

async function mismatchesOf(source: string, opts?: FindMismatchesOpts): Promise<Mismatch[]> {
    const { type, value } = await read(source);
    return findMismatches(value, type, opts);
}

async function textsOf(source: string, opts?: FindMismatchesOpts): Promise<string[]> {
    return (await mismatchesOf(source, opts)).map(describeMismatch);
}

describe("findMismatches", () => {
    test("returns nothing for a value that matches", async () => {
        expect(await mismatchesOf("$T = @type { a = @type int }\n$v = { a = 1 }")).toStrictEqual(
            [],
        );
    });

    test("returns the path, what was expected and what was found", async () => {
        expect(
            await mismatchesOf(
                '$T = @type { a = @type array :: { b = @type int } }\n$v = { a = [{ b = 1 }, { b = "1" }] }',
            ),
        ).toStrictEqual([{ path: ["a", 1, "b"], expected: "an integer", found: "string `1`" }]);
    });

    test("finds every mismatch, and `@schema` reports the first one", async () => {
        const type = `{
            host = @type string
            port = @type int
            tags = @type array : { max = 2; unique } : string
            "x-\${@type string}" = @type string
            "\${@type string}-id" = @type int
        } : { strict; max = 3 }`;
        const body = `tags = ["a", 1, "a"]; x-a = 1; x-b-id = true; other = 1`;

        const texts = await textsOf(`$T = @type ${type}\n$v = { ${body} }`);
        expect(texts).toStrictEqual([
            "Expected a value at `host` but found nothing",
            "Expected a value at `port` but found nothing",
            "Expected a block with at most 3 keys but found 4 keys",
            "Expected an array with 0 to 2 items at `tags` but found 3 items",
            "Expected a string at `tags[1]` but found int (1)",
            "Expected a value that is not in the array yet at `tags[2]` but found string `a`",
            "Expected a string at `x-a` but found int (1)",
            "Expected a string at `x-b-id` but found boolean (true)",
            "Expected an integer at `x-b-id` but found boolean (true)",
            "Expected nothing at `other` but found a key that the type does not describe",
        ]);

        const error = await getRejection(evalSource(`@schema ${type}\n${body}`));
        expect(error.reason).toContain(texts[0]);
    });

    test("has one mismatch for a value that matches no branch of a union", async () => {
        expect(
            await textsOf(
                "$T = @type { a = ({ b = @type int; c = @type int } | @type string) }\n$v = { a = {} }",
            ),
        ).toStrictEqual([
            "Expected a value that matches one of the types at `a` but found a block",
        ]);
    });

    test("follows self into every nested block", async () => {
        expect(
            await textsOf(
                "$T = @type { value = @type int; next ?= @type self }\n$v = { value = null; next = { next = {} } }",
            ),
        ).toStrictEqual([
            "Expected an integer at `value` but found null",
            "Expected a value at `next.value` but found nothing",
            "Expected a value at `next.next.value` but found nothing",
        ]);
    });

    test("accepts a type that is written as data", () => {
        const type = new BlockValue([["kind", "int"]]);
        expect(findMismatches("1", type).map(describeMismatch)).toStrictEqual([
            "Expected an integer but found string `1`",
        ]);
    });

    describe("Unknown values", () => {
        test.each([
            ["the value itself", "int", "unknown()"],
            ["a key", "{ a = @type int }", "{ a = unknown() }"],
            ["an item", "array :: int", "[1, unknown()]"],
            ["a literal", "{ a = 1 }", "{ a = unknown() }"],
            ["void", "void", "unknown()"],
            ["the type type", "type", "unknown()"],
            ["an entry of a type", "type", '{ kind = "int"; min = unknown() }'],
            ["a union", "(1 | { a = @type int })", "unknown()"],
            [
                "a branch of a union",
                '({ kind = "a" } | { kind = "b"; x = @type int })',
                '{ kind = "b"; x = unknown() }',
            ],
            ["unique items", "array : { unique } : any", "[unknown(), unknown()]"],
        ])("match as %s", async (_, type, value) => {
            const source = `$T = @type ${type}\n$v = ${value}`;
            expect(await mismatchesOf(source, { isUnknown })).toStrictEqual([]);
        });

        test("do not hide what is known", async () => {
            expect(
                await textsOf(
                    "$T = @type { a = @type int; b = ({ c = 1 } | null); d ?= @type array : { max = 1 } }\n$v = { a = unknown(); b = { c = 2; e = unknown() }; d = [unknown(), unknown()] }",
                    { isUnknown },
                ),
            ).toStrictEqual([
                "Expected a value that matches one of the types at `b` but found a block",
                "Expected an array with 0 to 1 items at `d` but found 2 items",
            ]);
        });
    });

    describe("Partly known blocks and arrays", () => {
        test.each([
            ["a missing key", "{ a = @type int }", "{}"],
            ["too few keys", "block : { min = 2 }", "{ a = 1 }"],
            ["too few items", "array : { min = 2 }", "[1]"],
            ["missing items", "[@type int, @type string]", '["a"]'],
            ["a missing key in a union", "({ a = @type int } | null)", "{}"],
            ["a type without a kind", "type", "{ min = 1 }"],
        ])("can have %s", async (_, type, value) => {
            const source = `$T = @type ${type}\n$v = ${value}`;
            expect(await mismatchesOf(source, { isPartial })).toStrictEqual([]);
        });

        test.each([
            ["a wrong value", "{ a = @type int; b = @type int }", "{ b = null }", ["b"]],
            ["a key that is not allowed", "{} : { strict }", "{ b = 1 }", ["b"]],
            ["a wrong item", "array : { min = 5 } : int", "[1, null]", [1]],
            ["a wrong item after the listed ones", "[@type int] :: int", '["a", "b"]', [1]],
            ["an item twice", "array : { unique }", "[1, 1]", [1]],
            ["too many keys", "block : { max = 1 }", "{ a = 1; b = 2 }", []],
            ["too many items", "[@type int]", "[1, 2]", []],
            ["another kind of value", "int", "{}", []],
        ])("still cannot have %s", async (_, type, value, path) => {
            const source = `$T = @type ${type}\n$v = ${value}`;
            const mismatches = await mismatchesOf(source, { isPartial });
            expect(mismatches.map((mismatch) => mismatch.path)).toStrictEqual([path]);
        });

        test("are only the ones that the option names", async () => {
            const { type, value } = await read(
                "$T = @type { a = { x = @type int }; b = { x = @type int } }\n$v = { a = {}; b = {} }",
            );
            const partial = (value as BlockValue).get("a");
            expect(
                findMismatches(value, type, { isPartial: (other) => other === partial }).map(
                    describeMismatch,
                ),
            ).toStrictEqual(["Expected a value at `b.x` but found nothing"]);
        });
    });
});

describe("findKeyTypes", () => {
    test.each([
        ["a listed key", "a", ["int"]],
        ["a key that is listed and matches a pattern", "x-a", ["boolean"]],
        ["a key that matches a pattern", "x-b", ["string"]],
        ["a key that matches several patterns", "x-id", ["string", "any"]],
        ["a key that only the contents describe", "other", ["float"]],
    ])("finds the types of %s", async (_, key, kinds) => {
        const { type } = await read(`$T = @type {
            a = @type int
            x-a = @type boolean
            "x-\${@type string}" = @type string
            "\${@type string}-id" = @type any
        } :: float`);
        expect(findKeyTypes(type, key).map((found) => found.get("kind"))).toStrictEqual(kinds);
    });

    test("finds nothing if the type does not describe the key", async () => {
        const { type } = await read("$T = @type { a = @type int }");
        expect(findKeyTypes(type, "b")).toStrictEqual([]);
    });

    test("returns types that can be checked", async () => {
        const { type } = await read("$T = @type { a = { b = @type int } }");
        const [found] = findKeyTypes(type, "a");
        expect(findMismatches(new BlockValue(), found as BlockValue)).toHaveLength(1);
    });
});
