import { describe, expect, test, vi } from "vitest";
import { evalSource, getRejection, rejectSource } from "../../test/helpers.ts";

describe("Built-in modifiers", () => {
    describe("ref() and defined()", () => {
        test("defined is false for an index past the end", async () => {
            expect(
                await evalSource(`
                        hosts = ["localhost"]
                        has_missing_index = defined("hosts[1]")
                    `),
            ).toStrictEqual({ hosts: ["localhost"], has_missing_index: false });
        });

        test("rejects missing paths", async () => {
            await rejectSource('value = ref("missing.path")', /Undefined key/);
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

        test.each([
            [
                "eval.undefined-variable",
                "Undefined variable `$x`",
                String.raw`a = 1; value = ref("\"\${$x}\".port")`,
            ],
            [
                "eval.invalid-key",
                "A key cannot be an empty string",
                String.raw`$x = ""; value = ref("\"\${$x}\".a")`,
            ],
        ])("reports a failed embedded value at the call: %s", async (code, reason, source) => {
            const error = await getRejection(evalSource(source, { filename: "/main.bconf" }));
            expect(error.code).toBe(code);
            expect(error.reason).toBe(reason);
            expect(error.filename).toBe("/main.bconf");
            expect(error.loc?.offset).toBe(source.indexOf("ref"));
        });

        test("reports an invalid key path at the call", async () => {
            const error = await getRejection(evalSource('x = 1\nvalue = defined("a..b")'));
            expect(error.code).toBe("eval.invalid-key");
            expect(error.message).toBe("Invalid key path `a..b` at 2:9");
        });
    });

    describe("env()", () => {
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

        test.each([
            ["a string", 'a = int(env("KEY"))', 'Cannot convert `"sk-**********"` to `int`'],
            [
                "only the variable in a longer string",
                '$k = env("KEY")\n$auth = "Bearer ${$k}!"\na = int($auth)',
                'Cannot convert `"Bearer sk-**********!"` to `int`',
            ],
            ["a number", 'a = not(int(env("PIN")))', "Expected `boolean`, found `4***`"],
            ["a short value", 'a = int(env("SHORT"))', 'Cannot convert `"***"` to `int`'],
            [
                "a string with escapes",
                'a = int(env("QUOTED"))',
                'Cannot convert `"a\\"b**********"` to `int`',
            ],
            [
                "what a modifier makes out of it",
                'a = int(upper(env("KEY")))',
                'Cannot convert `"SK-**********"` to `int`',
            ],
            [
                "every item a modifier makes out of it",
                '$parts = split(env("KEY"))\na = int($parts[1])',
                'Cannot convert `"l***"` to `int`',
            ],
            [
                "a schema error",
                '@schema { a = @type int }\na = env("KEY")',
                'Expected `int` for `a`, found `"sk-**********"`',
            ],
            [
                "a path, without the message of the loader",
                '...@import "https://host/${env("KEY")}"',
                "Cannot load `https://host/sk-**********`",
            ],
            [
                "an argument, without the message of the function",
                'a = split(env("KEY"), true)',
                "Modifier `split` failed",
            ],
        ])("hides %s in messages", async (_name, source, reason) => {
            const error = await getRejection(
                evalSource(source, {
                    env: {
                        KEY: "sk-live-12345",
                        PIN: "4815",
                        SHORT: "abc",
                        QUOTED: 'a"b\\c`d${e}\nf',
                    },
                    loadFile: (specifier) => {
                        throw new Error(`No ${specifier}`);
                    },
                    modifiers: {
                        split: ([text, fails]) => {
                            if (fails === true) {
                                throw new Error(`Cannot split ${text as string}`);
                            }
                            return (text as string).split("-");
                        },
                    },
                }),
            );

            expect(error.reason).toBe(reason);
        });

        test("hides a value in warnings, and keeps the cause of an error", async () => {
            const warn = vi.fn();
            const cause = new Error("Denied for sk-live-12345");
            const error = await getRejection(
                evalSource('a = check(env("KEY"))', {
                    env: { KEY: "sk-live-12345" },
                    logger: { warn },
                    modifiers: {
                        check: ([key], ctx) => {
                            ctx.warn(`Checking \`${key as string}\``);
                            throw cause;
                        },
                    },
                }),
            );

            expect(warn).toHaveBeenCalledWith("Checking `sk-**********` at 1:5");
            expect(error.cause).toBe(cause);
        });

        test.each([
            ["true", 'a = int(env("X"))', 'Cannot convert `"true"` to `int`'],
            ["", 'a = int(env("X"))', 'Cannot convert `""` to `int`'],
            [
                "prod",
                '$x = env("X")\na = int("production")',
                'Cannot convert `"production"` to `int`',
            ],
        ])("does not hide text because of %j", async (value, source, reason) => {
            const error = await getRejection(evalSource(source, { env: { X: value } }));
            expect(error.reason).toBe(reason);
        });
    });

    describe("number()", () => {
        test("reads large integer strings as big integers", async () => {
            expect(await evalSource('a = number("9223372036854775807")')).toStrictEqual({
                a: 9223372036854775807n,
            });
        });
    });

    describe("int()", () => {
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
    });

    describe("coalesce()", () => {
        test("rejects when every argument is null", async () => {
            await rejectSource("value = coalesce(null, null)", /Every argument is `null`/);
        });
    });

    describe("len()", () => {
        test("rejects invalid len arguments", async () => {
            await rejectSource("value = len({})", /Expected `string \| array`, found `block`/);
        });
    });

    describe("trim()", () => {
        test("rejects an invalid side", async () => {
            await rejectSource(
                'value = trim("x", "all")',
                /Expected `"start" \| "end" \| "both"`, found `"all"`/,
            );
        });
    });

    describe("clamp()", () => {
        test("rejects a minimum above the maximum", async () => {
            await rejectSource(
                "value = clamp(5, 10, 1)",
                /Expected a minimum of at most `1`, found `10`/,
            );
        });
    });

    describe("Conversion errors", () => {
        test.each([
            ['number(" 1")', 'Cannot convert `" 1"` to `number`'],
            ["float([])", "Cannot convert `array` to `float`"],
        ])("explains why %s fails", async (expression, reason) => {
            const error = await getRejection(evalSource(`value = ${expression}`));

            expect(error.code).toBe("eval.invalid-argument");
            expect(error.reason).toBe(reason);
        });
    });

    describe("Numbers across built-ins", () => {
        test("never produces a negative zero", async () => {
            const result = (await evalSource(`
                    literal = -0
                    positive = +0
                    from_float = int(-0.5)
                    from_negative_float = int(-0.0)
                    from_string = int("-0")
                    from_number = number("-0")
                    to_float = float("-0")
                    float_from_string = number("-0.0")
                `)) as Record<string, number | string>;

            expect(result).toStrictEqual({
                literal: 0,
                positive: 0,
                from_float: 0,
                from_negative_float: 0,
                from_string: 0,
                from_number: 0,
                to_float: 0,
                float_from_string: 0,
            });
        });
    });

    describe("Argument counts", () => {
        test.each([
            ["value = len()", /Expected 1 argument, found 0/],
            ["value = all()", /Expected at least 1 argument, found 0/],
            ['value = trim("a", "b", "c")', /Expected 1 or 2 arguments, found 3/],
            ["value = not(true, false)", /Expected 1 argument, found 2/],
            ["value = keys({}, {})", /Expected 1 argument, found 2/],
            ["value = values()", /Expected 1 argument, found 0/],
            ["value = entries()", /Expected 1 argument, found 0/],
            ["value = lower()", /Expected 1 argument, found 0/],
            ['value = upper("a", "b")', /Expected 1 argument, found 2/],
        ])("rejects invalid arity for %j", async (source, message) => {
            await rejectSource(source, message);
        });
    });

    describe("Error positions", () => {
        test.each([
            ['gt(1, "a")', 'Expected `number`, found `"a"`', 'gt(1, "a")'.indexOf('"')],
            ['contains("a", 1)', "Expected `string`, found `1`", 'contains("a", 1)'.indexOf("1")],
            ["clamp(1, 5, 3)", "Expected a minimum of at most `3`, found `5`", 9],
            ["int([])", "Cannot convert `array` to `int`", 4],
            // A spread before the argument, or one that is it, hides where it is written.
            ["gt(...[1], true)", "Expected `number`, found `true`", 0],
            ["not(...[1])", "Expected `boolean`, found `1`", 0],
        ])("reports %s at the argument", async (expression, reason, offset) => {
            const error = await getRejection(evalSource(`v = ${expression}`));

            expect(error.reason).toBe(reason);
            expect(error.loc?.offset).toBe("v = ".length + offset);
        });

        test("cuts off a long string and writes an embedding as text", async () => {
            const long = await getRejection(evalSource(`v = not("${"😀".repeat(201)}")`));
            expect(long.reason).toBe(`Expected \`boolean\`, found \`"${"😀".repeat(200)}…"\``);

            const embedding = await getRejection(evalSource("v = not('${a}`')"));
            expect(embedding.reason).toBe('Expected `boolean`, found `"\\${a}\\`"`');
        });
    });
});
