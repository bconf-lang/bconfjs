import { describe, expect, test } from "vitest";
import { BconfError } from "../diagnostics/index.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { Parser } from "../parser/parser.js";
import { Evaluator } from "./index.js";
import type { Expression } from "../parser/ast.d.ts";
import type { FileLoader, EvaluatorOpts } from "./types.d.ts";

async function evalSource(source: string, opts?: EvaluatorOpts): Promise<unknown> {
    const document = new Parser(source).parse().document;
    const { result } = await new Evaluator(opts).evaluate(document);
    return result;
}

/**
 * @param {string} source
 * @param {RegExp | typeof BconfError} matcher
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<void>}
 */
async function rejectSource(
    source: string,
    matcher: RegExp | typeof BconfError,
    opts?: EvaluatorOpts,
): Promise<void> {
    const promise = evalSource(source, opts);

    if (matcher instanceof RegExp) {
        await expect(promise).rejects.toThrow(matcher);
    } else {
        await expect(promise).rejects.toBeInstanceOf(matcher);
    }
}

async function getRejection(promise: Promise<unknown>): Promise<BconfError> {
    try {
        await promise;
    } catch (error) {
        expect(error).toBeInstanceOf(BconfError);
        return error as BconfError;
    }

    throw new Error("Expected the promise to reject");
}

/**
 * @param {Record<string, string>} files
 * @returns {FileLoader}
 */
function makeLoader(files: Record<string, string>): FileLoader {
    return (specifier, from) => {
        const id = from === undefined ? specifier : new URL(specifier, `file://${from}`).pathname;
        const source = files[id];

        if (source === undefined) {
            throw new Error(`Missing test file ${id}`);
        }

        return { id, source };
    };
}

