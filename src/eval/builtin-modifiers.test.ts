import { describe, expect, test } from "vitest";
import { BconfError } from "../diagnostics/index.js";
import { evalSource, getRejection, rejectSource } from "../../test/helpers.ts";

describe("Built-in modifiers", () => {
    describe("ref() and defined()", () => {
        test("ref and defined support paths, null, and deep copies", async () => {
            expect(
                await evalSource(`
                        server.port = 8080
                        server.timeout = null
                        hosts = ["old"]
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
        });

        test("rejects missing paths and invalid key paths", async () => {
            await rejectSource('value = ref("missing.path")', /Undefined key/);
            await rejectSource('value = defined("a..b")', /Invalid key path/);
        });

        test.each([" a", "a ", "a\n", "a // x", "// x\na"])(
            "ref and defined reject %j outside a key path",
            async (path) => {
                const literal = JSON.stringify(path);
                await rejectSource(`value = ref(${literal})`, /Invalid key path/);
                await rejectSource(`value = defined(${literal})`, /Invalid key path/);
            },
        );

        test("evaluates embedded values in a path in the root scope", async () => {
            expect(
                await evalSource(String.raw`
                        $name = "WEB"
                        web_1.port = 1
                        inner = {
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
                        block = {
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
    });

    describe("env()", () => {
        test("reads environment values and uses fallback only when unset", async () => {
            expect(
                await evalSource(`value = env("APP_ENV")`, {
                    env: { APP_ENV: "prod" },
                }),
            ).toStrictEqual({ value: "prod" });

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

        test.each(["toString", "constructor", "__proto__"])(
            "rejects non-own environment property %j",
            async (name) => {
                const error = await getRejection(evalSource(`value = env("${name}")`, { env: {} }));

                expect(error.code).toBe("eval.missing-env");
                expect(error.reason).toBe(`Environment variable \`${name}\` is not set`);
            },
        );

        test("reads an own __proto__ environment variable", async () => {
            const own = await evalSource(`value = env("__proto__")`, {
                env: JSON.parse(String.raw`{"__proto__":"own"}`) as Record<string, string>,
            });
            expect(own).toStrictEqual({ value: "own" });
        });

        test("rejects a missing environment variable and invalid arguments", async () => {
            await expect(evalSource(`value = env("MISSING")`, { env: {} })).rejects.toBeInstanceOf(
                BconfError,
            );
            await rejectSource('value = env(42, "x")', /must be a string/);
            await rejectSource('value = env("APP_ENV", 1)', /must be a string/, {
                env: { APP_ENV: "prod" },
            });
            await rejectSource('value = env("APP_ENV", "fallback", "extra")', /expects 1-2/, {
                env: { APP_ENV: "prod" },
            });
        });
    });

    describe("string()", () => {
        test("converts primitive values to strings", async () => {
            expect(
                await evalSource(`
                        a = string(42)
                        b = string(-1.5)
                        c = string(1.0)
                        d = string(true)
                        e = string(null)
                    `),
            ).toStrictEqual({
                a: "42",
                b: "-1.5",
                c: "1.0",
                d: "true",
                e: "null",
            });
        });

        test("formats floats with a decimal point", async () => {
            expect(
                await evalSource(`
                        a = string(0.0)
                        b = string(-0.0)
                        c = string(1e3)
                    `),
            ).toStrictEqual({
                a: "0.0",
                b: "0.0",
                c: "1000.0",
            });
        });

        test("rejects values that cannot be converted to a string", async () => {
            await rejectSource("value = string({})", /Cannot convert .* to a string/);
            await rejectSource("value = string([1])", /Cannot convert .* to a string/);
        });

        test("keeps strings unchanged", async () => {
            expect(await evalSource('value = string("hello")')).toStrictEqual({ value: "hello" });
        });
    });

    describe("number()", () => {
        test("converts booleans, numbers, and numeric strings", async () => {
            expect(
                await evalSource(`
                        a = number(true)
                        b = number(false)
                        c = number(42)
                        d = number("3.14")
                        e = number("1_000")
                        f = number("2e2")
                    `),
            ).toStrictEqual({
                a: 1,
                b: 0,
                c: 42,
                d: 3.14,
                e: 1000,
                f: 200,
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
                        h = number("1e-07")
                        i = string(number("5"))
                        j = string(number("5.0"))
                    `),
            ).toStrictEqual({
                a: 1,
                b: 100,
                c: 0.0012,
                d: 1_000_000,
                e: 5_349.123_456,
                f: true,
                g: true,
                h: 1e-7,
                i: "5",
                j: "5.0",
            });
        });

        test("reads large integer strings as big integers", async () => {
            expect(await evalSource('a = number("9223372036854775807")')).toStrictEqual({
                a: 9223372036854775807n,
            });
        });

        test("rejects invalid and out-of-range number conversions", async () => {
            await rejectSource('value = number("12px")', /Cannot convert string .* to a number/);
            await rejectSource('value = number("1__0")', /Cannot convert string .* to a number/);
            await rejectSource("value = number(null)", /Cannot convert null to a number/);
            await rejectSource('value = number("-9223372036854775809")', /Cannot convert string/);
        });

        test.each(["07", "1.", ".1", "4e", "4e1.2", "_1", "1_", "1__0", "NaN", "Infinity"])(
            "rejects malformed numeric string %j",
            async (source) => {
                await rejectSource(
                    `value = number("${source}")`,
                    /Cannot convert string .* to a number/,
                );
            },
        );
    });

    describe("int()", () => {
        test("truncates floats toward zero and parses integer strings", async () => {
            expect(
                await evalSource(`
                        a = int(3.9)
                        b = int(-3.9)
                        c = int("19")
                        d = int(2.9e1)
                    `),
            ).toStrictEqual({
                a: 3,
                b: -3,
                c: 19,
                d: 29,
            });
        });

        test("converts integers that a number cannot hold", async () => {
            expect(
                await evalSource(`
                        a = int("-9007199254740993")
                        b = int(1e18)
                        c = int(9223372036854775807)
                    `),
            ).toStrictEqual({
                a: -9007199254740993n,
                b: 1000000000000000000n,
                c: 9223372036854775807n,
            });
        });

        test("rejects invalid and out-of-range integer conversions", async () => {
            await rejectSource('value = int("4.")', /Cannot convert string .* to an integer/);
            await rejectSource('value = int("3.14")', /Cannot convert string .* to an integer/);
            await rejectSource('value = int("3.0")', /Cannot convert string .* to an integer/);
            await rejectSource('value = int("1e3")', /Cannot convert string .* to an integer/);
            await rejectSource("value = int(null)", /Cannot convert null to an integer/);
            await rejectSource("value = int(1e300)", /Cannot convert float .* to an integer/);
            await rejectSource("value = int(9223372036854775808.0)", /Cannot convert float/);
            await rejectSource('value = int("9223372036854775808")', /Cannot convert string/);
        });

        test("converts booleans to integers", async () => {
            expect(await evalSource("a = int(true)\nb = int(false)")).toStrictEqual({
                a: 1,
                b: 0,
            });
        });
    });

    describe("float()", () => {
        test("converts numbers, booleans, and numeric strings to floats", async () => {
            expect(
                await evalSource(`
                        a = float(5)
                        b = float("3.14")
                        c = float("+2e2")
                        d = string(float("5"))
                        e = float(true)
                        f = float(false)
                    `),
            ).toStrictEqual({
                a: 5,
                b: 3.14,
                c: 200,
                d: "5.0",
                e: 1,
                f: 0,
            });
        });

        test("converts large integers and strings to floats", async () => {
            expect(
                await evalSource(`
                        a = float(9223372036854775807)
                        b = float("99999999999999999999")
                    `),
            ).toStrictEqual({
                a: 2 ** 63,
                b: 1e20,
            });
        });

        test("rejects invalid and out-of-range float conversions", async () => {
            await rejectSource('value = float("_1")', /Cannot convert string .* to a float/);
            await rejectSource("value = float(null)", /Cannot convert null to a float/);
            await rejectSource('value = float("1e400")', /Cannot convert string/);
        });
    });

    describe("bool()", () => {
        test("converts strings, numbers, and null to booleans", async () => {
            expect(
                await evalSource(`
                        a = bool("true")
                        b = bool("false")
                        c = bool(0)
                        d = bool(-1)
                        e = bool(null)
                    `),
            ).toStrictEqual({
                a: true,
                b: false,
                c: false,
                d: true,
                e: false,
            });
        });

        test.each(["", "x", "True", "false ", "yes"])("rejects the string %j", async (value) => {
            const error = await getRejection(evalSource(`value = bool(${JSON.stringify(value)})`));

            expect(error.code).toBe("eval.invalid-argument");
            expect(error.reason).toMatch(/Cannot convert string .* to a boolean/);
        });

        test("treats zero and negative zero floats as false", async () => {
            expect(
                await evalSource(`
                        a = bool(0.0)
                        b = bool(-0.0)
                        c = bool(2.5)
                    `),
            ).toStrictEqual({
                a: false,
                b: false,
                c: true,
            });
        });

        test("treats large integers as true", async () => {
            expect(await evalSource("a = bool(9223372036854775807)")).toStrictEqual({ a: true });
        });

        test("rejects values that cannot be converted to a boolean", async () => {
            await rejectSource("value = bool({})", /Cannot convert .* to a boolean/);
        });

        test("keeps booleans unchanged", async () => {
            expect(await evalSource("a = bool(true)\nb = bool(false)")).toStrictEqual({
                a: true,
                b: false,
            });
        });
    });

    describe("eq()", () => {
        test("compares numbers by value and everything else by type", async () => {
            expect(
                await evalSource(`
                        a = eq("x", "x")
                        b = eq(1, 1.0)
                        c = eq(1, "1")
                        d = eq(null, null)
                        e = eq({}, {})
                        f = eq([1], [1])
                        g = eq(-0.0, 0.0)
                        h = eq(0, false)
                    `),
            ).toStrictEqual({
                a: true,
                b: true,
                c: false,
                d: true,
                e: false,
                f: false,
                g: true,
                h: false,
            });
        });

        test("compares converted numbers by value", async () => {
            expect(
                await evalSource(`
                        a = eq(float(5), 5)
                        b = eq(number("3.14"), 3.14)
                    `),
            ).toStrictEqual({
                a: true,
                b: true,
            });
        });

        test.each([
            ["eq(true, true)", true],
            ["eq(true, false)", false],
            ['eq("a", "b")', false],
            ["eq(1, 2)", false],
        ])("%s is %j", async (expression, expected) => {
            expect(await evalSource(`value = ${expression}`)).toStrictEqual({ value: expected });
        });

        test("a block or array is not equal to itself", async () => {
            expect(
                await evalSource(`
                        $cfg = { a = 1 }
                        $list = [1]
                        a = eq($cfg, $cfg)
                        b = eq($list, $list)
                    `),
            ).toStrictEqual({ a: false, b: false });
        });
    });

    describe("lt() and gt()", () => {
        test("compares numbers in order", async () => {
            expect(
                await evalSource(`
                        a = lt(1, 2)
                        b = gt(2, 1)
                        c = lt(1.5, 2.5)
                        d = gt(2.5, 1.5)
                    `),
            ).toStrictEqual({
                a: true,
                b: true,
                c: true,
                d: true,
            });
        });

        test("rejects non-number operands", async () => {
            await rejectSource('value = lt("1", 2)', /must be a number/);
            await rejectSource('value = gt(1, "2")', /must be a number/);
        });

        test.each(["lt(2, 2)", "lt(3, 2)", "gt(2, 2)", "gt(1, 2)"])("%s is false", async (call) => {
            expect(await evalSource(`value = ${call}`)).toStrictEqual({ value: false });
        });
    });

    describe("not()", () => {
        test("negates booleans", async () => {
            expect(
                await evalSource(`
                        a = not(false)
                        b = not(true)
                    `),
            ).toStrictEqual({
                a: true,
                b: false,
            });
        });

        test("rejects non-boolean operands", async () => {
            await rejectSource("value = not(1)", /must be a boolean/);
        });
    });

    describe("all() and some()", () => {
        test("evaluates boolean arguments", async () => {
            expect(
                await evalSource(`
                        $flags = [true, true]
                        a = all(...$flags, true)
                        b = some(...[false, false], true)
                        c = all(true, false)
                        d = some(false, false)
                    `),
            ).toStrictEqual({
                a: true,
                b: true,
                c: false,
                d: false,
            });
        });

        test("rejects non-boolean operands", async () => {
            await rejectSource("value = all(true, 1)", /must be a boolean/);
            await rejectSource("value = some(false, 0)", /must be a boolean/);
            await rejectSource("value = all(false, 1)", /must be a boolean/);
            await rejectSource("value = some(true, 0)", /must be a boolean/);
        });
    });

    describe("coalesce()", () => {
        test("returns the first non-null value", async () => {
            expect(
                await evalSource(`
                        a = coalesce(null, null, "x")
                        b = coalesce({ a = 1 }, "x")
                        c = coalesce([1], "x")
                    `),
            ).toStrictEqual({
                a: "x",
                b: { a: 1 },
                c: [1],
            });
        });

        test("rejects when every argument is null", async () => {
            await rejectSource("value = coalesce(null, null)", /non-null/);
        });

        test.each([
            ["coalesce(false, 1)", false],
            ["coalesce(0, 1)", 0],
            ['coalesce("", 1)', ""],
        ])("keeps the falsy value of %s", async (expression, expected) => {
            expect(await evalSource(`value = ${expression}`)).toStrictEqual({ value: expected });
        });
    });

    describe("contains()", () => {
        test("finds values in strings and arrays", async () => {
            expect(
                await evalSource(`
                        a = contains("hello world", "world")
                        b = contains([1, 2, 3], 2)
                        c = contains([1, 2], {})
                        d = contains([1, "x"], null)
                        e = contains("", "")
                        f = contains("abc", "")
                        g = contains([], 1)
                        h = contains([null], null)
                        i = contains(["a"], "a")
                        j = contains([1.0, 2.0], 1)
                    `),
            ).toStrictEqual({
                a: true,
                b: true,
                c: false,
                d: false,
                e: true,
                f: true,
                g: false,
                h: true,
                i: true,
                j: true,
            });
        });

        test("rejects non-string and non-array operands", async () => {
            await rejectSource('value = contains("hello", 1)', /must be a string/);
            await rejectSource('value = contains(42, "x")', /must be a string or array/);
        });

        test("returns false for missing values and containers", async () => {
            expect(
                await evalSource('a = contains("hello", "xyz")\nb = contains([1, 2], 4)'),
            ).toStrictEqual({ a: false, b: false });

            expect(
                await evalSource("$cfg = { a = 1 }\nvalue = contains([$cfg], $cfg)"),
            ).toStrictEqual({ value: false });
        });
    });

    describe("len()", () => {
        test("counts string code points and array items", async () => {
            expect(
                await evalSource(`
                        a = len("hello")
                        b = len("😀")
                        c = len([])
                        d = len("")
                        e = len("a😀b👍🏽")
                    `),
            ).toStrictEqual({
                a: 5,
                b: 1,
                c: 0,
                d: 0,
                e: 5,
            });
        });

        test("rejects invalid len arguments", async () => {
            await rejectSource('value = len("x", "y")', /expects 1/);
            await rejectSource("value = len({})", /must be a string or array/);
        });

        test("counts items in a non-empty array", async () => {
            expect(await evalSource("value = len([1, 2, 3])")).toStrictEqual({ value: 3 });
        });
    });

    describe("keys(), values() and entries()", () => {
        test("returns keys, values, and entries with copied values", async () => {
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
            });
        });

        test("orders keys, values, and entries by code point", async () => {
            expect(
                await evalSource(`
                        $cfg = { "😀" = 1; "～" = 2; "B" = 3; "a" = 4 }
                        a = keys($cfg)
                        b = values($cfg)
                        c = entries($cfg)
                    `),
            ).toStrictEqual({
                a: ["B", "a", "～", "😀"],
                b: [3, 4, 2, 1],
                c: [
                    ["B", 3],
                    ["a", 4],
                    ["～", 2],
                    ["😀", 1],
                ],
            });
        });

        test("rejects non-block arguments", async () => {
            await rejectSource("value = keys([1])", /must be a block/);
            await rejectSource("value = values([1])", /must be a block/);
            await rejectSource("value = entries([1])", /must be a block/);
        });

        test("sorts a key before its extensions", async () => {
            expect(await evalSource("value = keys({ ab = 1; a = 2; abc = 3 })")).toStrictEqual({
                value: ["a", "ab", "abc"],
            });
        });
    });

    describe("trim(), lower() and upper()", () => {
        test("trims whitespace from either or both sides", async () => {
            expect(
                await evalSource(`
                        a = trim("  hello  ")
                        b = trim("  hello  ", "start")
                        c = trim("  hello  ", "end")
                        d = trim("  hello  ", "both")
                    `),
            ).toStrictEqual({
                a: "hello",
                b: "hello  ",
                c: "  hello",
                d: "hello",
            });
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

        test("rejects invalid string helper arguments", async () => {
            await rejectSource('value = trim("x", "all")', /side must be/);
            await rejectSource("value = trim(42)", /must be a string/);
            await rejectSource("value = lower(42)", /must be a string/);
            await rejectSource("value = upper(42)", /must be a string/);
        });
    });

    describe("min() and max()", () => {
        test("returns the smallest and largest argument", async () => {
            expect(
                await evalSource(`
                        a = min(3, 1, 2)
                        b = min(3.14, 2.71)
                        c = max(3, 1, 2)
                        d = max(3.14, 2.71)
                        e = min(3)
                        f = max(3)
                        g = min(3.14)
                        h = max(2.71)
                    `),
            ).toStrictEqual({
                a: 1,
                b: 2.71,
                c: 3,
                d: 3.14,
                e: 3,
                f: 3,
                g: 3.14,
                h: 2.71,
            });
        });

        test("returns the chosen argument unchanged", async () => {
            expect(
                await evalSource(`
                        a = string(min(1.0, 1))
                        b = string(min(1, 1.0))
                        c = string(max(1, 1.0))
                        d = string(max(1.0, 1))
                        e = string(max(1.5, 3))
                    `),
            ).toStrictEqual({
                a: "1.0",
                b: "1",
                c: "1",
                d: "1.0",
                e: "3",
            });
        });

        test("rejects invalid min and max arguments", async () => {
            await rejectSource('value = min("1", 2)', /must be a number/);
            await rejectSource('value = max(1, "2")', /must be a number/);
            await rejectSource("value = min()", /at least 1/);
            await rejectSource("value = max()", /at least 1/);
        });
    });

    describe("clamp()", () => {
        test("clamps values to the inclusive range", async () => {
            expect(
                await evalSource(`
                        a = clamp(5, 1, 10)
                        b = clamp(0, 1, 10)
                        c = clamp(15, 1, 10)
                        d = clamp(1, 1, 10)
                        e = clamp(10, 1, 10)
                        f = clamp(-0.5, 0, 1)
                        g = clamp(0.5, 0, 1)
                    `),
            ).toStrictEqual({
                a: 5,
                b: 1,
                c: 10,
                d: 1,
                e: 10,
                f: 0,
                g: 0.5,
            });
        });

        test("returns the chosen argument unchanged", async () => {
            expect(
                await evalSource(`
                        a = string(clamp(5, 1.0, 10))
                        b = string(clamp(25, 1, 10.0))
                    `),
            ).toStrictEqual({
                a: "5",
                b: "10.0",
            });
        });

        test("rejects invalid clamp arguments", async () => {
            await rejectSource('value = clamp("5", 1, 10)', /must be a number/);
            await rejectSource("value = clamp(1, 2)", /expects 3/);
            await rejectSource("value = clamp(5, 10, 1)", /min must be less than or equal to max/);
        });

        test("clamps when the limits are equal", async () => {
            expect(await evalSource("value = clamp(3, 2, 2)")).toStrictEqual({ value: 2 });
        });

        test("keeps the type of a value that equals a limit", async () => {
            expect(
                await evalSource(`
                        a = string(clamp(1, 1.0, 10))
                        b = string(clamp(10, 1, 10.0))
                    `),
            ).toStrictEqual({ a: "1", b: "10" });
        });
    });

    describe("Conversion errors", () => {
        test.each([
            ["number({})", "Cannot convert a block to a number"],
            ["number([])", "Cannot convert an array to a number"],
            ['number(" 1")', "Cannot convert string ` 1` to a number"],
            ['number("1 ")', "Cannot convert string `1 ` to a number"],
            ["int({})", "Cannot convert a block to an integer"],
            ["int([])", "Cannot convert an array to an integer"],
            ["float([])", "Cannot convert an array to a float"],
            ['float(" 1")', "Cannot convert string ` 1` to a float"],
            ["bool([])", "Cannot convert an array to a boolean"],
        ])("explains why %s fails", async (expression, reason) => {
            const error = await getRejection(evalSource(`value = ${expression}`));

            expect(error.code).toBe("eval.invalid-argument");
            expect(error.reason).toBe(reason);
        });
    });

    describe("Numbers across built-ins", () => {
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

    describe("Argument counts", () => {
        test.each([
            ["value = eq(1)", /expects 2/],
            ["value = len()", /expects 1/],
            ["value = all()", /at least 1/],
            ["value = env()", /expects 1-2/],
            ["value = ref()", /expects 1/],
            ["value = defined()", /expects 1/],
            ['value = trim("a", "b", "c")', /expects 1-2/],
            ["value = coalesce()", /at least 1/],
            ["value = string(1, 2)", /expects 1/],
            ["value = bool()", /expects 1/],
            ["value = number(1, 2)", /expects 1/],
            ['value = contains("a")', /expects 2/],
            ["value = clamp(1, 2, 3, 4)", /expects 3/],
            ["value = lt(1)", /expects 2/],
            ["value = gt(1, 2, 3)", /expects 2/],
            ["value = not(true, false)", /expects 1/],
            ["value = keys({}, {})", /expects 1/],
            ["value = values()", /expects 1/],
            ["value = entries()", /expects 1/],
            ["value = lower()", /expects 1/],
            ['value = upper("a", "b")', /expects 1/],
            ["value = int()", /expects 1/],
            ["value = float(1, 2)", /expects 1/],
            ["value = some()", /at least 1/],
        ])("rejects invalid arity for %j", async (source, message) => {
            await rejectSource(source, message);
        });
    });
});
