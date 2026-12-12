import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "../parser/index.js";
import { BconfError, type ErrorCode, type ErrorParams } from "../diagnostics/index.js";
import { Evaluator } from "./index.js";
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
} from "../ast/builders.js";
import type { DirectiveResult, EvaluatedValue, EvaluatorOpts, FileLoader } from "./types.d.ts";
import type { Expression, KeyValueNode } from "../ast/index.d.ts";
import type { SourceLocation } from "../diagnostics/index.d.ts";

async function evalSource(source: string, opts?: EvaluatorOpts): Promise<unknown> {
    const document = parse(source).document;
    return new Evaluator(opts).evaluate(document);
}

/**
 * @param {Record<string, string>} files
 * @returns {FileLoader}
 */
function makeLoader(files: Record<string, string>): FileLoader {
    return (specifier) => {
        const source = files[specifier];
        if (source === undefined) {
            throw new Error(`Missing test file ${specifier}`);
        }
        return { id: specifier, source };
    };
}

/**
 * @param {string[]} sources
 * @returns {FileLoader}
 */
function makeSequenceLoader(sources: string[]): FileLoader {
    let calls = 0;
    return (specifier) => {
        const source = sources[calls] ?? "";
        calls += 1;
        return { id: specifier, source };
    };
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
    await assert.rejects(evalSource(source, opts), matcher);
}

/**
 * @param {unknown} error
 * @param {C} code
 * @returns {ErrorParams[C]}
 */
