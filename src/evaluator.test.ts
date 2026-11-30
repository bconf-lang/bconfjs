import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parse } from "./parser.js";
import { EvaluationError, evaluate } from "./evaluator.js";
import {
    createArrayLiteralNode,
    createBlockLiteralNode,
    createDocumentNode,
    createIdentifierNode,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    createNullLiteralNode,
    createSpreadNode,
    createStringLiteralNode,
    createTextChunk,
    createVariableKeyComponent,
} from "./nodes.js";
import type {
    EvaluatedValue,
    EvaluatorOpts,
    FileLoader,
    KeyValueNode,
    SourceLocation,
} from "./types.js";

async function evalSource(source: string, opts?: EvaluatorOpts): Promise<unknown> {
    return evaluate(parse(source), opts);
}

/**
 * @param {string} source
 * @param {RegExp | typeof EvaluationError} matcher
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<void>}
 */
async function rejectSource(
    source: string,
    matcher: RegExp | typeof EvaluationError,
    opts?: EvaluatorOpts,
): Promise<void> {
    await assert.rejects(evalSource(source, opts), matcher);
}

function makeString(value: string, loc: SourceLocation): EvaluatedValue {
    return createStringLiteralNode([createTextChunk(value, loc)], false, loc);
}

function makeEntry(name: string, value: EvaluatedValue, loc: SourceLocation): KeyValueNode {
    return createKeyValueNode(
        createKeyPathNode([createIdentifierNode(name, loc)], loc),
        "=",
        value,
        loc,
    );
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

describe("Documents", () => {
    test("evaluates empty documents and empty statements", async () => {
        assert.deepEqual(await evalSource(""), {});
        assert.deepEqual(await evalSource("   \n\t\n// only a comment\n"), {});
        assert.deepEqual(await evalSource(";;;\na = 1;;;\n;;;"), { a: 1 });
    });
});

describe("Key-value pairs", () => {
    test("supports boolean and block shorthand", async () => {
        assert.deepEqual(
            await evalSource(`
                    enabled
                    config { host = "localhost" }
                `),
            { enabled: true, config: { host: "localhost" } },
        );
    });

    test("uses last-assign-wins for repeated assignments", async () => {
        assert.deepEqual(
            await evalSource(`
                    a = 1
                    a = 2
                    example = "first"
                    "example" = "second"
                `),
            { a: 2, example: "second" },
        );
    });

    describe("Assignment operators", () => {
        test("skips conditional assignments when the target exists", async () => {
            assert.deepEqual(
                await evalSource(`
                        b ?= 1
                        b ?= 2
                    `),
                { b: 1 },
            );
        });

        test("appends values with the push operator", async () => {
            assert.deepEqual(
                await evalSource(`
                        c << 1
                        c << 2
                        d = 1
                        d << 2
                    `),
                { c: [1, 2], d: [2] },
            );
        });

        test("conditional assignment does not evaluate an unused fallback", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            a = 1
                            a ?= env("MISSING")
                            $b = 2
                            $b ?= env("MISSING")
                            b = $b
                        `,
                    { env: {} },
                ),
                { a: 1, b: 2 },
            );
        });

        test("conditional assignment is lazy for nested paths", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            server.port = 8080
                            server.port ?= env("MISSING")
                            $cfg = { host = "localhost" }
                            $cfg.host ?= env("MISSING")
                            $cfg.missing ?= "fallback"
                            arr[0] = 1
                            arr[0] ?= env("MISSING")
                            arr[1] ?= "second"
                            missing.value ?= "created"
                            cfg_missing = $cfg.missing
                        `,
                    { env: {} },
                ),
                {
                    server: { port: 8080 },
                    arr: [1, "second"],
                    missing: { value: "created" },
                    cfg_missing: "fallback",
                },
            );
        });

        test("conditional assignment is lazy in variable declarations", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            $x = 1
                            @export { $x ?= env("MISSING"); $y ?= "fallback" }
                            value = $y
                        `,
                    { env: {} },
                ),
                { value: "fallback" },
            );
        });

        test("treats null as defined for conditional assignment", async () => {
            assert.deepEqual(
                await evalSource(`
                        a = null
                        a ?= 1
                        arr[0] = null
                        arr[0] ?= 2
                        missing[0] ?= "x"
                    `),
                { a: null, arr: [null], missing: ["x"] },
            );
        });
    });

    test("appends through variables and block keys", async () => {
        assert.deepEqual(
            await evalSource(`
                    $ports << 8080
                    $ports << 443
                    ports = $ports
                    list << 1
                    list << 2
                    scalar = 1
                    scalar << 2
                `),
            { ports: [8080, 443], list: [1, 2], scalar: [2] },
        );
    });
});

describe("Keys", () => {
    test("evaluates bare, keyword, numeric, unicode, quoted, and variable keys", async () => {
        assert.deepEqual(
            await evalSource(`
                    true = "yes"
                    false = false
                    null = null
                    1234 = "numeric"
                    例 = "unicode"
                    example = "first"
                    "example" = "second"
                    $var = 1
                    "$var" = 2
                `),
            {
                true: "yes",
                false: false,
                null: null,
                1234: "numeric",
                例: "unicode",
                example: "second",
                $var: 2,
            },
        );
    });

    test("evaluates quoted keys with embedded values and rejects empty resolved keys", async () => {
        assert.deepEqual(
            await evalSource(`
                    $prefix = "prod"
                    "\${$prefix}_name" = "value"
                `),
            { prod_name: "value" },
        );

        await rejectSource(
            `
                    $empty = ""
                    "\${$empty}" = "value"
                `,
            /Quoted key cannot resolve to an empty string/,
        );
    });

    test("builds dotted keys and replaces block values on assignment", async () => {
        assert.deepEqual(
            await evalSource(`
                    a."b".c = 1
                    a.d = 2
                    before = ref("a")
                    a = { c = 321 }
                    after = ref("a")
                `),
            {
                a: { c: 321 },
                before: { b: { c: 1 }, d: 2 },
                after: { c: 321 },
            },
        );
    });

    test("handles positive, negative, padded, and multidimensional indexes", async () => {
        assert.deepEqual(
            await evalSource(`
                    foo[0] = "first"
                    foo[1] = "second"
                    foo[+1] = "second"
                    foo[4] = "third"
                    foo[-2] = "fourth"
                    foo[-7] = "fifth"
                    multi[1][1] = "nested"
                `),
            {
                foo: ["fifth", null, "first", "second", null, "fourth", "third"],
                multi: [null, [null, "nested"]],
            },
        );
    });
});

describe("Variables", () => {
    test("variables are scoped, copied, and excluded from output", async () => {
        assert.deepEqual(
            await evalSource(`
                    $x = 1
                    first = $x
                    $x = 2
                    second = $x
                    $obj = { nested = 1 }
                    copy = $obj
                    copy.nested = 9
                `),
            { first: 1, second: 2, copy: { nested: 9 } },
        );
    });

    test("block-local appends do not mutate outer variables", async () => {
        assert.deepEqual(
            await evalSource(`
                    $list = [1]
                    $child = {
                        $list << 2
                        local = $list
                    }
                    outer = $list
                    inner = $child.local
                `),
            { outer: [1], inner: [1, 2] },
        );
    });

    test("copies constants and supports mutable nested assignment", async () => {
        assert.deepEqual(
            await evalSource(`
                    $$CONFIG = { port = 8080 }
                    server.port = $$CONFIG.port
                    $mutable = $$CONFIG
                    $mutable.port = 443
                    a = $mutable.port
                    b = $$CONFIG.port
                `),
            { server: { port: 8080 }, a: 443, b: 8080 },
        );
    });

    test("does not expose block-local variables to the parent scope", async () => {
        await rejectSource(
            `
                    block { $inner = 1; value = $inner }
                    leak = $inner
                `,
            /Undefined variable \$inner/,
        );
    });

    test("child assignments shadow parent variables", async () => {
        assert.deepEqual(
            await evalSource(`
                    $x = 1
                    block { $x = 2; inner = $x }
                    outer = $x
                `),
            { block: { inner: 2 }, outer: 1 },
        );
    });

    test("assigns through mutable variable paths", async () => {
        assert.deepEqual(
            await evalSource(`
                    $arr = []
                    $arr[1] = "one"
                    $cfg = { port = 8080 }
                    $cfg.port = 443
                    $cfg.tls = { enabled = true }
                    arr_value = $arr
                    port = $cfg.port
                    tls = $cfg.tls.enabled
                `),
            { arr_value: [null, "one"], port: 443, tls: true },
        );
    });

    test("reads variable arrays, negative indexes, and quoted properties", async () => {
        assert.deepEqual(
            await evalSource(`
                    $arr = [1, 2]
                    first = $arr[0]
                    last = $arr[-1]
                    $cfg = { "host name" = "localhost" }
                    host = $cfg."host name"
                `),
            { first: 1, last: 2, host: "localhost" },
        );
    });

    test("deep-copies nested variable values", async () => {
        assert.deepEqual(
            await evalSource(`
                    $cfg = { nested = { x = 1 } }
                    copy = $cfg
                    copy.nested.x = 2
                    source = $cfg.nested.x
                `),
            { copy: { nested: { x: 2 } }, source: 1 },
        );
    });

    test("rejects reassignment and nested modification of constants", async () => {
        await assert.rejects(
            evalSource(`
                    $$x = 1
                    $$x = 2
                `),
            EvaluationError,
        );

        await assert.rejects(
            evalSource(`
                    $$cfg = { port = 8080 }
                    $$cfg.port = 443
                `),
            EvaluationError,
        );
    });

    test("rejects undefined variables", async () => {
        await assert.rejects(evalSource("value = $missing"), /Undefined variable/);
    });
});

describe("Integers", () => {
    test("evaluates integer literals and signed zero", async () => {
        const value = await evalSource(`
                a = 1
                b = 1_000_000
                c = +17
                d = -0
                e = +0
            `);

        assert.ok(typeof value === "object" && value !== null);
        const result = value as Record<string, number>;
        assert.equal(result.a, 1);
        assert.equal(result.b, 1_000_000);
        assert.equal(result.c, 17);
        assert.ok(Object.is(result.d, -0));
        assert.ok(Object.is(result.e, 0));
    });
});

describe("Floats", () => {
    test("evaluates float literals and signed zero", async () => {
        const value = await evalSource(`
                a = 1.5
                b = 5_349.123_456
                c = 1.2e10
                d = -2e-2
                e = -0.0
                f = +0.0
            `);

        assert.ok(typeof value === "object" && value !== null);
        const result = value as Record<string, number>;
        assert.equal(result.a, 1.5);
        assert.equal(result.b, 5_349.123_456);
        assert.equal(result.c, 1.2e10);
        assert.equal(result.d, -2e-2);
        assert.ok(Object.is(result.e, -0));
        assert.ok(Object.is(result.f, 0));
    });
});

describe("Booleans", () => {
    test("evaluates boolean literals", async () => {
        assert.deepEqual(
            await evalSource(`
                    a = true
                    b = false
                `),
            { a: true, b: false },
        );
    });
});

describe("Null", () => {
    test("evaluates null", async () => {
        assert.deepEqual(await evalSource(`a = null`), { a: null });
    });
});

describe("Strings", () => {
    test("evaluates multi-line strings and escape sequences", async () => {
        assert.deepEqual(
            await evalSource(String.raw`
                    message = """hello
world"""
                    escaped = "\" \\ \$ \n \t \u0041 \U0001F600"
                `),
            {
                message: "hello\nworld",
                escaped: '" \\ $ \n \t A 😀',
            },
        );
    });

    test("evaluates embedded primitive values and bare dollars", async () => {
        assert.deepEqual(
            await evalSource(`
                    $name = "world"
                    $n = 2
                    $flag = true
                    $none = null
                    a = "Hello, \${$name}!"
                    b = "n=\${$n}"
                    c = "flag=\${$flag}"
                    d = "none=\${$none}"
                    price = "$10.99"
                `),
            {
                a: "Hello, world!",
                b: "n=2",
                c: "flag=true",
                d: "none=null",
                price: "$10.99",
            },
        );
    });

    test("rejects blocks and arrays inside embedded values", async () => {
        await rejectSource(
            `
                    $cfg = { host = "localhost" }
                    bad = "Value: \${$cfg}"
                `,
            /Embedded values must resolve to a primitive value/,
        );

        await rejectSource(
            `
                    $items = [1, 2]
                    bad = "Value: \${$items}"
                `,
            /Embedded values must resolve to a primitive value/,
        );
    });
});

describe("Blocks", () => {
    test("block values retain their local variables", async () => {
        assert.deepEqual(
            await evalSource(`
                    $cfg = { $host = "localhost"; port = 8080 }
                    host = $cfg.$host
                    port = $cfg.port
                `),
            { host: "localhost", port: 8080 },
        );
    });

    test("arrays do not create scopes but block literals do", async () => {
        assert.deepEqual(
            await evalSource(`
                    $x = 1
                    items = [$x, { $x = 2; inner = $x }]
                    outer = $x
                `),
            { items: [1, { inner: 2 }], outer: 1 },
        );
    });
});

describe("Arrays", () => {
    test("evaluates mixed arrays with trailing commas", async () => {
        assert.deepEqual(
            await evalSource(`
                    $one = 1
                    mixed = [1.2, "hello", true, null, ["a"], { foo = "bar" }, ...[$one],]
                `),
            { mixed: [1.2, "hello", true, null, ["a"], { foo: "bar" }, 1] },
        );
    });
});

describe("Modifiers", () => {
    describe("Custom modifiers", () => {
        test("supports synchronous and asynchronous custom modifiers", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            a = sync("x")
                            b = async(1)
                        `,
                    {
                        modifiers: {
                            sync: (args, ctx) => {
                                const value = args[0];
                                assert.ok(value);
                                return makeString(`sync:${value.type}`, ctx.loc);
                            },
                            async: async (args, ctx) => {
                                const value = args[0];
                                assert.ok(value);
                                return makeString(`async:${value.type}`, ctx.loc);
                            },
                        },
                    },
                ),
                { a: "sync:string", b: "async:int" },
            );
        });

        test("supports structured modifier results and rejects invalid returns", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            a = array()
                            b = block()
                        `,
                    {
                        modifiers: {
                            array: (_args, ctx) =>
                                createArrayLiteralNode(
                                    [
                                        createIntLiteralNode(1, ctx.loc),
                                        createIntLiteralNode(2, ctx.loc),
                                    ],
                                    ctx.loc,
                                ),
                            block: (_args, ctx) =>
                                createBlockLiteralNode(
                                    [
                                        makeEntry(
                                            "fromModifier",
                                            createIntLiteralNode(6, ctx.loc),
                                            ctx.loc,
                                        ),
                                    ],
                                    ctx.loc,
                                ),
                        },
                    },
                ),
                { a: [1, 2], b: { fromModifier: 6 } },
            );

            await rejectSource("value = invalid()", /Modifier returned an invalid value/, {
                modifiers: {
                    invalid: (_args, ctx) =>
                        createIdentifierNode("invalid", ctx.loc) as unknown as EvaluatedValue,
                },
            });
        });

        test("throws for unknown modifiers", async () => {
            await assert.rejects(evalSource("value = nope()"), /Unknown modifier nope/);
        });
    });

    describe("Built-in modifiers", () => {
        describe("Reference and environment", () => {
            test("ref and defined support paths, null, and deep copies", async () => {
                assert.deepEqual(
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
                            copy = ref("config")
                            copy.nested.x = 2
                            original = ref("config.nested.x")
                        `),
                    {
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
                        copy: { nested: { x: 2 } },
                        original: 1,
                    },
                );

                await rejectSource('value = ref("missing.path")', /Key path does not exist/);
                await rejectSource('value = defined("a..b")', /Invalid key path/);
            });

            test("reads environment variables", async () => {
                assert.deepEqual(
                    await evalSource(`value = env("APP_ENV")`, {
                        env: { APP_ENV: "prod" },
                    }),
                    { value: "prod" },
                );
            });

            test("throws when an environment variable is missing", async () => {
                await assert.rejects(
                    evalSource(`value = env("MISSING")`, { env: {} }),
                    EvaluationError,
                );
            });
        });

        describe("Conversions", () => {
            test("converts all primitive values", async () => {
                assert.deepEqual(
                    await evalSource(`
                            a = string(42)
                            b = string(-1.5)
                            c = string(1.0)
                            d = string(true)
                            e = string(null)
                            f = number(true)
                            g = number(false)
                            h = number(null)
                            i = number("3.14")
                            j = number("1_000")
                            k = number("2e2")
                            l = int(3.9)
                            m = int(-3.9)
                            n = int("1.9e1")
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
                    {
                        a: "42",
                        b: "-1.5",
                        c: "1.0",
                        d: "true",
                        e: "null",
                        f: 1,
                        g: 0,
                        h: 0,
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
                        v: false,
                        w: true,
                    },
                );
            });

            test("rejects invalid conversion inputs", async () => {
                await rejectSource(
                    "value = string({})",
                    /Cannot convert a block or array to a string/,
                );
                await rejectSource(
                    "value = string([1])",
                    /Cannot convert a block or array to a string/,
                );
                await rejectSource('value = number("12px")', /String is not a valid bconf number/);
                await rejectSource('value = number("1__0")', /String is not a valid bconf number/);
                await rejectSource('value = int("4.")', /String is not a valid bconf number/);
                await rejectSource('value = float("_1")', /String is not a valid bconf number/);
                await rejectSource(
                    "value = bool({})",
                    /Cannot convert a block or array to a boolean/,
                );
            });
        });

        describe("Comparisons and logic", () => {
            test("supports comparisons, logic, and coalescing", async () => {
                assert.deepEqual(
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
                        `),
                    {
                        a: true,
                        b: false,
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
                    },
                );

                await rejectSource('value = lt("1", 2)', /expects a number/);
                await rejectSource('value = gt(1, "2")', /expects a number/);
                await rejectSource("value = not(1)", /expects a boolean/);
                await rejectSource("value = all(true, 1)", /expects a boolean/);
                await rejectSource("value = some(false, 0)", /expects a boolean/);
                await rejectSource("value = coalesce(null, null)", /non-null/);
            });
        });

        describe("Collections", () => {
            test("supports collection helpers", async () => {
                assert.deepEqual(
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
                        `),
                    {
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
                    },
                );

                await rejectSource('value = contains("hello", 1)', /requires a string value/);
                await rejectSource('value = contains(42, "x")', /expects a string or array/);
                await rejectSource('value = len("x", "y")', /expects 1/);
                await rejectSource("value = len({})", /expects a string or array/);
                await rejectSource("value = keys([1])", /expects a block/);
                await rejectSource("value = values([1])", /expects a block/);
                await rejectSource("value = entries([1])", /expects a block/);
            });
        });

        describe("String helpers", () => {
            test("supports string helpers", async () => {
                assert.deepEqual(
                    await evalSource(`
                            a = trim("  hello  ")
                            b = trim("  hello  ", "start")
                            c = trim("  hello  ", "end")
                            d = lower("ABC")
                            e = upper("abc")
                        `),
                    { a: "hello", b: "hello  ", c: "  hello", d: "abc", e: "ABC" },
                );

                await rejectSource('value = trim("x", "all")', /side must be/);
                await rejectSource("value = trim(42)", /expects a string/);
                await rejectSource("value = lower(42)", /expects a string/);
                await rejectSource("value = upper(42)", /expects a string/);
            });
        });

        describe("Numeric helpers", () => {
            test("supports numeric helpers and validates their arguments", async () => {
                assert.deepEqual(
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
                        `),
                    { a: 1, b: 2.71, c: 3, d: 3.14, e: 5, f: 1, g: 10, h: 1, i: 10, j: 3, k: 3 },
                );

                await rejectSource('value = min("1", 2)', /expects a number/);
                await rejectSource('value = max(1, "2")', /expects a number/);
                await rejectSource('value = clamp("5", 1, 10)', /expects a number/);
                await rejectSource("value = min()", /at least 1/);
                await rejectSource("value = max()", /at least 1/);
                await rejectSource("value = clamp(1, 2)", /expects 3/);
            });
        });

        describe("Argument validation", () => {
            test("rejects invalid built-in arity", async () => {
                await rejectSource("value = eq(1)", /expects 2/);
                await rejectSource("value = len()", /expects 1/);
                await rejectSource("value = all()", /at least 1/);
                await rejectSource("value = env()", /expects 1/);
                await rejectSource("value = ref()", /expects 1/);
                await rejectSource("value = defined()", /expects 1/);
                await rejectSource('value = trim("a", "b", "c")', /expects 1-2/);
                await rejectSource("value = coalesce()", /at least 1/);
            });
        });
    });
});

