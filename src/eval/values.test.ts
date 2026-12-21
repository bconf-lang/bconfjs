import { describe, expect, test } from "vitest";
import { BlockValue, FloatValue, fromPlain, toPlain, typeOf } from "./index.js";
import type { Value } from "./types.d.ts";

describe("Public values", () => {
    test.each<[string, Value]>([
        ["string", "text"],
        ["int", 42],
        ["int", 2n ** 60n],
        ["float", new FloatValue(1.5)],
        ["boolean", true],
        ["null", null],
        ["array", [1]],
        ["block", new BlockValue(new Map([["a", 1]]))],
    ])("typeOf returns %s", (expected, value) => {
        expect(typeOf(value)).toBe(expected);
    });

    test("fromPlain converts plain JavaScript values", () => {
        const value = fromPlain({
            text: "x",
            int: 2,
            huge: 2n ** 60n,
            float: 1.5,
            negativeZero: -0,
            boolean: true,
            nothing: null,
            list: [1, 2],
        });

        expect(value).toBeInstanceOf(BlockValue);
        const block = value as BlockValue;
        expect(block.get("text")).toBe("x");
        expect(block.get("int")).toBe(2);
        expect(block.get("huge")).toBe(2n ** 60n);
        expect(block.get("float")).toStrictEqual(new FloatValue(1.5));
        expect(block.get("negativeZero")).toBe(0);
        expect(block.get("boolean")).toBe(true);
        expect(block.get("nothing")).toBeNull();
        expect(block.get("list")).toStrictEqual([1, 2]);
        expect(toPlain(value)).toStrictEqual({
            text: "x",
            int: 2,
            huge: 2n ** 60n,
            float: 1.5,
            negativeZero: 0,
            boolean: true,
            nothing: null,
            list: [1, 2],
        });
    });

    test("blocks and floats convert themselves with toPlain", () => {
        const block = new BlockValue([
            ["port", 80],
            ["ratios", [new FloatValue(1), new FloatValue(0.5)]],
            ["tls", new BlockValue([["on", true]])],
        ]);
        block.variables = new Map([["$hidden", 1]]);

        expect(block.toPlain()).toStrictEqual({ port: 80, ratios: [1, 0.5], tls: { on: true } });
        expect(JSON.stringify({ block })).toBe(
            '{"block":{"port":80,"ratios":[1,0.5],"tls":{"on":true}}}',
        );
        expect(new FloatValue(2).toPlain()).toBe(2);
    });

    test("a float works like a number in operators and like bconf in strings", () => {
        const float = new FloatValue(5);

        expect(Number(float) * 2).toBe(10);
        expect(float > new FloatValue(4.5)).toBe(true);
        expect(String(float)).toBe("5.0");
        expect(String(new FloatValue(1e21))).toBe("1000000000000000000000.0");
    });

    test("accepts the same object twice without a cycle", () => {
        const shared = { id: 1 };

        expect(toPlain(fromPlain([shared, shared]))).toStrictEqual([{ id: 1 }, { id: 1 }]);
    });

    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const invalidCases: [string, unknown, string][] = [
        ["undefined", undefined, "Expected a plain value but found nothing"],
        ["a function", (): number => 1, "Expected a plain value but found a function"],
        ["a symbol", Symbol("x"), "Expected a plain value but found a symbol"],
        [
            "a huge bigint",
            2n ** 63n,
            "Expected a plain value but found a bigint that does not fit in 64 bits",
        ],
        ["NaN", Number.NaN, "Expected a plain value but found NaN"],
        ["Infinity", Number.POSITIVE_INFINITY, "Expected a plain value but found Infinity"],
        ["-Infinity", Number.NEGATIVE_INFINITY, "Expected a plain value but found -Infinity"],
        ["a Date", new Date(0), "Expected a plain value but found a Date"],
        ["a Map", new Map(), "Expected a plain value but found a Map"],
        ["an empty key", { "": 1 }, "Expected a plain value but found an empty key"],
        [
            "a circular reference",
            circular,
            "Expected a plain value but found a circular reference at `self`",
        ],
        [
            "a nested function",
            { server: { ports: [8080, (): number => 1] } },
            "Expected a plain value but found a function at `server.ports[1]`",
        ],
        ["a nested undefined", [1, undefined], "Expected a plain value but found nothing at `[1]`"],
        [
            "an array hole",
            Object.assign([], { 1: "b" }),
            "Expected a plain value but found nothing at `[0]`",
        ],
    ];

    test.each(invalidCases)("fromPlain rejects %s with a TypeError", (_label, value, message) => {
        expect(() => fromPlain(value)).toThrow(TypeError);
        expect(() => fromPlain(value)).toThrow(message);
    });
});