function expectParams<C extends ErrorCode>(error: unknown, code: C): ErrorParams[C] {
    const failure = error as BconfError<C>;
    assert.ok(failure instanceof BconfError);
    assert.equal(failure.code, code);
    return failure.params;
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

describe("Documents", () => {
    test("evaluates empty documents and empty statements", async () => {
        assert.deepEqual(await evalSource(""), {});
        assert.deepEqual(await evalSource("   \n\t\n// only a comment\n"), {});
        assert.deepEqual(await evalSource(";;;\na = 1;;;\n;;;"), { a: 1 });
    });
});

describe("File evaluation", () => {
    test("reparses a file when the loader returns different source", async () => {
        const evaluator = new Evaluator({ loadFile: makeSequenceLoader(["v = 1", "v = 2"]) });

        assert.deepEqual(await evaluator.load("config"), { v: 1 });
        assert.deepEqual(await evaluator.load("config"), { v: 2 });
    });

    test("evaluates a shared file concurrently without a false circular error", async () => {
        const files: Record<string, string> = {
            a: '@import "shared"\na = 1',
            b: '@import "shared"\nb = 1',
            shared: "@wait\nshared = true",
        };
        const evaluator = new Evaluator({
            loadFile: makeLoader(files),
            directives: {
                wait: async (): Promise<undefined> => {
                    await delay(10);
                    return undefined;
                },
            },
        });

        const [first, second] = await Promise.all([evaluator.load("a"), evaluator.load("b")]);

        assert.deepEqual(first, { shared: true, a: 1 });
        assert.deepEqual(second, { shared: true, b: 1 });
    });

    test("evaluates the same file concurrently from a directive", async () => {
        const files: Record<string, string> = { "/shared": "shared = true" };
        const evaluator = new Evaluator({
            filename: "/main",
            loadFile: makeLoader(files),
            directives: {
                twice: async (_args, ctx): Promise<DirectiveResult> => {
                    const results = await Promise.all([
                        ctx.evaluateFile("/shared"),
                        ctx.evaluateFile("/shared"),
                    ]);
                    return createIntLiteralNode(results.length, ctx.loc);
                },
            },
        });

        assert.deepEqual(await evaluator.evaluate(parse("value = @twice").document), {
            value: 2,
        });
    });

    test("loads a file whose own filename was given", async () => {
        const evaluator = new Evaluator({
            filename: "/a",
            loadFile: makeLoader({ "/a": "a = 1" }),
        });

        assert.deepEqual(await evaluator.load("/a"), { a: 1 });
    });

    test("still rejects real circular file evaluation", async () => {
        const files: Record<string, string> = {
            "/a": '@import "/b"',
            "/b": '@import "/a"',
        };
        const evaluator = new Evaluator({ loadFile: makeLoader(files) });

        await assert.rejects(evaluator.load("/a"), (error) => {
            assert.ok(error instanceof BconfError);
            assert.equal(error.code, "eval.circular-file");
            assert.equal(error.message, "Circular file evaluation: /a -> /b -> /a");
            return true;
        });
    });
});

describe("Malformed nodes from custom functions", () => {
    const loc = { offset: 0, row: 1, col: 1 };
    const unknown = { type: "unknown", loc } as unknown as Expression;

    for (const [name, result] of [
        ["an unknown node", unknown],
        ["an array containing an unknown node", createArrayLiteralNode([unknown], loc)],
    ] as const) {
        test(`rejects ${name} returned by a directive`, async () => {
            await assert.rejects(
                evalSource("value = @custom", { directives: { custom: () => result } }),
                (error) => {
                    assert.ok(error instanceof BconfError);
                    assert.equal(error.code, "eval.invalid-node");
                    assert.deepEqual(error.loc, loc);
                    return true;
                },
            );
        });
    }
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
            /Undefined variable/,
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

    test("child assignments shadow parent constants", async () => {
        assert.deepEqual(
            await evalSource(`
                    $$X = 1
                    block { $$X = 2; inner = $$X }
                    outer = $$X
                `),
            { block: { inner: 2 }, outer: 1 },
        );
    });

    test("path writes in a nested block shadow parent variables", async () => {
        assert.deepEqual(
            await evalSource(`
                    $x = { a = 1 }
                    block {
                        $x.a = 2
                        inner = $x.a
                    }
                    outer = $x.a
                `),
            { block: { inner: 2 }, outer: 1 },
        );
    });

    test("appends in a nested block shadow parent variables", async () => {
        assert.deepEqual(
            await evalSource(`
                    $list = [1]
                    block {
                        $list << 2
                        inner = $list
                    }
                    outer = $list
                `),
            { block: { inner: [1, 2] }, outer: [1] },
        );
    });

    test("writes through variable keys at any path position", async () => {
        assert.deepEqual(
            await evalSource(`
                    $c = { $s = 1; nested = { $b = 1 } }
                    $c.$s = 2
                    $c.nested.$b = 3
                    first = $c.$s
                    second = $c.nested.$b
                    a = { $b = 1 }
                    a.$b = 2
                    updated = ref("a.$b")
                `),
            { first: 2, second: 3, a: {}, updated: 2 },
        );
    });

    test("supports append and conditional assignment through variable keys", async () => {
        assert.deepEqual(
            await evalSource(`
                    $c = { $list = [1]; $flag = 1 }
                    $c.$list << 2
                    $c.$flag ?= 2
                    list = $c.$list
                    flag = $c.$flag
                `),
            { list: [1, 2], flag: 1 },
        );
    });

    test("rejects writes to undeclared and constant block variables", async () => {
        await rejectSource("$c = { value = 1 }; $c.$missing = 2", /Undefined variable/);
        await rejectSource("$c = { $$K = 1 }; $c.$$K = 2", /Cannot modify constant/);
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

    test("variable copies do not share nested values", async () => {
        assert.deepEqual(
            await evalSource(`
                    $a = { k = 1 }
                    $b = $a
                    $b.k = 2
                    original = $a.k
                    copy = $b.k
                `),
            { original: 1, copy: 2 },
        );
    });

    test("rejects reassignment and nested modification of constants", async () => {
        await assert.rejects(
            evalSource(`
                    $$x = 1
                    $$x = 2
                `),
            BconfError,
        );

        await assert.rejects(
            evalSource(`
                    $$cfg = { port = 8080 }
                    $$cfg.port = 443
                `),
            BconfError,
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
            /Embedded value must be a primitive value/,
        );

        await rejectSource(
            `
                    $items = [1, 2]
                    bad = "Value: \${$items}"
                `,
            /Embedded value must be a primitive value/,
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

    test("reassigning an early key keeps its position in large blocks", async () => {
        const result = (await evalSource(`
                    k0 = 0
                    k1 = 1
                    k2 = 2
                    k3 = 3
                    k4 = 4
                    k5 = 5
                    k6 = 6
                    k7 = 7
                    k8 = 8
                    k9 = 9
                    k10 = 10
                    k11 = 11
                    k0 = 100
                `)) as Record<string, unknown>;

        assert.deepEqual(result, {
            k0: 100,
            k1: 1,
            k2: 2,
            k3: 3,
            k4: 4,
            k5: 5,
            k6: 6,
            k7: 7,
            k8: 8,
            k9: 9,
            k10: 10,
            k11: 11,
        });
        assert.deepEqual(Object.keys(result).slice(0, 2), ["k0", "k1"]);
        assert.equal(Object.keys(result).length, 12);
    });

    test("appends and conditional assignments target existing keys in large blocks", async () => {
        assert.deepEqual(
            await evalSource(`
                    k0 = 0
                    k1 = 1
                    k2 = 2
                    k3 = 3
                    k4 = 4
                    k5 = 5
                    k6 = 6
                    k7 = 7
                    k8 = 8
                    list << 1
                    k0 ?= 99
                    missing ?= 7
                    list << 2
                `),
            {
                k0: 0,
                k1: 1,
                k2: 2,
                k3: 3,
                k4: 4,
                k5: 5,
                k6: 6,
                k7: 7,
                k8: 8,
                list: [1, 2],
                missing: 7,
            },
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

            await rejectSource("value = invalid()", /must return a value/, {
                modifiers: {
                    // @ts-expect-error intentionally forcing the incorrect type
                    invalid: (_args, ctx) => createIdentifierNode("invalid", ctx.loc),
                },
            });
        });

        test("rejects null and undefined modifier results at the call location", async () => {
            await Promise.all(
                [null, undefined].map((result) =>
                    assert.rejects(
                        evalSource("value = invalid()", {
                            modifiers: {
                                // @ts-expect-error intentionally forcing the incorrect type
                                invalid: () => result,
                            },
                        }),
                        (error) => {
                            assert.ok(error instanceof BconfError);
                            assert.equal(error.code, "eval.invalid-result");
                            assert.deepEqual(error.loc, { offset: 8, row: 1, col: 9 });
                            return true;
                        },
                    ),
                ),
            );
        });

        test("throws for unknown modifiers", async () => {
            await assert.rejects(evalSource("value = nope()"), /Unknown modifier/);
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
            await assert.rejects(evalSource("@nope"), /Unknown directive/);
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

            await rejectSource("@array", /must return a statement/, {
                directives: {
                    array: (_args, ctx) =>
                        createArrayLiteralNode(
                            [createIntLiteralNode(3, ctx.loc), createIntLiteralNode(4, ctx.loc)],
                            ctx.loc,
                        ),
                },
            });
            await rejectSource("@null", /must return a statement/, {
                directives: { null: (_args, ctx) => createNullLiteralNode(ctx.loc) },
            });
            await rejectSource("value = @keyValue", /must return a value node/, {
                directives: {
                    keyValue: (_args, ctx) =>
                        makeEntry("fromKeyValue", createIntLiteralNode(3, ctx.loc), ctx.loc),
                },
            });
        });

        test("rejects null and primitive statement directive results", async () => {
            await Promise.all(
                [null, 42].map((result) =>
                    assert.rejects(
                        evalSource("@invalid", {
                            directives: {
                                // @ts-expect-error intentionally forcing the incorrect type
                                invalid: () => result,
                            },
                        }),
                        (error) => {
                            assert.ok(error instanceof BconfError);
                            assert.equal(error.code, "eval.invalid-result");
                            assert.deepEqual(error.loc, { offset: 0, row: 1, col: 1 });
                            return true;
                        },
                    ),
                ),
            );
        });

        test("rejects null and primitive value directive results", async () => {
            await Promise.all(
                [null, 42].map((result) =>
                    assert.rejects(
                        evalSource("value = @invalid", {
                            directives: {
                                // @ts-expect-error intentionally forcing the incorrect type
                                invalid: () => result,
                            },
                        }),
                        (error) => {
                            assert.ok(error instanceof BconfError);
                            assert.equal(error.code, "eval.invalid-result");
                            assert.deepEqual(error.loc, { offset: 8, row: 1, col: 9 });
                            return true;
                        },
                    ),
                ),
            );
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
                /Undefined variable/,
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
                /Undefined variable/,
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
                /Spread source must be a block/,
            );

            await rejectSource(
                `
                        $cfg = { a = 1 }
                        arr = [...$cfg]
                    `,
                /Spread source must be an array/,
            );

            await rejectSource(
                `
                        $label = "x"
                        arr = [...$label]
                    `,
                /Spread source must be an array/,
            );

            await rejectSource(
                `
                        $label = "x"
                        block { ...$label }
                    `,
                /Spread source must be a block/,
            );

            await rejectSource(
                `
                        $cfg = {}
                        value = all(...$cfg)
                    `,
                /Spread source must be an array/,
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
    test("reports key path syntax errors without a duplicated location", async () => {
        await assert.rejects(evalSource('value = ref("x..y")'), (error) => {
            assert.ok(error instanceof BconfError);
            assert.equal(
                error.message,
                "Invalid key path `x..y`: Expected a key but found `.` at 1:9",
            );
            return true;
        });
    });

    test("rejects bad syntax in key segments with the segment location", async () => {
        const cases = [
            { source: "a. = 1", offset: 3 },
            { source: '"a${}" = 1', offset: 4 },
        ];

        await Promise.all(
            cases.map(({ source, offset }) => {
                const document = parse(source, { recover: true }).document;
                return assert.rejects(new Evaluator().evaluate(document), (error) => {
                    assert.ok(error instanceof BconfError);
                    assert.equal(error.code, "eval.invalid-syntax");
                    assert.equal(error.loc?.offset, offset);
                    return true;
                });
            }),
        );
    });

    test("rejects bad syntax nodes", async () => {
        await assert.rejects(() => {
            const document = parse("value = ", { recover: true }).document;
            return new Evaluator().evaluate(document);
        }, /Cannot evaluate.*invalid syntax/);
    });

    test("reports undefined keys for missing block entries", async () => {
        await assert.rejects(evalSource("$cfg = { a = 1 }\nvalue = $cfg.missing"), (error) => {
            assert.deepEqual(expectParams(error, "eval.undefined-key"), { path: "missing" });
            return true;
        });
    });

    test("reports type mismatches for indexed and accessed values", async () => {
        await assert.rejects(evalSource("$x = 1\nvalue = $x[0]"), (error) => {
            const params = expectParams(error, "eval.type-mismatch");
            assert.equal(params.subject, "Value indexed with `0`");
            assert.equal(params.expected, "an array");
            return true;
        });

        await assert.rejects(evalSource("$x = 1\nvalue = $x.a"), (error) => {
            const params = expectParams(error, "eval.type-mismatch");
            assert.equal(params.subject, "Value accessed with `a`");
            assert.equal(params.expected, "a block");
            return true;
        });
    });

    test("reports type mismatches for assignment targets", async () => {
        await assert.rejects(evalSource("$x = 1\n$x[0] = 2"), (error) => {
            const params = expectParams(error, "eval.type-mismatch");
            assert.equal(params.subject, "Assignment target");
            assert.equal(params.expected, "an array");
            return true;
        });

        await assert.rejects(evalSource("$x = 1\n$x.a = 2"), (error) => {
            const params = expectParams(error, "eval.type-mismatch");
            assert.equal(params.subject, "Assignment target");
            assert.equal(params.expected, "a block");
            return true;
        });
    });

    test("reports unknown directives with their name", async () => {
        await assert.rejects(evalSource("@nope"), (error) => {
            assert.deepEqual(expectParams(error, "eval.unknown-directive"), { name: "@nope" });
            return true;
        });
    });

    test("wraps directive throws with the directive name", async () => {
        await assert.rejects(
            evalSource("@boom", {
                directives: {
                    boom() {
                        throw new Error("kaboom");
                    },
                },
            }),
            (error) => {
                assert.deepEqual(expectParams(error, "eval.function-threw"), {
                    kind: "directive",
                    name: "@boom",
                    message: "kaboom",
                });
                return true;
            },
        );
    });
});