describe("Resolvers", () => {
    test("evaluates unconditional, leading-pipe, conditional, and nested branches", async () => {
        assert.deepEqual(
            await evalSource(`
                    a = ("value")
                    b = (| "a" | "b")
                    $env = "prod"
                    $region = "us-east"
                    $is_prod = true
                    c = (| eq($env, "prod") => (eq($region, "us-east") => "us" | "other") | "fallback")
                    port = ($is_prod => 443 | 8080)
                `),
            { a: "value", b: "a", c: "us", port: 443 },
        );
    });

    test("rejects non-boolean conditions and missing fallbacks", async () => {
        await rejectSource(
            `
                    $env = "prod"
                    port = ($env => 3000 | 8080)
                `,
            /Resolver condition must be a boolean/,
        );

        await rejectSource(`port = (false => 443)`, /Resolver did not match any branch/);

        await rejectSource(
            `
                    $env = "prod"
                    $region = "eu"
                    port = (
                        | eq($env, "prod") => (eq($region, "us-east") => "us")
                        | "fallback"
                    )
                `,
            /Resolver did not match any branch/,
        );
    });

    test("does not evaluate later conditions after a match", async () => {
        assert.deepEqual(
            await evalSource(`
                    a = (true => "yes" | eq($missing, "x") => "no")
                `),
            { a: "yes" },
        );
    });

    test("does not evaluate later values after a match", async () => {
        assert.deepEqual(
            await evalSource(`
                    a = (true => "yes" | $missing)
                    b = (false => "no" | "fallback")
                `),
            { a: "yes", b: "fallback" },
        );
    });

    test("supports resolvers inside arrays and modifier arguments", async () => {
        assert.deepEqual(
            await evalSource(`
                    arr = [(true => 1 | 2), 3]
                    value = coalesce((false => null | "fallback"), "x")
                `),
            { arr: [1, 3], value: "fallback" },
        );
    });
});