describe("Built-in modifiers", () => {
    describe("Reference and environment", () => {
        test("ref and defined support paths, null, and deep copies", async () => {
            expect(
                await evalSource(`
                        server.port = 8080
                        server.timeout = null
                        hosts[0] = "localhost"
                        config = { nested = { x = 1 } }
                        port = ref("server.port")
                        timeout = ref("server.timeout")
                        host = ref("hosts[0]")
                        last = ref("hosts[-1]")
                        has_port = defined("server.port")
                        has_timeout = defined("server.timeout")
                        has_missing = defined("server.missing")
                        has_host = defined("hosts[0]")
                        has_missing_index = defined("hosts[1]")
                        copy = ref("config")
                        copy.nested.x = 2
                        original = ref("config.nested.x")
                    `),
            ).toStrictEqual({
                server: { port: 8080, timeout: null },
                hosts: ["localhost"],
                config: { nested: { x: 1 } },
                port: 8080,
                timeout: null,
                host: "localhost",
                last: "localhost",
                has_port: true,
                has_timeout: true,
                has_missing: false,
                has_host: true,
                has_missing_index: false,
                copy: { nested: { x: 2 } },
                original: 1,
            });

            await rejectSource('value = ref("missing.path")', /Undefined key/);
            await rejectSource('value = defined("a..b")', /Invalid key path/);
            await rejectSource('value = ref("a // x")', /Invalid key path/);
            await rejectSource('value = defined("a // x")', /Invalid key path/);
        });

        test("ref and defined reject anything outside a key path", async () => {
            await Promise.all(
                [" a", "a ", "a\n", "a // x", "// x\na"].flatMap((path) => {
                    const literal = JSON.stringify(path);
                    return [
                        rejectSource(`value = ref(${literal})`, /Invalid key path/),
                        rejectSource(`value = defined(${literal})`, /Invalid key path/),
                    ];
                }),
            );
        });

        test("evaluates embedded values in a path in the root scope", async () => {
            expect(
                await evalSource(String.raw`
                        $name = "WEB"
                        web_1.port = 1
                        inner {
                            $name = "other"
                            port = ref("\"\${lower($name)}_1\".port")
                            found = defined("\"\${$name}\".port")
                        }
                    `),
            ).toStrictEqual({ web_1: { port: 1 }, inner: { port: 1, found: false } });
        });

        // `^` marks where the error is reported and is not part of the source.
        test.each([
            [
                "eval.undefined-variable",
                "Undefined variable `$x`",
                String.raw`a = 1; value = ref("\"\${^$x}\".port")`,
            ],
            [
                "eval.type-mismatch",
                "Embedded value must be a primitive value but found a block",
                String.raw`$x = {}; value = defined("\"^\${$x}\"")`,
            ],
            [
                "eval.invalid-key",
                "Quoted key cannot resolve to an empty string",
                String.raw`$x = ""; value = ref("^\"\${$x}\".a")`,
            ],
            [
                "eval.unknown-modifier",
                "Unknown modifier `x`",
                String.raw`value = ref("\"\${ref(\"\\\"\\\${^x()}\\\"\")}\"")`,
            ],
            [
                "eval.undefined-variable",
                "Undefined variable `$x`",
                String.raw`$path = "\"\${$x}\""; value = ^ref($path)`,
            ],
        ])("locates a failed embedded value in the document: %s", async (code, reason, marked) => {
            const error = await getRejection(
                evalSource(marked.replace("^", ""), { filename: "/main.bconf" }),
            );
            expect(error.code).toBe(code);
            expect(error.reason).toBe(reason);
            expect(error.filename).toBe("/main.bconf");
            expect(error.loc?.offset).toBe(marked.indexOf("^"));
        });

        // `^` marks where the error is reported and is not part of the source.
        test.each([
            [
                'x = 1\nvalue = ref("server.^.hosts")',
                "Invalid key path `server..hosts`: Expected a key but found `.`",
            ],
            [
                'value = defined("a[^x]")',
                "Invalid key path `a[x]`: Expected an integer array index but found identifier `x`",
            ],
            [
                'value = ref("^ a")',
                "Invalid key path ` a`: Unexpected whitespace before the key path",
            ],
            [
                'value = ref("a.b^ ")',
                "Invalid key path `a.b `: Unexpected whitespace after the key path",
            ],
            ['value = ref("""a.^.b""")', "Invalid key path `a..b`: Expected a key but found `.`"],
            [
                String.raw`value = ref("\"my key\".^.port")`,
                'Invalid key path `"my key"..port`: Expected a key but found `.`',
            ],
            [
                String.raw`value = ref("a.^\u005d")`,
                "Invalid key path `a.]`: Expected a key but found `]`",
            ],
            ['value = ref("a.^.${"b"}")', "Invalid key path `a..b`: Expected a key but found `.`"],
            ['value = ^ref("${"b"}..a")', "Invalid key path `b..a`: Expected a key but found `.`"],
            [
                '$path = "a..b"\nvalue = ^ref($path)',
                "Invalid key path `a..b`: Expected a key but found `.`",
            ],
        ])("locates an invalid key path in the document: %s", async (marked, reason) => {
            const offset = marked.indexOf("^");
            const error = await getRejection(evalSource(marked.replace("^", "")));
            expect(error.code).toBe("eval.invalid-key");
            expect(error.reason).toBe(reason);
            expect(error.loc?.offset).toBe(offset);
        });

        test("ref resolves quoted keys and root paths from nested blocks", async () => {
            expect(
                await evalSource(`
                        "host name" = "localhost"
                        root_port = 8080
                        block {
                            host = ref("\\"host name\\"")
                            port = ref("root_port")
                        }
                    `),
            ).toStrictEqual({
                "host name": "localhost",
                root_port: 8080,
                block: { host: "localhost", port: 8080 },
            });
        });

        test("reads environment variables", async () => {
            expect(
                await evalSource(`value = env("APP_ENV")`, {
                    env: { APP_ENV: "prod" },
                }),
            ).toStrictEqual({ value: "prod" });
        });

        test("throws when an environment variable is missing", async () => {
            await expect(evalSource(`value = env("MISSING")`, { env: {} })).rejects.toBeInstanceOf(
                BconfError,
            );
        });

        test("reads env as own properties only", async () => {
            await Promise.all(
                ["toString", "constructor", "__proto__"].map(async (name) => {
                    const error = await getRejection(
                        evalSource(`value = env("${name}")`, { env: {} }),
                    );

                    expect(error.code).toBe("eval.missing-env");
                    expect(error.reason).toBe(`Environment variable \`${name}\` is not set`);
                }),
            );

            const own = await evalSource(`value = env("__proto__")`, {
                env: JSON.parse(String.raw`{"__proto__":"own"}`) as Record<string, string>,
            });
            expect(own).toStrictEqual({ value: "own" });
        });

        test.skipIf(typeof process === "undefined")("reads process.env", async () => {
            expect(await evalSource(`value = env("PATH")`, { env: process.env })).toStrictEqual({
                value: process.env.PATH,
            });
        });

        test("uses the fallback only when the variable is unset", async () => {
            expect(
                await evalSource(
                    `
                            a = env("PORT", "8080")
                            b = env("EMPTY", "fallback")
                            c = env("APP_ENV", "unused")
                        `,
                    { env: { EMPTY: "", APP_ENV: "prod" } },
                ),
            ).toStrictEqual({ a: "8080", b: "", c: "prod" });
        });

        test("validates both arguments even when the variable is set", async () => {
            await rejectSource('value = env(42, "x")', /must be a string/);
            await rejectSource('value = env("APP_ENV", 1)', /must be a string/, {
                env: { APP_ENV: "prod" },
            });
            await rejectSource('value = env("APP_ENV", "fallback", "extra")', /expects 1-2/, {
                env: { APP_ENV: "prod" },
            });
        });
    });

    describe("Conversions", () => {
        test("converts all primitive values", async () => {
            expect(
                await evalSource(`
                        a = string(42)
                        b = string(-1.5)
                        c = string(1.0)
                        d = string(true)
                        e = string(null)
                        f = number(true)
                        g = number(false)
                        h = number(42)
                        i = number("3.14")
                        j = number("1_000")
                        k = number("2e2")
                        l = int(3.9)
                        m = int(-3.9)
                        n = int("19")
                        o = float(5)
                        p = float("3.14")
                        q = bool("")
                        r = bool("x")
                        s = bool(0)
                        t = bool(-1)
                        u = bool(null)
                        v = eq(float(5), 5)
                        w = eq(number("3.14"), 3.14)
                    `),
            ).toStrictEqual({
                a: "42",
                b: "-1.5",
                c: "1.0",
                d: "true",
                e: "null",
                f: 1,
                g: 0,
                h: 42,
                i: 3.14,
                j: 1000,
                k: 200,
                l: 3,
                m: -3,
                n: 19,
                o: 5,
                p: 3.14,
                q: false,
                r: true,
                s: false,
                t: true,
                u: false,
                v: true,
                w: true,
            });
        });

        test("parses valid numeric strings and preserves numeric types", async () => {
            expect(
                await evalSource(`
                        a = number("+1")
                        b = number("1e+2")
                        c = number("1.2E-3")
                        d = number("1_000_000")
                        e = number("5_349.123_456")
                        f = eq(number("1"), 1)
                        g = eq(number("1.0"), 1)
                        h = int(2.9e1)
                        i = float("+2e2")
                        j = number("1e-07")
                        k = string(number("5"))
                        l = string(number("5.0"))
                        m = string(float("5"))
                    `),
            ).toStrictEqual({
                a: 1,
                b: 100,
                c: 0.0012,
                d: 1_000_000,
                e: 5_349.123_456,
                f: true,
                g: true,
                h: 29,
                i: 200,
                j: 1e-7,
                k: "5",
                l: "5.0",
                m: "5.0",
            });
        });

        test("converts booleans and floats consistently", async () => {
            expect(
                await evalSource(`
                        a = float(true)
                        b = float(false)
                        d = bool(0.0)
                        e = bool(-0.0)
                        f = bool(2.5)
                        g = string(0.0)
                        h = string(-0.0)
                        i = string(1e3)
                    `),
            ).toStrictEqual({
                a: 1,
                b: 0,
                d: false,
                e: false,
                f: true,
                g: "0.0",
                h: "0.0",
                i: "1000.0",
            });
        });

        test("writes large integers in plain base-10 form", async () => {
            expect(
                await evalSource(`
                        a = string(9223372036854775807)
                        b = string(-9223372036854775808)
                        c = "x=\${9223372036854775807}"
                    `),
            ).toStrictEqual({
                a: "9223372036854775807",
                b: "-9223372036854775808",
                c: "x=9223372036854775807",
            });
        });

        test.each([
            ["1e21", "1000000000000000000000.0"],
            ["-1.2345e22", "-12345000000000000000000.0"],
            ["1.7976931348623157e308", `17976931348623157${"0".repeat(292)}.0`],
            ["0.000001", "0.000001"],
            ["1e-7", "0.0000001"],
            ["-1.25e-7", "-0.000000125"],
            ["5e-324", `0.${"0".repeat(323)}5`],
            ["8e3", "8000.0"],
        ])("writes the float %s without an exponent", async (literal, expected) => {
            expect(await evalSource(`a = string(${literal})\nb = "\${${literal}}"`)).toStrictEqual({
                a: expected,
                b: expected,
            });
        });

        test("converts integers that a number cannot hold", async () => {
            expect(
                await evalSource(`
                        a = number("9223372036854775807")
                        b = int("-9007199254740993")
                        c = int(1e18)
                        d = float(9223372036854775807)
                        e = float("99999999999999999999")
                        f = bool(9223372036854775807)
                        g = int(9223372036854775807)
                    `),
            ).toStrictEqual({
                a: 9223372036854775807n,
                b: -9007199254740993n,
                c: 1000000000000000000n,
                d: 2 ** 63,
                e: 1e20,
                f: true,
                g: 9223372036854775807n,
            });
        });

        test("never produces a negative zero", async () => {
            const result = (await evalSource(`
                    literal = -0
                    positive = +0
                    from_float = int(-0.5)
                    from_negative_float = int(-0.0)
                    from_string = int("-0")
                    from_number = number("-0")
                    as_string = string(-0)
                    to_float = float("-0")
                    float_zero = -0.0
                    underflow = -1e-400
                    float_from_string = number("-0.0")
                `)) as Record<string, number | string>;

            expect(result).toStrictEqual({
                literal: 0,
                positive: 0,
                from_float: 0,
                from_negative_float: 0,
                from_string: 0,
                from_number: 0,
                as_string: "0",
                to_float: 0,
                float_zero: 0,
                underflow: 0,
                float_from_string: 0,
            });
        });

        test("rejects invalid conversion inputs", async () => {
            await rejectSource("value = string({})", /Cannot convert .* to a string/);
            await rejectSource("value = string([1])", /Cannot convert .* to a string/);
            await rejectSource('value = number("12px")', /Cannot convert string .* to a number/);
            await rejectSource('value = number("1__0")', /Cannot convert string .* to a number/);
            await rejectSource('value = int("4.")', /Cannot convert string .* to an integer/);
            await rejectSource('value = int("3.14")', /Cannot convert string .* to an integer/);
            await rejectSource('value = int("3.0")', /Cannot convert string .* to an integer/);
            await rejectSource('value = int("1e3")', /Cannot convert string .* to an integer/);
            await rejectSource('value = float("_1")', /Cannot convert string .* to a float/);
            await rejectSource("value = number(null)", /Cannot convert null to a number/);
            await rejectSource("value = int(null)", /Cannot convert null to an integer/);
            await rejectSource("value = float(null)", /Cannot convert null to a float/);
            await rejectSource("value = bool({})", /Cannot convert .* to a boolean/);
        });

        test("rejects conversions to a number that is out of range", async () => {
            await rejectSource("value = int(1e300)", /Cannot convert float .* to an integer/);
            await rejectSource("value = int(9223372036854775808.0)", /Cannot convert float/);
            await rejectSource('value = int("9223372036854775808")', /Cannot convert string/);
            await rejectSource('value = number("-9223372036854775809")', /Cannot convert string/);
            await rejectSource('value = float("1e400")', /Cannot convert string/);
        });

        test("rejects malformed numeric strings", async () => {
            const invalid = [
                "07",
                "1.",
                ".1",
                "4e",
                "4e1.2",
                "_1",
                "1_",
                "1__0",
                "NaN",
                "Infinity",
            ];

            await Promise.all(
                invalid.map((source) =>
                    rejectSource(
                        `value = number("${source}")`,
                        /Cannot convert string .* to a number/,
                    ),
                ),
            );
        });
    });

    describe("Comparisons and logic", () => {
        test("supports comparisons, logic, and coalescing", async () => {
            expect(
                await evalSource(`
                        a = eq("x", "x")
                        b = eq(1, 1.0)
                        c = eq(1, "1")
                        d = eq(null, null)
                        e = eq({}, {})
                        f = eq([1], [1])
                        g = lt(1, 2)
                        h = gt(2, 1)
                        i = not(false)
                        $flags = [true, true]
                        j = all(...$flags, true)
                        k = some(...[false, false], true)
                        l = coalesce(null, null, "x")
                        m = lt(1.5, 2.5)
                        n = gt(2.5, 1.5)
                        o = not(true)
                        p = all(true, false)
                        q = some(false, false)
                        r = coalesce({ a = 1 }, "x")
                        s = coalesce([1], "x")
                        t = eq(-0.0, 0.0)
                        u = contains([1.0, 2.0], 1)
                        v = eq(0, false)
                    `),
            ).toStrictEqual({
                a: true,
                b: true,
                c: false,
                d: true,
                e: false,
                f: false,
                g: true,
                h: true,
                i: true,
                j: true,
                k: true,
                l: "x",
                m: true,
                n: true,
                o: false,
                p: false,
                q: false,
                r: { a: 1 },
                s: [1],
                t: true,
                u: true,
                v: false,
            });

            await rejectSource('value = lt("1", 2)', /must be a number/);
            await rejectSource('value = gt(1, "2")', /must be a number/);
            await rejectSource("value = not(1)", /must be a boolean/);
            await rejectSource("value = all(true, 1)", /must be a boolean/);
            await rejectSource("value = some(false, 0)", /must be a boolean/);
            await rejectSource("value = all(false, 1)", /must be a boolean/);
            await rejectSource("value = some(true, 0)", /must be a boolean/);
            await rejectSource("value = coalesce(null, null)", /non-null/);
        });

        test("compares large integers with floats exactly", async () => {
            // As floats, 9007199254740993 and 9007199254740992 are the same number.
            expect(
                await evalSource(`
                        a = eq(9007199254740993, 9007199254740992.0)
                        b = eq(9007199254740992, 9007199254740992.0)
                        c = lt(9007199254740992.0, 9007199254740993)
                        d = gt(9007199254740992.0, 9007199254740993)
                        e = max(9007199254740992.0, 9007199254740993, 1)
                        f = min(9007199254740993, 9007199254740994)
                        g = clamp(9007199254740993, 1, 9007199254740992.0)
                        h = eq(9007199254740993, "9007199254740993")
                        i = contains([9007199254740993], 9007199254740993)
                    `),
            ).toStrictEqual({
                a: false,
                b: true,
                c: true,
                d: false,
                e: 9007199254740993n,
                f: 9007199254740993n,
                g: 9007199254740992,
                h: false,
                i: true,
            });
        });
    });

    describe("Collections", () => {
        test("supports collection helpers", async () => {
            expect(
                await evalSource(`
                        $cfg = { host = "localhost"; port = 8080; tls = { enabled = true } }
                        a = keys($cfg)
                        b = values($cfg)
                        c = entries($cfg)
                        d = keys({})
                        e = values({})
                        f = entries({})
                        copy = values($cfg)
                        copy[2].enabled = false
                        original = $cfg.tls.enabled
                        g = contains("hello world", "world")
                        h = contains([1, 2, 3], 2)
                        i = contains([1, 2], {})
                        j = contains([1, "x"], null)
                        k = len("hello")
                        l = len("😀")
                        m = len([])
                        n = contains("", "")
                        o = contains("abc", "")
                        p = contains([], 1)
                        q = contains([null], null)
                        r = contains(["a"], "a")
                        s = len("")
                        t = len("a😀b👍🏽")
                    `),
            ).toStrictEqual({
                a: ["host", "port", "tls"],
                b: ["localhost", 8080, { enabled: true }],
                c: [
                    ["host", "localhost"],
                    ["port", 8080],
                    ["tls", { enabled: true }],
                ],
                d: [],
                e: [],
                f: [],
                copy: ["localhost", 8080, { enabled: false }],
                original: true,
                g: true,
                h: true,
                i: false,
                j: false,
                k: 5,
                l: 1,
                m: 0,
                n: true,
                o: true,
                p: false,
                q: true,
                r: true,
                s: 0,
                t: 5,
            });

            await rejectSource('value = contains("hello", 1)', /must be a string/);
            await rejectSource('value = contains(42, "x")', /must be a string or array/);
            await rejectSource('value = len("x", "y")', /expects 1/);
            await rejectSource("value = len({})", /must be a string or array/);
            await rejectSource("value = keys([1])", /must be a block/);
            await rejectSource("value = values([1])", /must be a block/);
            await rejectSource("value = entries([1])", /must be a block/);
        });

        test("orders keys, values, and entries by code point", async () => {
            expect(
                await evalSource(`
                        $cfg = { "😀" = 1; "～" = 2; "B" = 3; "a" = 4 }
                        k = keys($cfg)
                        v = values($cfg)
                        e = entries($cfg)
                    `),
            ).toStrictEqual({
                k: ["B", "a", "～", "😀"],
                v: [3, 4, 2, 1],
                e: [
                    ["B", 3],
                    ["a", 4],
                    ["～", 2],
                    ["😀", 1],
                ],
            });
        });
    });

    describe("String helpers", () => {
        test("supports string helpers", async () => {
            expect(
                await evalSource(`
                        a = trim("  hello  ")
                        b = trim("  hello  ", "start")
                        c = trim("  hello  ", "end")
                        d = lower("ABC")
                        e = upper("abc")
                        f = trim("  hello  ", "both")
                        g = lower("HÉLLO")
                        h = upper("héllo")
                        i = lower("Hello World")
                        j = upper("hello world")
                    `),
            ).toStrictEqual({
                a: "hello",
                b: "hello  ",
                c: "  hello",
                d: "abc",
                e: "ABC",
                f: "hello",
                g: "héllo",
                h: "HÉLLO",
                i: "hello world",
                j: "HELLO WORLD",
            });

            await rejectSource('value = trim("x", "all")', /side must be/);
            await rejectSource("value = trim(42)", /must be a string/);
            await rejectSource("value = lower(42)", /must be a string/);
            await rejectSource("value = upper(42)", /must be a string/);
        });

        test("lower and upper use the full Unicode mappings", async () => {
            expect(
                await evalSource(`
                        a = lower("ÉCOLE")
                        b = upper("école")
                        c = upper("straße")
                        d = lower("ΟΔΟΣ ΣΑΣ")
                        e = lower("ISTANBUL")
                        f = lower("İ")
                        g = upper("istanbul ı")
                        h = lower("日本 1")
                    `),
            ).toStrictEqual({
                a: "école",
                b: "ÉCOLE",
                c: "STRASSE",
                d: "οδος σας",
                e: "istanbul",
                f: "i\u0307",
                g: "ISTANBUL I",
                h: "日本 1",
            });
        });

        test("trim uses Unicode White_Space and keeps U+FEFF", async () => {
            expect(
                await evalSource(String.raw`
                        a = trim("\u0085\u0085hello\u0085", "both")
                        b = trim("\u0085hello", "start")
                        c = trim("hello\u0085", "end")
                        d = trim("\uFEFFhello\uFEFF", "both")
                        e = trim(" \u0085\t ", "end")
                        f = trim(" \n ")
                        g = trim(" a  b ", "end")
                    `),
            ).toStrictEqual({
                a: "hello",
                b: "hello",
                c: "hello",
                d: "\uFEFFhello\uFEFF",
                e: "",
                f: "",
                g: " a  b",
            });
        });
    });

    describe("Numeric helpers", () => {
        test("supports numeric helpers and validates their arguments", async () => {
            expect(
                await evalSource(`
                        a = min(3, 1, 2)
                        b = min(3.14, 2.71)
                        c = max(3, 1, 2)
                        d = max(3.14, 2.71)
                        e = clamp(5, 1, 10)
                        f = clamp(0, 1, 10)
                        g = clamp(15, 1, 10)
                        h = clamp(1, 1, 10)
                        i = clamp(10, 1, 10)
                        j = min(3)
                        k = max(3)
                        l = min(3.14)
                        m = max(2.71)
                        n = clamp(-0.5, 0, 1)
                        o = clamp(0.5, 0, 1)
                    `),
            ).toStrictEqual({
                a: 1,
                b: 2.71,
                c: 3,
                d: 3.14,
                e: 5,
                f: 1,
                g: 10,
                h: 1,
                i: 10,
                j: 3,
                k: 3,
                l: 3.14,
                m: 2.71,
                n: 0,
                o: 0.5,
            });

            await rejectSource('value = min("1", 2)', /must be a number/);
            await rejectSource('value = max(1, "2")', /must be a number/);
            await rejectSource('value = clamp("5", 1, 10)', /must be a number/);
            await rejectSource("value = min()", /at least 1/);
            await rejectSource("value = max()", /at least 1/);
            await rejectSource("value = clamp(1, 2)", /expects 3/);
            await rejectSource("value = clamp(5, 10, 1)", /min must be less than or equal to max/);
        });

        test("returns the chosen argument unchanged", async () => {
            expect(
                await evalSource(`
                        a = string(min(1.0, 1))
                        b = string(min(1, 1.0))
                        c = string(max(1, 1.0))
                        d = string(max(1.0, 1))
                        e = string(clamp(5, 1.0, 10))
                        f = string(clamp(25, 1, 10.0))
                        g = string(min(3, 1, 2))
                        h = string(max(1.5, 3))
                    `),
            ).toStrictEqual({
                a: "1.0",
                b: "1",
                c: "1",
                d: "1.0",
                e: "5",
                f: "10.0",
                g: "1",
                h: "3",
            });
        });
    });

    describe("Argument validation", () => {
        test("rejects invalid built-in arity", async () => {
            await rejectSource("value = eq(1)", /expects 2/);
            await rejectSource("value = len()", /expects 1/);
            await rejectSource("value = all()", /at least 1/);
            await rejectSource("value = env()", /expects 1-2/);
            await rejectSource("value = ref()", /expects 1/);
            await rejectSource("value = defined()", /expects 1/);
            await rejectSource('value = trim("a", "b", "c")', /expects 1-2/);
            await rejectSource("value = coalesce()", /at least 1/);
            await rejectSource("value = string(1, 2)", /expects 1/);
            await rejectSource("value = bool()", /expects 1/);
            await rejectSource("value = number(1, 2)", /expects 1/);
            await rejectSource('value = contains("a")', /expects 2/);
            await rejectSource("value = clamp(1)", /expects 3/);
            await rejectSource("value = clamp(1, 2, 3, 4)", /expects 3/);
            await rejectSource('value = env("A", "B", "C")', /expects 1-2/);
        });
    });
});

describe("Built-in directives", () => {
    describe("@import values", () => {
        test("evaluates @import in isolation before merging", async () => {
            const files = {
                "/base.bconf": `
                        $env = "prod"
                        host = (eq($env, "prod") => "example.com" | "localhost")
                        port = 8080
                    `,
            };

            expect(
                await evalSource(
                    `
                            $env = "dev"
                            @import "./base.bconf"
                            port = 9000
                            root_env = $env
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ host: "example.com", port: 9000, root_env: "dev" });
        });

        test("merges @import append assignments without reapplying them", async () => {
            const files = {
                "/base.bconf": `
                        list << 1
                        nested { list << 1 }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./base.bconf"
                            list << 2
                            nested.list << 2
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ list: [1, 2], nested: { list: [1, 2] } });
        });

        test("keeps imported values limited to resolved key-values", async () => {
            const files = {
                "/base.bconf": `
                        $secret = 1
                        nested = { $inner = 2; value = 3 }
                        host = "example.com"
                    `,
            };

            expect(
                await evalSource(
                    `
                            $x = @import "./base.bconf"
                            result = $x
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ result: { nested: { value: 3 }, host: "example.com" } });

            await rejectSource(
                `
                        $x = @import "./base.bconf"
                        leak = $x.$secret
                    `,
                /Undefined variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );

            await rejectSource(
                `
                        $x = @import "./base.bconf"
                        leak = $x.nested.$inner
                    `,
                /Undefined variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("hides variables declared inside an imported block", async () => {
            const files = { "/base.bconf": `cfg { $secret = 1; a = 2 }` };

            expect(
                await evalSource('$c = @import "./base.bconf"\nvalue = $c.cfg.a', {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ value: 2 });

            await rejectSource(
                '$c = @import "./base.bconf"\nvalue = $c.cfg.$secret',
                /Undefined variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("inserts @import output into the current block", async () => {
            const files = {
                "/base.bconf": `host = "example.com"`,
            };

            expect(
                await evalSource(
                    `
                            wrap {
                                @import "./base.bconf"
                                local = 1
                            }
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ wrap: { host: "example.com", local: 1 } });
        });

        test("copies an imported container before writing into it", async () => {
            const files = {
                "/base.bconf": `nested = { value = 1; list = [1, 2] }\nlist = [1, 2]`,
                "/mutator.bconf": `
                        $copy = @import "./base.bconf"
                        $copy.nested.value = 10
                        $copy.list[0] = 10
                        $copy.nested.list << 3
                        ...$copy
                        nested.value = 20
                        list[1] = 20
                        nested.list << 4
                    `,
                "/reader.bconf": `@import "./base.bconf"`,
            };
            const base = { nested: { value: 1, list: [1, 2] }, list: [1, 2] };

            expect(
                await evalSource(
                    `
                            mutated = @import "./mutator.bconf"
                            original = @import "./reader.bconf"
                            later = @import "./base.bconf"
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({
                mutated: { nested: { value: 20, list: [1, 2, 3, 4] }, list: [10, 20] },
                original: base,
                later: base,
            });
        });

        test("gives custom directives their own copy of imported values", async () => {
            const files = { "/base.bconf": "nested = { list = [1] }" };

            expect(
                await evalSource(
                    `
                            @clear { copy = @import "./base.bconf" }
                            original = @import "./base.bconf"
                        `,
                    {
                        filename: "/main.bconf",
                        loadFile: makeLoader(files),
                        directives: {
                            clear: async (args, ctx): Promise<undefined> => {
                                const empty = (node: unknown): void => {
                                    if (typeof node !== "object" || node === null) {
                                        return;
                                    }
                                    Object.values(node).forEach(empty);
                                    if (Array.isArray(node)) {
                                        node.length = 0;
                                    }
                                };
                                empty(await ctx.evaluate(args[0] as Expression));
                            },
                        },
                    },
                ),
            ).toStrictEqual({ original: { nested: { list: [1] } } });
        });

        test.for(["a.$$p", "a.b.$$q", "l[0].$$p"])(
            "hides the private variable at %s in an imported file",
            async (path) => {
                await rejectSource(
                    `$v = @import "./base.bconf"\nvalue = $v.${path}`,
                    /Undefined variable/,
                    {
                        filename: "/main.bconf",
                        loadFile: makeLoader({
                            "/base.bconf": "a = { $$p = 1; b = { $$q = 2 } }; l = [{ $$p = 1 }]",
                        }),
                    },
                );
            },
        );

        test("copies a rest binding before writing into it", async () => {
            const files = {
                "/base.bconf": `list = [1, 2]\nnested = { list = [1] }`,
                "/rest.bconf": `
                        @import "./base.bconf" { list; ...$rest }
                        $rest.nested.list[0] = 9
                        restNested = $rest.nested
                    `,
            };

            expect(
                await evalSource(
                    `
                            mutated = @import "./rest.bconf"
                            original = @import "./base.bconf"
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({
                mutated: { list: [1, 2], restNested: { list: [9] } },
                original: { list: [1, 2], nested: { list: [1] } },
            });
        });

        test("copies an exported block before writing into it", async () => {
            const files = {
                "/config.bconf": `
                        $exported = { shown = 2 }
                        @export { $exported }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf"
                            before = $exported.shown
                            $exported.shown = 3
                            changed = $exported.shown
                            @import "./config.bconf"
                            fresh = $exported.shown
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ before: 2, changed: 3, fresh: 2 });
        });
    });

    describe("@import", () => {
        test("imports exported variables", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        $port = 8080
                        @export { $host; $port }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf"
                            server.host = $host
                            server.port = $port
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ server: { host: "localhost", port: 8080 } });
        });

        test("rejects aliased selections", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        $port = 8080
                        @export { $host; $port }
                    `,
            };

            await rejectSource(
                `
                    @import "./config.bconf" { $server_host = $host }
                `,
                /a selected key must be a single name without a value/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("selects a quoted key with an embedded value", async () => {
            const files = { "/config.bconf": `a = 1\nb = 2` };

            expect(
                await evalSource('$key = "b"\n@import "./config.bconf" { "${$key}" }', {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ b: 2 });

            await rejectSource(
                '$key = ""\n@import "./config.bconf" { "${$key}" }',
                /cannot resolve to an empty string/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test.each(["a.b", "a[0]"])("rejects the selected key %s", async (selection) => {
            await rejectSource(
                `@import "./config.bconf" { ${selection} }`,
                /a selected key must be a single name/,
                {
                    filename: "/main.bconf",
                    loadFile: makeLoader({ "/config.bconf": "a = { b = 1 }\nc = 2" }),
                },
            );
        });

        test("selects the same item twice without error", async () => {
            const files = {
                "/config.bconf": `
                        host = "localhost"
                        $$K = "constant"
                        $env = "prod"
                        @export { $$K; $env }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf" { host; host; $$K; $$K; $env; $env }
                            value = $$K
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ host: "localhost", value: "constant" });
        });

        test("selects values and exported variables by name", async () => {
            const files = {
                "/config.bconf": `
                        host = "localhost"
                        port = 8080
                        $env = "prod"
                        $secret = "hidden"
                        @export { $env; $secret }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf" { host; $env }
                            result = $env
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ host: "localhost", result: "prod" });
        });

        test("captures unselected values and variables in a rest binding", async () => {
            const files = {
                "/base.bconf": `
                        host = "localhost"
                        port = 8080
                        $debug = true
                        $level = "info"
                        @export { $debug; $level }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./base.bconf" { host; $level; ...$rest }
                            ...$rest
                            debug = $rest.$debug
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ host: "localhost", port: 8080, debug: true });
        });

        test("keeps both channels on a rest binding in value form", async () => {
            const files = {
                "/base.bconf": `
                        host = "localhost"
                        port = 8080
                        $debug = true
                        $level = "info"
                        @export { $debug; $level }
                    `,
            };

            expect(
                await evalSource(
                    `
                            $cfg = @import "./base.bconf" { host; $level; ...$rest }
                            ...$cfg.$rest
                            debug = $cfg.$rest.$debug
                            level = $cfg.$level
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ port: 8080, debug: true, level: "info" });
        });

        test("imports nothing for an empty selection", async () => {
            let calls = 0;
            const files = {
                "/config.bconf": `
                        host = "localhost"
                        value = count()
                        $env = "prod"
                        @export { $env }
                    `,
            };
            const opts: EvaluatorOpts = {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
                modifiers: {
                    count: (): number => {
                        calls += 1;
                        return calls;
                    },
                },
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf" { }
                            result = 1
                        `,
                    opts,
                ),
            ).toStrictEqual({ result: 1 });
            expect(calls).toBe(1);

            await rejectSource(
                `
                    @import "./config.bconf" { }
                    result = $env
                `,
                /Undefined variable/,
                opts,
            );
        });

        test("rejects invalid rest bindings", async () => {
            const files = {
                "/config.bconf": `host = "localhost"`,
            };

            await rejectSource('@import "./config.bconf" { ...host }', /identifier `host`/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });
            await rejectSource('@import "./config.bconf" { ...$rest[0] }', /rest binding/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });
            await rejectSource('@import "./config.bconf" { ...$rest; host }', /rest binding/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });
        });

        test("supports @import as a value with variable access", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            expect(
                await evalSource(
                    `
                            $cfg = @import "./config.bconf"
                            result = $cfg.$host
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ result: "localhost" });
        });

        test("rejects assignments in @import selections", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            await rejectSource(
                `
                    @import "./config.bconf" { ignored = "value"; $host }
                `,
                /a selected key must be a single name without a value/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("writes through imported variable keys", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        $port = 8080
                        @export { $host; $port }
                    `,
            };

            expect(
                await evalSource(
                    `
                            $cfg = @import "./config.bconf"
                            $cfg.$host = "example.com"
                            host = $cfg.$host
                            port = $cfg.$port
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ host: "example.com", port: 8080 });

            await rejectSource(
                `
                        $cfg = @import "./config.bconf"
                        $cfg.$new = 1
                    `,
                /Undefined variable/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("allows imported variables to be reassigned", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf"
                            $host = "example.com"
                            result = $host
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ result: "example.com" });
        });

        test("reports missing imports", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            await rejectSource(`@import "./config.bconf" { $missing }`, /not exported/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });

            await rejectSource(`@import "./config.bconf" { missing }`, /Undefined key `missing`/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });

            await rejectSource('@import "./missing.bconf"', /Missing test file/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });
        });

        test("keeps selected values in selection order", async () => {
            const result = await evalSource('@import "./config.bconf" { b; a }', {
                filename: "/main.bconf",
                loadFile: makeLoader({ "/config.bconf": "a = 1\nb = 2" }),
            });

            expect(Object.keys(result as Record<string, number>)).toStrictEqual(["b", "a"]);
        });
        test("rejects invalid @import arguments", async () => {
            const files = {
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            await rejectSource("@import", /expects 1-2/);
            await rejectSource('@import "a" "b" "c"', /expects 1-2/);
            await rejectSource("@import 1", /must be a string path/);
            await rejectSource('@import "./config.bconf" 1', /must be a block/, {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            });
        });

        test("imports constants as constants", async () => {
            const files = {
                "/config.bconf": `
                        $$HOST = "constant"
                        @export { $$HOST }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf"
                            value = $$HOST
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ value: "constant" });

            await rejectSource(
                `
                        @import "./config.bconf"
                        $$HOST = "changed"
                    `,
                /Cannot modify constant/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );
        });

        test("rejects merging a constant into a block that already declares it", async () => {
            const files = {
                "/config.bconf": `
                        $$K = 1
                        @export { $$K }
                    `,
            };

            await rejectSource(
                `
                        @import "./config.bconf"
                        @import "./config.bconf"
                    `,
                /Cannot modify constant/,
                { filename: "/main.bconf", loadFile: makeLoader(files) },
            );

            expect(
                await evalSource(
                    `
                            one { @import "./config.bconf"; k = $$K }
                            two { @import "./config.bconf"; k = $$K }
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ one: { k: 1 }, two: { k: 1 } });
        });
    });

    describe("@export", () => {
        test("exports standalone variables from the calling scope", async () => {
            const files = {
                "/config.bconf": `
                        $host = "outer"
                        @export { $host }
                        wrap {
                            $inner = 2
                            @export { $inner }
                        }
                    `,
            };

            expect(
                await evalSource(
                    `
                            @import "./config.bconf"
                            host = $host
                            inner = $inner
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ wrap: {}, host: "outer", inner: 2 });
        });

        test("a standalone variable never refers to one declared in the export block", async () => {
            await rejectSource("@export { $a = 1; $a }", /Undefined variable/);

            const files = { "/config.bconf": `$a = 5\n@export { $a = 1; $a }` };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $a`, {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ value: 5 });
        });

        test("rejects a standalone variable with a path", async () => {
            const error = await getRejection(evalSource("@export { $cfg.host }"));

            expect(error.code).toBe("eval.invalid-argument");
        });

        test.each([
            ["$n = 1", 1],
            ["$n << 1", [1]],
            ["$n.key = 1", { key: 1 }],
            ["$n { key = 1 }", { key: 1 }],
            ["$n ?= 1", 1],
        ])("accepts the assignment %s", async (item, expected) => {
            const files = { "/config.bconf": `@export { ${item} }` };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $n`, {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ value: expected });
        });

        test("keeps variables declared in the export block private", async () => {
            await rejectSource("@export { $n = 1 }\nvalue = $n", /Undefined variable/);
        });

        test("lets later items read variables declared earlier", async () => {
            const files = { "/config.bconf": `@export { $n = 1; $m = $n }` };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $m`, {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ value: 1 });
        });

        test("captures each value when its item is evaluated", async () => {
            const files = { "/config.bconf": `@export { $n = 1; $m = $n; $n = 2 }` };

            expect(
                await evalSource(`@import "./config.bconf"\nn = $n\nm = $m`, {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ n: 2, m: 1 });
        });

        test("does not conflict with a constant of the same name in the calling scope", async () => {
            const files = { "/config.bconf": `$$K = 1\n@export { $$K = 2 }\nroot = $$K` };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $$K`, {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ root: 1, value: 2 });
        });

        test.each([
            ["@export { $n = 1 }\n@export { $n = 2 }"],
            ["$n = 1\n@export { $n }\n$n = 2\n@export { $n }"],
        ])("replaces an earlier export: %s", async (source) => {
            const files = { "/config.bconf": source };

            expect(
                await evalSource(`@import "./config.bconf"\nvalue = $n`, {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).toStrictEqual({ value: 2 });
        });

        test.each(["@export { $$K = 1; $$K = 2 }", "@export { $$K = 1 }\n@export { $$K = 2 }"])(
            "rejects exporting a constant twice: %s",
            async (source) => {
                const error = await getRejection(evalSource(source));

                expect(error.code).toBe("eval.constant-assignment");
            },
        );

        test.each(["key = 1", "...$rest", '@import "./other.bconf"'])(
            "rejects the item %s",
            async (item) => {
                const error = await getRejection(evalSource(`@export { ${item} }`));

                expect(error.code).toBe("eval.invalid-argument");
            },
        );

        test("locates invalid items at the item", async () => {
            const simple = await getRejection(evalSource("@export { key = 1 }"));
            expect(simple.loc?.offset).toBe(10);

            const complex = await getRejection(evalSource("@export { ...$rest }"));
            expect(complex.loc?.offset).toBe(10);
        });

        test("rejects invalid @export arguments", async () => {
            await rejectSource("@export", /expects 1 argument/);
            await rejectSource("@export 1", /must be a block/);
            await rejectSource('@export "value"', /must be a block/);
        });
    });

    describe("File loading", () => {
        test("throws when file access is disabled", async () => {
            await expect(evalSource('@import "./base.bconf"', { loadFile: null })).rejects.toThrow(
                /No file loader/,
            );
        });

        test("uses the default loader when no loader is provided", async () => {
            await expect(
                evalSource('@import "./base.bconf"', { filename: "/does-not-exist/main.bconf" }),
            ).rejects.toThrow(/Failed to load/);
        });

        test("detects a file that imports the root document", async () => {
            const files = {
                "/main.bconf": `@import "./other.bconf"`,
                "/other.bconf": `@import "./main.bconf"`,
            };

            await expect(
                evalSource(files["/main.bconf"] ?? "", {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                }),
            ).rejects.toThrow(/Circular file evaluation/);
        });

        test("resolves dynamic file directive paths", async () => {
            const files = {
                "/base.bconf": `host = "example.com"`,
                "/config.bconf": `
                        $host = "localhost"
                        @export { $host }
                    `,
            };

            expect(
                await evalSource(
                    `
                            $base_path = "./base.bconf"
                            $config_path = "./config.bconf"
                            @import $base_path
                            @import $config_path
                            result = $host
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                ),
            ).toStrictEqual({ host: "example.com", result: "localhost" });
        });

        test("reports a missing imported file", async () => {
            await rejectSource('@import "./missing.bconf"', /Missing test file/, {
                filename: "/main.bconf",
                loadFile: makeLoader({}),
            });
        });

        test("only allows paths and file:, http: and https: URLs in @import", async () => {
            const rejected = [
                "ftp://x/y",
                "data:text/plain,x",
                "blob:https://x/y",
                "//host/x",
                "\\\\server\\share",
                "file://host/x",
            ];
            const accepted = [
                "./a.bconf",
                "a.bconf",
                "/etc/a.bconf",
                "C:\\a.bconf",
                "C:/a.bconf",
                "file:///etc/a.bconf",
                "./a:b.bconf",
            ];

            for (const specifier of rejected) {
                const calls: string[] = [];
                // oxlint-disable-next-line no-await-in-loop -- each case is checked in turn
                const error = await getRejection(
                    evalSource(`@import ${JSON.stringify(specifier)}`, {
                        filename: "/main.bconf",
                        loadFile: (path) => {
                            calls.push(path);
                            return { id: path, source: "a = 1" };
                        },
                    }),
                );

                expect(error.code).toBe("eval.invalid-import");
                expect(error.reason).toBe(
                    `Cannot import ${quoteLiteral(specifier)}: only paths and file:, http: and https: URLs can be imported`,
                );
                expect(calls).toStrictEqual([]);
            }

            for (const specifier of accepted) {
                const calls: string[] = [];
                // oxlint-disable-next-line no-await-in-loop -- each case is checked in turn
                const value = await evalSource(`@import ${JSON.stringify(specifier)}`, {
                    filename: "/main.bconf",
                    loadFile: (path) => {
                        calls.push(path);
                        return { id: path, source: "a = 1" };
                    },
                });

                expect(value).toStrictEqual({ a: 1 });
                expect(calls).toStrictEqual([specifier]);
            }
        });

        test.each([
            ["/app/main.bconf", "https://example.com/app.bconf", "https://example.com/app.bconf"],
            ["/app/main.bconf", " HTTP://Example.com/a b.bconf", "http://example.com/a%20b.bconf"],
            [undefined, "https://example.com/app.bconf", "https://example.com/app.bconf"],
            [
                "https://example.com/config/main.bconf",
                "./b.bconf",
                "https://example.com/config/b.bconf",
            ],
            ["https://example.com/config/main.bconf", "../b.bconf", "https://example.com/b.bconf"],
            ["https://example.com/config/main.bconf", "/b.bconf", "https://example.com/b.bconf"],
            [
                "https://example.com/config/main.bconf",
                "b.bconf?v=1",
                "https://example.com/config/b.bconf?v=1",
            ],
            [
                "https://example.com/main.bconf",
                "//example.org/b.bconf",
                "https://example.org/b.bconf",
            ],
            [
                "https://example.com/main.bconf",
                "http://example.org/b.bconf",
                "http://example.org/b.bconf",
            ],
        ])("in %s, @import %j loads %s", async (filename, path, expected) => {
            const calls: [string, string | undefined][] = [];

            const value = await evalSource(`@import ${JSON.stringify(path)}`, {
                ...(filename === undefined ? {} : { filename }),
                loadFile: (specifier, from) => {
                    calls.push([specifier, from]);
                    return { id: specifier, source: "a = 1" };
                },
            });

            expect(value).toStrictEqual({ a: 1 });
            expect(calls).toStrictEqual([[expected, filename]]);
        });

        test.each(["file:///etc/a.bconf", " FILE:/etc/a.bconf", "C:/a.bconf"])(
            "a remote file cannot import %j",
            async (path) => {
                const calls: string[] = [];

                const error = await getRejection(
                    evalSource('@import "https://example.com/main.bconf"', {
                        filename: "/main.bconf",
                        loadFile: (specifier) => {
                            calls.push(specifier);
                            return { id: specifier, source: `@import ${JSON.stringify(path)}` };
                        },
                    }),
                );

                expect(error.code).toBe("eval.invalid-import");
                expect(error.reason).toBe(
                    `Cannot import ${quoteLiteral(path)}: a remote file cannot import local files`,
                );
                expect(error.filename).toBe("https://example.com/main.bconf");
                expect(calls).toStrictEqual(["https://example.com/main.bconf"]);
            },
        );
    });
});