describe("Directives", () => {
    describe("Custom directives", () => {
        test("merges blocks returned by statement directives", async () => {
            assert.deepEqual(
                await evalSource("@add\nvalue = 1", {
                    directives: {
                        add: (_args, ctx) =>
                            createBlockLiteralNode(
                                [makeEntry("added", createIntLiteralNode(42, ctx.loc), ctx.loc)],
                                ctx.loc,
                            ),
                    },
                }),
                { added: 42, value: 1 },
            );
        });

        test("merges documents returned by statement directives", async () => {
            assert.deepEqual(
                await evalSource("@doc\nvalue = 1", {
                    directives: {
                        doc: (_args, ctx) =>
                            createDocumentNode(
                                [makeEntry("fromDoc", createIntLiteralNode(7, ctx.loc), ctx.loc)],
                                ctx.loc,
                            ),
                    },
                }),
                { fromDoc: 7, value: 1 },
            );
        });

        test("uses expression nodes returned by value directives", async () => {
            assert.deepEqual(
                await evalSource("value = @answer", {
                    directives: {
                        answer: (_args, ctx) => createIntLiteralNode(9, ctx.loc),
                    },
                }),
                { value: 9 },
            );
        });

        test("treats no directive node as null in value position", async () => {
            assert.deepEqual(
                await evalSource("value = @nothing", {
                    directives: { nothing: () => undefined },
                }),
                { value: null },
            );
        });

        test("throws for unknown directives", async () => {
            await assert.rejects(evalSource("@nope"), /Unknown directive @nope/);
        });

        test("treats directive results according to their context", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            value = @array
                            @keyValue
                            @spread
                            @none
                        `,
                    {
                        directives: {
                            array: (_args, ctx) =>
                                createArrayLiteralNode(
                                    [
                                        createIntLiteralNode(3, ctx.loc),
                                        createIntLiteralNode(4, ctx.loc),
                                    ],
                                    ctx.loc,
                                ),
                            keyValue: (_args, ctx) =>
                                makeEntry(
                                    "fromKeyValue",
                                    createIntLiteralNode(3, ctx.loc),
                                    ctx.loc,
                                ),
                            spread: (_args, ctx) =>
                                createSpreadNode(
                                    createBlockLiteralNode(
                                        [
                                            makeEntry(
                                                "fromSpread",
                                                createIntLiteralNode(4, ctx.loc),
                                                ctx.loc,
                                            ),
                                        ],
                                        ctx.loc,
                                    ),
                                    ctx.loc,
                                ),
                            none: () => undefined,
                        },
                    },
                ),
                { value: [3, 4], fromKeyValue: 3, fromSpread: 4 },
            );

            assert.deepEqual(
                await evalSource("arr = [@none, @array, @null]", {
                    directives: {
                        array: (_args, ctx) =>
                            createArrayLiteralNode(
                                [
                                    createIntLiteralNode(3, ctx.loc),
                                    createIntLiteralNode(4, ctx.loc),
                                ],
                                ctx.loc,
                            ),
                        none: () => undefined,
                        null: (_args, ctx) => createNullLiteralNode(ctx.loc),
                    },
                }),
                { arr: [null, [3, 4], null] },
            );

            assert.deepEqual(
                await evalSource("value = @block", {
                    directives: {
                        block: (_args, ctx) =>
                            createBlockLiteralNode(
                                [
                                    makeEntry(
                                        "fromDirective",
                                        createIntLiteralNode(5, ctx.loc),
                                        ctx.loc,
                                    ),
                                ],
                                ctx.loc,
                            ),
                    },
                }),
                { value: { fromDirective: 5 } },
            );

            assert.deepEqual(
                await evalSource("value = @null", {
                    directives: { null: (_args, ctx) => createNullLiteralNode(ctx.loc) },
                }),
                { value: null },
            );

            await rejectSource("@array", /statement directive must return a statement/, {
                directives: {
                    array: (_args, ctx) =>
                        createArrayLiteralNode(
                            [createIntLiteralNode(3, ctx.loc), createIntLiteralNode(4, ctx.loc)],
                            ctx.loc,
                        ),
                },
            });
            await rejectSource("@null", /statement directive must return a statement/, {
                directives: { null: (_args, ctx) => createNullLiteralNode(ctx.loc) },
            });
            await rejectSource("value = @keyValue", /invalid value node/, {
                directives: {
                    keyValue: (_args, ctx) =>
                        makeEntry("fromKeyValue", createIntLiteralNode(3, ctx.loc), ctx.loc),
                },
            });
        });

        test("does not evaluate unused directive arguments", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            @none $missing
                            value = 1
                        `,
                    { directives: { none: () => undefined } },
                ),
                { value: 1 },
            );
        });

        test("merges variables from directive blocks into the current scope", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            @variable
                            value = $fromDirective
                        `,
                    {
                        directives: {
                            variable: (_args, ctx) =>
                                createBlockLiteralNode(
                                    [
                                        createKeyValueNode(
                                            createKeyPathNode(
                                                [
                                                    createVariableKeyComponent(
                                                        "$fromDirective",
                                                        false,
                                                        ctx.loc,
                                                    ),
                                                ],
                                                ctx.loc,
                                            ),
                                            "=",
                                            makeString("merged", ctx.loc),
                                            ctx.loc,
                                        ),
                                    ],
                                    ctx.loc,
                                ),
                        },
                    },
                ),
                { value: "merged" },
            );

            assert.deepEqual(
                await evalSource(
                    `
                            wrap {
                                @variable
                                inner = $fromDirective
                            }
                        `,
                    {
                        directives: {
                            variable: (_args, ctx) =>
                                createBlockLiteralNode(
                                    [
                                        createKeyValueNode(
                                            createKeyPathNode(
                                                [
                                                    createVariableKeyComponent(
                                                        "$fromDirective",
                                                        false,
                                                        ctx.loc,
                                                    ),
                                                ],
                                                ctx.loc,
                                            ),
                                            "=",
                                            makeString("merged", ctx.loc),
                                            ctx.loc,
                                        ),
                                    ],
                                    ctx.loc,
                                ),
                        },
                    },
                ),
                { wrap: { inner: "merged" } },
            );

            await rejectSource(
                `
                        wrap {
                            @variable
                            inner = $fromDirective
                        }
                        leak = $fromDirective
                    `,
                /Undefined variable \$fromDirective/,
                {
                    directives: {
                        variable: (_args, ctx) =>
                            createBlockLiteralNode(
                                [
                                    createKeyValueNode(
                                        createKeyPathNode(
                                            [
                                                createVariableKeyComponent(
                                                    "$fromDirective",
                                                    false,
                                                    ctx.loc,
                                                ),
                                            ],
                                            ctx.loc,
                                        ),
                                        "=",
                                        makeString("merged", ctx.loc),
                                        ctx.loc,
                                    ),
                                ],
                                ctx.loc,
                            ),
                    },
                },
            );
        });
    });

    describe("Evaluation context", () => {
        test("shares decorated state with nested evaluation", async () => {
            const state: Record<string, unknown> = {};

            assert.deepEqual(
                await evalSource("value = @withState readState()", {
                    state,
                    modifiers: {
                        readState: (_args, ctx) => {
                            const marker = ctx.state.marker;
                            return makeString(
                                typeof marker === "string" ? marker : "missing",
                                ctx.loc,
                            );
                        },
                    },
                    directives: {
                        withState: async (args, ctx) => {
                            ctx.state.marker = "shared";
                            const arg = args[0];

                            if (arg === undefined || arg.type === "identifier") {
                                return undefined;
                            }

                            return ctx.evaluate(arg);
                        },
                    },
                }),
                { value: "shared" },
            );

            assert.deepEqual(state, { marker: "shared" });
        });
    });

    describe("Built-in directives", () => {
        describe("@extends", () => {
            test("evaluates @extends in isolation before merging", async () => {
                const files = {
                    "/base.bconf": `
                            $env = "prod"
                            host = (eq($env, "prod") => "example.com" | "localhost")
                            port = 8080
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                $env = "dev"
                                @extends "./base.bconf"
                                port = 9000
                                root_env = $env
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { host: "example.com", port: 9000, root_env: "dev" },
                );
            });

            test("merges @extends append assignments without reapplying them", async () => {
                const files = {
                    "/base.bconf": `
                            list << 1
                            nested { list << 1 }
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                @extends "./base.bconf"
                                list << 2
                                nested.list << 2
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { list: [1, 2], nested: { list: [1, 2] } },
                );
            });

            test("keeps @extends values limited to resolved key-values", async () => {
                const files = {
                    "/base.bconf": `
                            $secret = 1
                            nested = { $inner = 2; value = 3 }
                            host = "example.com"
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                $x = @extends "./base.bconf"
                                result = $x
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { result: { nested: { value: 3 }, host: "example.com" } },
                );

                await rejectSource(
                    `
                            $x = @extends "./base.bconf"
                            leak = $x.$secret
                        `,
                    /Undefined block variable \$secret/,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                );

                await rejectSource(
                    `
                            $x = @extends "./base.bconf"
                            leak = $x.nested.$inner
                        `,
                    /Undefined block variable \$inner/,
                    { filename: "/main.bconf", loadFile: makeLoader(files) },
                );
            });

            test("inserts @extends output into the current block", async () => {
                const files = {
                    "/base.bconf": `host = "example.com"`,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                wrap {
                                    @extends "./base.bconf"
                                    local = 1
                                }
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { wrap: { host: "example.com", local: 1 } },
                );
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

                assert.deepEqual(
                    await evalSource(
                        `
                                @import "./config.bconf"
                                server.host = $host
                                server.port = $port
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { server: { host: "localhost", port: 8080 } },
                );
            });

            test("imports selected aliases", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            $port = 8080
                            @export { $host; $port }
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                @import "./config.bconf" { $server_host = $host }
                                result = $server_host
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { result: "localhost" },
                );
            });

            test("supports @import as a value with variable access", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                $cfg = @import "./config.bconf"
                                result = $cfg.$host
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { result: "localhost" },
                );
            });

            test("ignores non-variable statements in @import selections", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                @import "./config.bconf" { ignored = "value"; $host }
                                result = $host
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { result: "localhost" },
                );
            });

            test("allows imported variables to be reassigned", async () => {
                const files = {
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                @import "./config.bconf"
                                $host = "example.com"
                                result = $host
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { result: "example.com" },
                );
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

                await rejectSource('@import "./missing.bconf"', /Missing test file/, {
                    filename: "/main.bconf",
                    loadFile: makeLoader(files),
                });
            });
        });

        describe("@export", () => {
            test("supports @export inline assignments and ignores non-variables", async () => {
                const files = {
                    "/config.bconf": `
                            @export {
                                $host = "inline"
                                $alias = $host
                                ignored = "value"
                            }
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                @import "./config.bconf"
                                host = $host
                                alias = $alias
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { host: "inline", alias: "inline" },
                );
            });

            test("rejects duplicate and undefined exports", async () => {
                await rejectSource(
                    `
                            $host = "localhost"
                            @export { $host; $host }
                        `,
                    /already exported/,
                );

                await rejectSource("@export { $missing }", /Cannot export undefined variable/);
            });
        });

        describe("File loading", () => {
            test("throws when no file loader is configured", async () => {
                await assert.rejects(evalSource('@extends "./base.bconf"'), /No file loader/);
            });

            test("detects a file that imports the root document", async () => {
                const files = {
                    "/main.bconf": `@import "./other.bconf"`,
                    "/other.bconf": `@import "./main.bconf"`,
                };

                await assert.rejects(
                    evalSource(files["/main.bconf"] ?? "", {
                        filename: "/main.bconf",
                        loadFile: makeLoader(files),
                    }),
                    /Circular file evaluation/,
                );
            });

            test("resolves dynamic file directive paths", async () => {
                const files = {
                    "/base.bconf": `host = "example.com"`,
                    "/config.bconf": `
                            $host = "localhost"
                            @export { $host }
                        `,
                };

                assert.deepEqual(
                    await evalSource(
                        `
                                $base_path = "./base.bconf"
                                $config_path = "./config.bconf"
                                @extends $base_path
                                @import $config_path
                                result = $host
                            `,
                        { filename: "/main.bconf", loadFile: makeLoader(files) },
                    ),
                    { host: "example.com", result: "localhost" },
                );
            });

            test("reports a missing extended file", async () => {
                await rejectSource('@extends "./missing.bconf"', /Missing test file/, {
                    filename: "/main.bconf",
                    loadFile: makeLoader({}),
                });
            });
        });
    });
});

describe("Spreads", () => {
    describe("Arrays", () => {
        test("spreads variables, literals, modifiers, directives, and resolvers into arrays", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            $items = [2, 3]
                            a = [1, ...$items, 4]
                            b = [...[5, 6], 7]
                            c = [...array()]
                            d = [...@array]
                            e = [...(true => [8, 9] | [10])]
                        `,
                    {
                        modifiers: {
                            array: (_args, ctx) =>
                                createArrayLiteralNode(
                                    [
                                        createIntLiteralNode(1, ctx.loc),
                                        createIntLiteralNode(2, ctx.loc),
                                    ],
                                    ctx.loc,
                                ),
                        },
                        directives: {
                            array: (_args, ctx) =>
                                createArrayLiteralNode(
                                    [
                                        createIntLiteralNode(3, ctx.loc),
                                        createIntLiteralNode(4, ctx.loc),
                                    ],
                                    ctx.loc,
                                ),
                        },
                    },
                ),
                { a: [1, 2, 3, 4], b: [5, 6, 7], c: [1, 2], d: [3, 4], e: [8, 9] },
            );
        });

        test("arrays and spreads evaluate in order", async () => {
            assert.deepEqual(
                await evalSource(`
                        $items = [2, 3]
                        values = [1, ...$items, 4]
                    `),
                { values: [1, 2, 3, 4] },
            );
        });
    });

    describe("Blocks", () => {
        test("spreads variables, literals, modifiers, directives, and resolvers into blocks", async () => {
            assert.deepEqual(
                await evalSource(
                    `
                            $base = { host = "localhost"; port = 8080 }
                            server {
                                ...$base
                                ...{ tls = true }
                                ...block()
                                ...@block
                                ...(true => { timeout = 30 } | { timeout = 60 })
                                port = 9000
                            }
                        `,
                    {
                        modifiers: {
                            block: (_args, ctx) =>
                                createBlockLiteralNode(
                                    [
                                        makeEntry(
                                            "fromModifier",
                                            createIntLiteralNode(6, ctx.loc),
                                            ctx.loc,
                                        ),
                                    ],
                                    ctx.loc,
                                ),
                        },
                        directives: {
                            block: (_args, ctx) =>
                                createBlockLiteralNode(
                                    [
                                        makeEntry(
                                            "fromDirective",
                                            createIntLiteralNode(5, ctx.loc),
                                            ctx.loc,
                                        ),
                                    ],
                                    ctx.loc,
                                ),
                        },
                    },
                ),
                {
                    server: {
                        host: "localhost",
                        port: 9000,
                        tls: true,
                        fromModifier: 6,
                        fromDirective: 5,
                        timeout: 30,
                    },
                },
            );
        });

        test("block spreads merge key-values", async () => {
            assert.deepEqual(
                await evalSource(`
                        $base = { host = "localhost"; port = 8080 }
                        server {
                            ...$base
                            port = 9000
                        }
                    `),
                { server: { host: "localhost", port: 9000 } },
            );
        });

        test("block spreads copy final values and keep block scopes", async () => {
            assert.deepEqual(
                await evalSource(`
                        $base = {
                            list << 1
                            data = { $host = "localhost"; port = 8080 }
                        }
                        $copy = {
                            ...$base
                            list << 2
                        }
                        list = $copy.list
                        host = $copy.data.$host
                        port = $copy.data.port
                    `),
                { list: [1, 2], host: "localhost", port: 8080 },
            );
        });

        test("block spreads do not copy variables", async () => {
            await assert.rejects(
                evalSource(`
                        $base = { $secret = 1; public = $secret }
                        copy {
                            ...$base
                            leaked = $secret
                        }
                    `),
                /Undefined variable \$secret/,
            );
        });
    });

    describe("Ordering", () => {
        test("spread values are deep copies", async () => {
            assert.deepEqual(
                await evalSource(`
                        $base = { nested = { x = 1 } }
                        copy { ...$base }
                        copy.nested.x = 2
                        source = $base.nested.x
                    `),
                { copy: { nested: { x: 2 } }, source: 1 },
            );
        });

        test("applies spreads in order with last-assign-wins", async () => {
            assert.deepEqual(
                await evalSource(`
                        $a = { host = "localhost"; port = 1 }
                        $b = { port = 2; timeout = 3 }
                        server { ...$a; ...$b; port = 4 }
                        server2 { port = 4; ...$a }
                        arr = [...[1, 2], ...[3, 4]]
                    `),
                {
                    server: { host: "localhost", port: 4, timeout: 3 },
                    server2: { port: 1, host: "localhost" },
                    arr: [1, 2, 3, 4],
                },
            );
        });
    });

    describe("Errors", () => {
        test("rejects mismatched and primitive spread sources", async () => {
            await rejectSource(
                `
                        $arr = [1]
                        block { ...$arr }
                    `,
                /Block spread source must be a block/,
            );

            await rejectSource(
                `
                        $cfg = { a = 1 }
                        arr = [...$cfg]
                    `,
                /Array spread source must be an array/,
            );

            await rejectSource(
                `
                        $label = "x"
                        arr = [...$label]
                    `,
                /Array spread source must be an array/,
            );

            await rejectSource(
                `
                        $label = "x"
                        block { ...$label }
                    `,
                /Block spread source must be a block/,
            );

            await rejectSource(
                `
                        $cfg = {}
                        value = all(...$cfg)
                    `,
                /Spread argument must be an array/,
            );
        });
    });
});

describe("Comments", () => {
    test("ignores comments", async () => {
        assert.deepEqual(
            await evalSource(`
                    // comment
                    a = 1 // trailing
                `),
            { a: 1 },
        );
    });

    test("ignores comments inside nested structures", async () => {
        assert.deepEqual(
            await evalSource(`
                    a = 1 // trailing
                    block {
                        // inner comment
                        b = 2
                    }
                    arr = [
                        1, // item comment
                        2,
                    ]
                `),
            { a: 1, block: { b: 2 }, arr: [1, 2] },
        );
    });
});

describe("Error handling", () => {
    test("rejects bad syntax nodes", async () => {
        await assert.rejects(
            evaluate(parse("value = ", { recover: true })),
            /Cannot evaluate invalid syntax/,
        );
    });
});