describe("Evaluation error details", () => {
    test("unknown modifiers carry code, location, and filename", async () => {
        const error = await getRejection(evalSource("value = nope(1)", { filename: "main.bconf" }));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.unknown-modifier");
        expect(error.filename).toBe("main.bconf");
        expect(error.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test("index out-of-bounds errors include the index and length", async () => {
        const error = await getRejection(evalSource("$arr = [1, 2]\nvalue = $arr[5]"));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.undefined-key");
        expect(error.reason).toBe("Array index 5 is out of bounds for an array of length 2");
    });

    test("wraps unexpected modifier throws and keeps the cause", async () => {
        const error = await getRejection(
            evalSource("value = boom()", {
                modifiers: {
                    boom() {
                        throw new Error("kaboom");
                    },
                },
            }),
        );
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.function-failed");
        const cause = error.cause;
        expect(cause).toBeInstanceOf(Error);
        expect((cause as Error).message).toBe("kaboom");
        expect(error.message).toMatch(/Modifier `boom` threw during evaluation/);
    });

    test("does not wrap errors raised through ctx.fail", async () => {
        const error = await getRejection(
            evalSource("value = fail()", {
                modifiers: {
                    fail(_args, ctx) {
                        return ctx.fail("custom failure");
                    },
                },
            }),
        );
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.custom");
        expect(error.message).toMatch(/custom failure/);
    });

    test("wraps file loader failures and keeps the cause", async () => {
        const error = await getRejection(
            evalSource('@import "missing.bconf"', {
                filename: "/main.bconf",
                loadFile() {
                    throw new Error("disk failure");
                },
            }),
        );
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.file-load-failed");
        expect(error.filename).toBe("/main.bconf");
        const cause = error.cause;
        expect(cause).toBeInstanceOf(Error);
        expect((cause as Error).message).toBe("disk failure");
    });

    test("reports circular file evaluation with a chain", async () => {
        const files = {
            "/a.bconf": '@import "/b.bconf"',
            "/b.bconf": '@import "/a.bconf"',
        };

        const error = await getRejection(
            evalSource('@import "/a.bconf"', {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            }),
        );
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.circular-file");
        expect(error.message).toMatch(/a\.bconf.*b\.bconf.*a\.bconf/);
    });

    test("ctx.fail accepts a plain message", async () => {
        const error = await getRejection(
            evalSource("value = fail()", {
                modifiers: {
                    fail(_args, ctx) {
                        return ctx.fail("custom failure");
                    },
                },
            }),
        );
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.custom");
        expect(error.message).toMatch(/custom failure/);
    });

    test("a thrown BconfError passes through and gets the filename", async () => {
        const original = new BconfError("eval.custom", "original failure", {
            loc: { offset: 0, row: 1, col: 1 },
        });

        const error = await getRejection(
            evalSource("value = fail()", {
                filename: "main.bconf",
                modifiers: {
                    fail() {
                        throw original;
                    },
                },
            }),
        );
        expect(error).toBeDefined();
        expect(error).toBe(original);
        expect(error.filename).toBe("main.bconf");
        expect(error.message).toMatch(/original failure at main\.bconf:1:1/);
    });
});
