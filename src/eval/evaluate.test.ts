import { describe, expect, test } from "vitest";
import { Evaluator } from "./evaluator.js";
import { Parser } from "../parser/parser.js";
import {
    evalSource,
    getRejection,
    makeLoader,
    parseRecovering,
    rejectSource,
} from "../../test/helpers.ts";
import { array, block, entry, int } from "../../test/nodes.ts";
import type { DirectiveResult, EvaluatorOpts, FunctionContext } from "./types.d.ts";

describe("Documents", () => {
    test("evaluates empty documents and empty statements", async () => {
        expect(await evalSource("")).toStrictEqual({});
        expect(await evalSource("   \n\t\n// only a comment\n")).toStrictEqual({});
        expect(await evalSource(";;;\na = 1;;;\n;;;")).toStrictEqual({ a: 1 });
    });
});

describe("Key-value pairs", () => {
    test("supports boolean shorthand and explicit blocks", async () => {
        expect(
            await evalSource(`
                    enabled
                    config = { host = "localhost" }
                `),
        ).toStrictEqual({ enabled: true, config: { host: "localhost" } });
    });

    test("uses last-assign-wins for repeated assignments", async () => {
        expect(
            await evalSource(`
                    a = 1
                    a = 2
                    example = "first"
                    "example" = "second"
                `),
        ).toStrictEqual({ a: 2, example: "second" });
    });

    describe("Assignment operators", () => {
        test("conditional assignment does not evaluate an unused fallback", async () => {
            expect(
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
            ).toStrictEqual({ a: 1, b: 2 });
        });

        test("conditional assignment is lazy for nested paths", async () => {
            expect(
                await evalSource(
                    `
                            server.port = 8080
                            server.port ?= env("MISSING")
                            $cfg = { host = "localhost" }
                            $cfg.host ?= env("MISSING")
                            $cfg.missing ?= "fallback"
                            $cfg.$declared ?= "new"
                            arr = [1]
                            arr[0] ?= env("MISSING")
                            missing.value ?= "created"
                            cfg_missing = $cfg.missing
                            cfg_declared = $cfg.$declared
                        `,
                    { env: {} },
                ),
            ).toStrictEqual({
                server: { port: 8080 },
                arr: [1],
                missing: { value: "created" },
                cfg_missing: "fallback",
                cfg_declared: "new",
            });
        });

        test("conditional assignment rejects missing arrays and indexes", async () => {
            await rejectSource('missing[0] ?= "x"', /Undefined key `missing`/);
            await rejectSource("arr = [1]\narr[1] ?= 2", /Array index 1 is out of bounds/);
            await rejectSource("arr = 1\narr[0] ?= 2", /must be an array/);
        });

        test("conditional assignment is lazy in variable declarations", async () => {
            const files = {
                "/config.bconf": `@export { $y = 1; $y ?= env("MISSING"); $x ?= "fallback" }`,
            };

            expect(
                await evalSource(
                    `
                            $config = @import "/config.bconf"
                            value = $config.$x
                            kept = $config.$y
                        `,
                    { filename: "/main.bconf", loadFile: makeLoader(files), env: {} },
                ),
            ).toStrictEqual({ value: "fallback", kept: 1 });
        });

        test("treats null as defined for conditional assignment", async () => {
            expect(
                await evalSource(`
                        a = null
                        a ?= 1
                        arr = [null]
                        arr[0] ?= 2
                        present ?= "set"
                        present ?= "ignored"
                    `),
            ).toStrictEqual({ a: null, arr: [null], present: "set" });
        });
    });
});

describe("Keys", () => {
    test("evaluates bare, keyword, numeric, unicode, quoted, and variable keys", async () => {
        expect(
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
        ).toStrictEqual({
            true: "yes",
            false: false,
            null: null,
            1234: "numeric",
            例: "unicode",
            example: "second",
            $var: 2,
        });
    });

    test("evaluates identifier examples from the spec", async () => {
        expect(
            await evalSource(
                'key = "value"\nbare-key = "value"\n1234 = "value"\nサーバー設定 = "value"',
            ),
        ).toStrictEqual({
            key: "value",
            "bare-key": "value",
            1234: "value",
            サーバー設定: "value",
        });
        await rejectSource("#port = 8080", /Unexpected character `#`/);
    });

    test("evaluates quoted keys with embedded values and rejects empty resolved keys", async () => {
        expect(
            await evalSource(`
                    $prefix = "prod"
                    "\${$prefix}_name" = "value"
                `),
        ).toStrictEqual({ prod_name: "value" });

        await rejectSource(
            `
                    $empty = ""
                    "\${$empty}" = "value"
                `,
            /Quoted key cannot resolve to an empty string/,
        );
    });

    test("builds dotted keys and replaces block values on assignment", async () => {
        expect(
            await evalSource(`
                    a.b.c = "value"
                    a."b".c = "value"
                    a."b".d = 1
                    before = ref("a")
                    a = { c = 321 }
                    after = ref("a")
                `),
        ).toStrictEqual({
            a: { c: 321 },
            before: { b: { c: "value", d: 1 } },
            after: { c: 321 },
        });
    });

    test("rejects a dotted key through a value that is not a block", async () => {
        const cases: [source: string, reason: string][] = [
            [
                'name = "demo"\nname.first = "value"',
                "Value accessed with `first` must be a block but found a string",
            ],
            [
                "empty = null\nempty.child = 1",
                "Value accessed with `child` must be a block but found null",
            ],
            [
                "items = [1]\nitems.first = 1",
                "Value accessed with `first` must be a block but found an array",
            ],
            [
                "item = 1\nitem.first = 1",
                "Value accessed with `first` must be a block but found int (1)",
            ],
        ];

        for (const [source, reason] of cases) {
            // oxlint-disable-next-line no-await-in-loop -- one small document at a time
            const error = await getRejection(evalSource(source));
            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe(reason);
        }
    });

    test("assigns existing items with positive, negative, and multidimensional indexes", async () => {
        expect(
            await evalSource(`
                    foo = ["first", "second", "third"]
                    foo[1] = "2nd"
                    foo[-1] = "3rd"
                    foo[+0] = "1st"
                    multi = [[1, 2], [3, 4]]
                    multi[1][0] = 0
                    servers = [{ host = "localhost" }]
                    servers[0].port = 8080
                `),
        ).toStrictEqual({
            foo: ["1st", "2nd", "3rd"],
            multi: [
                [1, 2],
                [0, 4],
            ],
            servers: [{ host: "localhost", port: 8080 }],
        });
    });

    test("rejects index assignments that do not refer to existing items", async () => {
        const cases: [source: string, code: string, reason: string][] = [
            [
                'foo = ["first", "second", "third"]\nfoo[3] = "4th"',
                "eval.undefined-key",
                "Array index 3 is out of bounds for an array of length 3",
            ],
            [
                'foo = ["first"]\nfoo[-2] = "0th"',
                "eval.undefined-key",
                "Array index -2 is out of bounds for an array of length 1",
            ],
            ['bar[0] = "first"', "eval.undefined-key", "Undefined key `bar`"],
            [
                'bar = "x"\nbar[0] = "first"',
                "eval.type-mismatch",
                "Value indexed with `0` must be an array but found a string",
            ],
            [
                "multi = [[1, 2]]\nmulti[1][0] = 0",
                "eval.undefined-key",
                "Array index 1 is out of bounds for an array of length 1",
            ],
            [
                "items = [1]\nitems[0].key = 1",
                "eval.type-mismatch",
                "Value accessed with `key` must be a block but found int (1)",
            ],
            [
                'items = ["x"]\nitems[0][0] = 1',
                "eval.type-mismatch",
                "Value indexed with `0` must be an array but found a string",
            ],
        ];

        for (const [source, code, reason] of cases) {
            // oxlint-disable-next-line no-await-in-loop -- one small document at a time
            const error = await getRejection(evalSource(source));
            expect(error.code).toBe(code);
            expect(error.reason).toBe(reason);
        }
    });

    test("treats __proto__ as an ordinary key", async () => {
        expect(await evalSource("__proto__ = { x = 1 }")).toStrictEqual(
            JSON.parse(String.raw`{"__proto__":{"x":1}}`),
        );
        expect(await evalSource("a.__proto__.x = 1")).toStrictEqual(
            JSON.parse(String.raw`{"a":{"__proto__":{"x":1}}}`),
        );

        const result = (await evalSource('"__proto__" = { y = 2 }')) as Record<string, object>;

        expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
        expect(Object.hasOwn(result, "__proto__")).toBe(true);
        expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.enumerable).toBe(true);
        expect(Object.getPrototypeOf(result["__proto__"])).toBe(Object.prototype);
        expect(Object.keys(result)).toStrictEqual(["__proto__"]);

        const plain: Record<string, unknown> = {};
        expect(plain["x"]).toBe(undefined);
        expect(plain["y"]).toBe(undefined);
    });
});

describe("Variables", () => {
    test("variables can be reassigned, are copied, and stay out of the output", async () => {
        expect(
            await evalSource(`
                    $x = 1
                    first = $x
                    $x = 2
                    second = $x
                    $obj = { nested = 1 }
                    copy = $obj
                    copy.nested = 9
                `),
        ).toStrictEqual({ first: 1, second: 2, copy: { nested: 9 } });
    });

    test("block-local assignments do not mutate outer variables", async () => {
        expect(
            await evalSource(`
                    $list = [1]
                    $child = {
                        $list = [2]
                        local = $list
                    }
                    outer = $list
                    inner = $child.local
                `),
        ).toStrictEqual({ outer: [1], inner: [2] });
    });

    test("does not expose block-local variables to the parent scope", async () => {
        await rejectSource(
            `
                    block = { $inner = 1; value = $inner }
                    leak = $inner
                `,
            /Undefined variable/,
        );
    });

    test("child assignments shadow parent variables", async () => {
        expect(
            await evalSource(`
                    $x = 1
                    block = { $x = 2; inner = $x }
                    outer = $x
                `),
        ).toStrictEqual({ block: { inner: 2 }, outer: 1 });
    });

    test("assignments in a nested block shadow parent variables", async () => {
        expect(
            await evalSource(`
                    $list = [1]
                    block = {
                        $list = [2]
                        inner = $list
                    }
                    outer = $list
                `),
        ).toStrictEqual({ block: { inner: [2] }, outer: [1] });
    });

    test("writes through variable keys at any path position", async () => {
        expect(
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
        ).toStrictEqual({ first: 2, second: 3, a: {}, updated: 2 });
    });

    test("supports conditional assignment through variable keys", async () => {
        expect(
            await evalSource(`
                    $c = { $flag = 1 }
                    $c.$flag ?= 2
                    flag = $c.$flag
                `),
        ).toStrictEqual({ flag: 1 });
    });

    test("declares a block variable behind a variable key on assignment", async () => {
        expect(
            await evalSource(`
                    $c = { value = 1 }
                    $c.$missing = 2
                    $c.$fallback ?= 3
                    first = $c.$missing
                    second = $c.$fallback
                `),
        ).toStrictEqual({ first: 2, second: 3 });
    });

    test("a path does not reach variables outside the block it leads to", async () => {
        const source = "$x = 1\n$block = { $own = 2 }\nblock = { key = 3 }\n";

        await rejectSource(`${source}value = $block.$x`, /Undefined variable `\$x`/);
        expect(
            await evalSource(`${source}block.$x = 4
                    block.$x ?= 5
                    inside = ref("block.$x")
                    outer = $x`),
        ).toStrictEqual({
            block: { key: 3 },
            inside: 4,
            outer: 1,
        });
        expect(await evalSource(`${source}value = $block.$own`)).toStrictEqual({
            block: { key: 3 },
            value: 2,
        });
    });

    test("assigns through mutable variable paths", async () => {
        expect(
            await evalSource(`
                    $arr = ["zero"]
                    $arr[0] = "one"
                    $cfg = { port = 8080 }
                    $cfg.port = 443
                    $cfg.tls = { enabled = true }
                    arr_value = $arr
                    port = $cfg.port
                    tls = $cfg.tls.enabled
                `),
        ).toStrictEqual({ arr_value: ["one"], port: 443, tls: true });
    });

    test("writes through the spec variable path example", async () => {
        expect(
            await evalSource(`
                    $config = { $subkey = 123; host = "localhost" }
                    host = $config.host
                    before = $config.$subkey
                    $config.$subkey = 456
                    after = $config.$subkey
                    $config.port = 8080
                    port = $config.port
                `),
        ).toStrictEqual({ host: "localhost", before: 123, after: 456, port: 8080 });
    });

    test("rejects using a variable before it is declared", async () => {
        await rejectSource(
            'server.host = $host\n$host = "localhost"',
            /Undefined variable `\$host`/,
        );
    });

    test("reads variable arrays, negative indexes, and quoted properties", async () => {
        expect(
            await evalSource(`
                    $arr = [1, 2]
                    first = $arr[0]
                    last = $arr[-1]
                    $cfg = { "host name" = "localhost" }
                    host = $cfg."host name"
                `),
        ).toStrictEqual({ first: 1, last: 2, host: "localhost" });
    });

    test("deep-copies nested variable values", async () => {
        expect(
            await evalSource(`
                    $cfg = { nested = { x = 1 } }
                    copy = $cfg
                    copy.nested.x = 2
                    source = $cfg.nested.x
                `),
        ).toStrictEqual({ copy: { nested: { x: 2 } }, source: 1 });

        expect(
            await evalSource(`
                    $a = { k = 1 }
                    $b = $a
                    $b.k = 2
                    original = $a.k
                    copy = $b.k
                `),
        ).toStrictEqual({ original: 1, copy: 2 });
    });

    test("rejects undefined variables", async () => {
        await expect(evalSource("value = $missing")).rejects.toThrow(/Undefined variable/);
    });

    test("locates an undefined variable at its start with end positions on", async () => {
        const source = "value = $missing";
        const document = new Parser(source, { endPositions: true }).parse().document;

        const error = await getRejection(new Evaluator().evaluate(document));

        expect(error.code).toBe("eval.undefined-variable");
        expect(error.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test.each([
        [
            "a path",
            "$x = { a = 1 }\nblock = { $x.b = 2; inner = $x }\nouter = $x.a",
            { block: { inner: { b: 2 } }, outer: 1 },
        ],
        [
            "a value",
            "$list = [1]\nblock = { $list = [2]; inner = $list }\nouter = $list",
            { block: { inner: [2] }, outer: [1] },
        ],
        [
            "a fallback",
            "$x = 1\nblock = { $x ?= 5; inner = $x }\nouter = $x",
            { block: { inner: 5 }, outer: 1 },
        ],
    ])(
        "declares a new inner variable for %s instead of copying the outer one",
        async (_how, source, expected) => {
            expect(await evalSource(source)).toStrictEqual(expected);
        },
    );

    test("conditional assignment shadows an outer variable", async () => {
        expect(
            await evalSource(`
                    $x = 1
                    inner = { $x ?= 2; after = $x }
                    outer = $x
                `),
        ).toStrictEqual({ inner: { after: 2 }, outer: 1 });
    });

    test("reads the outer variable while evaluating a shadowing assignment", async () => {
        expect(
            await evalSource(`
                    $x = { a = 1 }
                    block = {
                        $x = $x.a
                        inner = $x
                    }
                    outer = $x.a
                `),
        ).toStrictEqual({ block: { inner: 1 }, outer: 1 });
    });

    test.each([
        ["a path", "$x.a = 1", "value = $x", { a: 1 }],
        ["a fallback", "$x ?= 1", "value = $x", 1],
    ])(
        "declares a variable with %s and nothing declared first",
        async (_how, assignment, read, expected) => {
            expect(await evalSource(`${assignment}\n${read}`)).toStrictEqual({ value: expected });
        },
    );

    test("rejects an index path through a variable with no value", async () => {
        await rejectSource("$x[0] = 1", /Undefined variable `\$x`/);
    });

    test.each([
        [
            "a scalar",
            "$x = 1\n$x.a = 2",
            "Value accessed with `a` must be a block but found int (1)",
        ],
        [
            "a scalar before an index",
            "$x = 1\n$x[0] = 2",
            "Value indexed with `0` must be an array but found int (1)",
        ],
        [
            "a block",
            "$x = { a = 1 }\n$x[1] = 2",
            "Value indexed with `1` must be an array but found a block",
        ],
        [
            "an array",
            "$x = [1]\n$x.a = 2",
            "Value accessed with `a` must be a block but found an array",
        ],
        ["null", "$x = null\n$x.a = 2", "Value accessed with `a` must be a block but found null"],
    ])("rejects replacing %s on the way", async (_how, source, reason) => {
        const error = await getRejection(evalSource(source));
        expect(error.code).toBe("eval.type-mismatch");
        expect(error.reason).toBe(reason);
    });

    test("rejects replacing a scalar behind a variable key on the way", async () => {
        const error = await getRejection(
            evalSource(`
                    $cfg = { $v = 1 }
                    $cfg.$v.a = 1
                `),
        );
        expect(error.code).toBe("eval.type-mismatch");
        expect(error.reason).toBe("Value accessed with `a` must be a block but found int (1)");
    });

    test("does not change a variable shared by two importing files", async () => {
        const files: Record<string, string> = {
            "/shared": "$state = { list = [1]; port = 80 }\n@export { $state }",
            "/one": '$shared = @import "/shared"\n$shared.$state.list = [1, 2]\n$shared.$state.port = 443\nlist = $shared.$state.list\nport = $shared.$state.port',
            "/two": '$shared = @import "/shared"\nlist = $shared.$state.list\nport = $shared.$state.port',
            "/main": 'one = @import "/one"\ntwo = @import "/two"',
        };

        const evaluator = new Evaluator({ loadFile: makeLoader(files) });

        expect((await evaluator.load("/main")).result).toStrictEqual({
            one: { list: [1, 2], port: 443 },
            two: { list: [1], port: 80 },
        });
    });

    describe("Variables inside copied blocks", () => {
        const base = `
            $base = { $name = "base"; host = "localhost"; inner = { $port = 80; open } }
            $list = [$base]
            doc = { $name = "doc"; inner = { $port = 80 } }
        `;

        test("can be read from the original block", async () => {
            expect(
                await evalSource(`${base}
                        name = $base.$name
                        port = $base.inner.$port
                    `),
            ).toMatchObject({ name: "base", port: 80 });
        });

        test.each([
            ["a variable", "$copy = $base", "$copy.$name"],
            ["a nested block", "$copy = $base", "$copy.inner.$port"],
            ["a path", "$copy = $base.inner", "$copy.$port"],
            ["a block inside a new block", "$copy = { base = $base }", "$copy.base.$name"],
            ["a block spread", "$copy = { ...$base }", "$copy.$name"],
            ["a nested block from a spread", "$copy = { ...$base }", "$copy.inner.$port"],
            [
                "a nested block from an inline spread",
                "$copy = { ...{ a = { $b = 1 } } }",
                "$copy.a.$b",
            ],
            ["an array spread", "$copy = [...$list]", "$copy[0].$name"],
            ["an inline array spread", "$copy = [...[{ $a = 1 }]]", "$copy[0].$a"],
            ["ref()", '$copy = ref("doc")', "$copy.$name"],
            ["ref() to a variable", '$copy = ref("$base")', "$copy.inner.$port"],
            ["a modifier", "$copy = coalesce(null, $base)", "$copy.$name"],
        ])("are left out when copied through %s", async (_how, copy, read) => {
            await expect(evalSource(`${base}\n${copy}`)).resolves.toBeDefined();
            await expect(evalSource(`${base}\n${copy}\nvalue = ${read}`)).rejects.toThrow(
                /Undefined variable/,
            );
        });
    });

    test("changing the original leaves earlier copies alone", async () => {
        expect(
            await evalSource(`
                    $base = { name = "base"; nested = { list = [1] } }
                    $copy = $base
                    spread = { ...$base }
                    $ref = ref("$base")
                    $base.name = "changed"
                    $base.nested.list = [1, 2]
                    $base.nested.added = true
                    name = $copy.name
                    list = $copy.nested.list
                    spread_added = defined("spread.nested.added")
                    ref_added = defined("$ref.nested.added")
                `),
        ).toStrictEqual({
            spread: { name: "base", nested: { list: [1] } },
            name: "base",
            list: [1],
            spread_added: false,
            ref_added: false,
        });
    });

    test("changing values() and entries() results leaves the block alone", async () => {
        expect(
            await evalSource(`
                    $cfg = { a = { b = 1 }; c = { d = [1] } }
                    list = values($cfg)
                    pairs = entries($cfg)
                    list[0].b = 2
                    pairs[1][1].d = [1, 2]
                    $cfg.c.e = true
                    original = $cfg
                `),
        ).toStrictEqual({
            list: [{ b: 2 }, { d: [1] }],
            pairs: [
                ["a", { b: 1 }],
                ["c", { d: [1, 2] }],
            ],
            original: { a: { b: 1 }, c: { d: [1], e: true } },
        });
    });
});

describe("Evaluation order", () => {
    test("evaluates spec examples fully before assigning", async () => {
        expect(
            await evalSource(`
                ports = [80]
                ports = [...ref("ports"), 443]
                $name = "DEMO"
                $name = lower($name)
                $x = { host = "localhost" }
                $x = { ...$x; port = 80 }
                result_name = $name
                result_x = $x
            `),
        ).toStrictEqual({
            ports: [80, 443],
            result_name: "demo",
            result_x: { host: "localhost", port: 80 },
        });
    });

    test("keeps the previous value of a key or variable until its value is done", async () => {
        expect(
            await evalSource(`
                config = { a = 1; b = 2 }
                config = {
                    b = 3
                    had_a = defined("config.a")
                    c = ref("config.b")
                    copy = ref("config")
                    d = 4
                }
                app = { name = "demo"; server = { id = "s1"; port = 80 } }
                title = ref("app.name")
                app.server = {
                    title = ref("app.name")
                    previous = ref("app.server.id")
                    had_port = defined("app.server.port")
                }
                servers = [{ host = "old"; port = 80 }]
                servers[0] = {
                    host = "localhost"
                    url = "http://\${ref("servers[0].host")}"
                }
                direct = { host = "a" }
                direct = ref("direct.host")
                $x = { host = "a" }
                $x = { old = $x.host; mid = defined("$x.old"); ...$x }
                $ports = [80]
                $ports = [...$ports, 443]
                a = { $x = { b = 1 } }
                a.$x.b = { seen = ref("a.$x.b") }
                path_b = ref("a.$x.b")
                x = $x
                ports = $ports
            `),
        ).toStrictEqual({
            config: {
                b: 3,
                had_a: true,
                c: 2,
                copy: { a: 1, b: 2 },
                d: 4,
            },
            app: {
                name: "demo",
                server: { title: "demo", previous: "s1", had_port: true },
            },
            title: "demo",
            servers: [{ host: "localhost", url: "http://old" }],
            direct: "a",
            a: {},
            path_b: { seen: 1 },
            x: { old: "a", mid: false, host: "a" },
            ports: [80, 443],
        });
    });

    test.each([
        ["$y = { a = 1; b = $y.a }", /Undefined variable `\$y`/],
        ["$list = [1, $list[0]]", /Undefined variable `\$list`/],
        ['app = { name = "demo"; title = ref("app.name") }', /Undefined key `app\.name`/],
    ])(
        "rejects reading a container while its value is being evaluated: %s",
        async (source, message) => {
            await rejectSource(source, message);
        },
    );

    test("defined() cannot see a block or array before it is assigned", async () => {
        expect(
            await evalSource(`
                app = {
                    $name = "demo"
                    name = $name
                    has_self = defined("app")
                }
                list = [defined("list")]
            `),
        ).toStrictEqual({ app: { name: "demo", has_self: false }, list: [false] });
    });

    test("handles the spec block assignment and shadowing examples", async () => {
        expect(
            await evalSource(`
                app = {
                    $name = "demo"
                    name = $name
                    server = { id = $name }
                }
                title = ref("app.name")
                app.server = {
                    title = ref("app.name")
                    previous = ref("app.server.id")
                }
                $ports = [80]
                inner = {
                    before = $ports
                    $ports = [...$ports, 443]
                    after = $ports
                }
                outer = $ports
            `),
        ).toStrictEqual({
            app: { name: "demo", server: { title: "demo", previous: "demo" } },
            title: "demo",
            inner: { before: [80], after: [80, 443] },
            outer: [80],
        });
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

        expect(value).not.toBeNull();
        expect(value).toBeTypeOf("object");
        const result = value as Record<string, number>;
        expect(result.a).toBe(1);
        expect(result.b).toBe(1_000_000);
        expect(result.c).toBe(17);
        expect(result.d).toBe(0);
        expect(Object.is(result.d, -0)).toBe(false);
        expect(result.e).toBe(0);
    });
});

describe("Floats", () => {
    test("evaluates float literals", async () => {
        const value = await evalSource(`
                a = 1.5
                b = 5_349.123_456
                c = 1.2e10
                d = -2e-2
                e = -0.0
                f = +0.0
            `);

        expect(value).not.toBeNull();
        expect(value).toBeTypeOf("object");
        const result = value as Record<string, number>;
        expect(result.a).toBe(1.5);
        expect(result.b).toBe(5_349.123_456);
        expect(result.c).toBe(1.2e10);
        expect(result.d).toBe(-2e-2);
        expect(result.e).toBe(0);
        expect(result.f).toBe(0);
    });
});

describe("Booleans", () => {
    test("evaluates boolean literals", async () => {
        expect(
            await evalSource(`
                    a = true
                    b = false
                `),
        ).toStrictEqual({ a: true, b: false });
    });
});

describe("Null", () => {
    test("evaluates null", async () => {
        expect(await evalSource(`a = null`)).toStrictEqual({ a: null });
    });
});

describe("Strings", () => {
    test("evaluates multi-line strings and escape sequences", async () => {
        expect(
            await evalSource(String.raw`
                    message = """hello
world"""
                    escaped = "\" \\ \$ \n \t \u0041 \U0001F600"
                `),
        ).toStrictEqual({
            message: "hello\nworld",
            escaped: '" \\ $ \n \t A 😀',
        });
    });

    test("evaluates raw strings without escapes or embedded values", async () => {
        const source = [
            "path = 'C:\\Users\\me'",
            "pattern = '^\"\\d+\"$'",
            "template = 'Hello, ${name}!'",
            "script = '''It's \"quoted\"'''",
        ].join("\n");

        expect(await evalSource(source)).toStrictEqual({
            path: "C:\\Users\\me",
            pattern: '^"\\d+"$',
            template: "Hello, ${name}!",
            script: 'It\'s "quoted"',
        });
    });

    test("evaluates the multi-line indentation examples from the spec", async () => {
        const source = [
            'message = """',
            "    Hello",
            "      world",
            '    """',
            'indented = """',
            "    Hello",
            '"""',
            'no_newline = """',
            '    Hello"""',
        ].join("\n");

        expect(await evalSource(source)).toStrictEqual({
            message: "Hello\n  world\n",
            indented: "    Hello\n",
            no_newline: "    Hello",
        });
    });

    test("clears whitespace-only lines and normalizes CRLF in indented multi-line strings", async () => {
        const source = 'value = """\r\n    a\r\n\r\n  \t \r\n    b\r\n    """';

        expect(await evalSource(source)).toStrictEqual({ value: "a\n\n\nb\n" });
    });

    test("uses the closing line's whitespace as the indentation", async () => {
        expect(await evalSource('value = """\n    a\n  """')).toStrictEqual({ value: "  a\n" });
    });

    test("applies indentation rules to multi-line raw strings", async () => {
        const source = [
            "script = '''",
            "    #!/bin/sh",
            '    echo "It\'s ${HOME}"',
            "    '''",
        ].join("\n");

        expect(await evalSource(source)).toStrictEqual({
            script: '#!/bin/sh\necho "It\'s ${HOME}"\n',
        });
    });

    test("does not treat escaped or embedded newlines as line starts", async () => {
        const source = [
            '$name = "world"',
            's = """',
            "    a\\nb",
            "    line ${",
            "    $name",
            "} end",
            '    """',
        ].join("\n");

        expect(await evalSource(source)).toStrictEqual({ s: "a\nb\nline world end\n" });
    });

    test("evaluates embedded primitive values and bare dollars", async () => {
        expect(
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
        ).toStrictEqual({
            a: "Hello, world!",
            b: "n=2",
            c: "flag=true",
            d: "none=null",
            price: "$10.99",
        });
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
        expect(
            await evalSource(`
                    $cfg = { $host = "localhost"; port = 8080 }
                    host = $cfg.$host
                    port = $cfg.port
                `),
        ).toStrictEqual({ host: "localhost", port: 8080 });
    });

    test("arrays do not create scopes but block literals do", async () => {
        expect(
            await evalSource(`
                    $x = 1
                    items = [$x, { $x = 2; inner = $x }]
                    outer = $x
                `),
        ).toStrictEqual({ items: [1, { inner: 2 }], outer: 1 });
    });

    test("reassigning a key keeps its position", async () => {
        const result = (await evalSource("a = 1\nb = 2\na = 3")) as Record<string, unknown>;

        expect(Object.entries(result)).toStrictEqual([
            ["a", 3],
            ["b", 2],
        ]);
    });
});

describe("Arrays", () => {
    test("evaluates mixed arrays with trailing commas", async () => {
        expect(
            await evalSource(`
                    $one = 1
                    mixed = [1.2, "hello", true, null, ["a"], { foo = "bar" }, ...[$one],]
                `),
        ).toStrictEqual({ mixed: [1.2, "hello", true, null, ["a"], { foo: "bar" }, 1] });
    });
});

describe("Resolvers", () => {
    test("evaluates unconditional, leading-pipe, conditional, and nested branches", async () => {
        expect(
            await evalSource(`
                    a = ("value")
                    b = (| "a" | "b")
                    $env = "prod"
                    $region = "us-east"
                    $is_prod = true
                    c = (| eq($env, "prod") => (eq($region, "us-east") => "us" | "other") | "fallback")
                    port = ($is_prod => 443 | 8080)
                `),
        ).toStrictEqual({ a: "value", b: "a", c: "us", port: 443 });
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
        expect(
            await evalSource(`
                    a = (true => "yes" | eq($missing, "x") => "no")
                `),
        ).toStrictEqual({ a: "yes" });
    });

    test("does not evaluate later values after a match", async () => {
        expect(
            await evalSource(`
                    a = (true => "yes" | $missing)
                    b = (false => "no" | "fallback")
                `),
        ).toStrictEqual({ a: "yes", b: "fallback" });
    });

    test("supports resolvers inside arrays and modifier arguments", async () => {
        expect(
            await evalSource(`
                    arr = [(true => 1 | 2), 3]
                    value = coalesce((false => null | "fallback"), "x")
                `),
        ).toStrictEqual({ arr: [1, 3], value: "fallback" });
    });
});

describe("Spreads", () => {
    describe("Arrays", () => {
        test("spreads variables, literals, modifiers, directives, and resolvers into arrays", async () => {
            expect(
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
                            array: () => [1, 2],
                        },
                        directives: {
                            array: (_args, ctx) =>
                                array(
                                    [int(3, ctx.loc.offset), int(4, ctx.loc.offset)],
                                    ctx.loc.offset,
                                ),
                        },
                    },
                ),
            ).toStrictEqual({ a: [1, 2, 3, 4], b: [5, 6, 7], c: [1, 2], d: [3, 4], e: [8, 9] });
        });
    });

    describe("Blocks", () => {
        test("spreads variables, literals, modifiers, directives, and resolvers into blocks", async () => {
            expect(
                await evalSource(
                    `
                            $base = { host = "localhost"; port = 8080 }
                            server = {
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
                            block: () => ({ fromModifier: 6 }),
                        },
                        directives: {
                            block: (_args, ctx) =>
                                block(
                                    [
                                        entry(
                                            "fromDirective",
                                            int(5, ctx.loc.offset),
                                            ctx.loc.offset,
                                        ),
                                    ],
                                    ctx.loc.offset,
                                ),
                        },
                    },
                ),
            ).toStrictEqual({
                server: {
                    host: "localhost",
                    port: 9000,
                    tls: true,
                    fromModifier: 6,
                    fromDirective: 5,
                    timeout: 30,
                },
            });
        });

        test("block spreads merge key-values", async () => {
            expect(
                await evalSource(`
                        $base = { host = "localhost"; port = 8080 }
                        server = {
                            ...$base
                            port = 9000
                        }
                    `),
            ).toStrictEqual({ server: { host: "localhost", port: 9000 } });
        });

        test("block spreads copy final values", async () => {
            expect(
                await evalSource(`
                        $base = { list = [1] }
                        $copy = {
                            ...$base
                            list = [...$base.list, 2]
                        }
                        list = $copy.list
                    `),
            ).toStrictEqual({ list: [1, 2] });
        });

        test("block spreads do not copy variables", async () => {
            await expect(
                evalSource(`
                        $base = { $secret = 1; public = $secret }
                        copy = {
                            ...$base
                            leaked = $secret
                        }
                    `),
            ).rejects.toThrow(/Undefined variable/);
        });
    });

    describe("Ordering", () => {
        test("spread values are deep copies", async () => {
            expect(
                await evalSource(`
                        $base = { nested = { x = 1 } }
                        copy = { ...$base }
                        copy.nested.x = 2
                        source = $base.nested.x
                    `),
            ).toStrictEqual({ copy: { nested: { x: 2 } }, source: 1 });
        });

        test("applies spreads in order with last-assign-wins", async () => {
            expect(
                await evalSource(`
                        $a = { host = "localhost"; port = 1 }
                        $b = { port = 2; timeout = 3 }
                        server = { ...$a; ...$b; port = 4 }
                        server2 = { port = 4; ...$a }
                        arr = [...[1, 2], ...[3, 4]]
                    `),
            ).toStrictEqual({
                server: { host: "localhost", port: 4, timeout: 3 },
                server2: { port: 1, host: "localhost" },
                arr: [1, 2, 3, 4],
            });
        });
    });

    describe("Errors", () => {
        test("rejects mismatched and primitive spread sources", async () => {
            await rejectSource(
                `
                        $arr = [1]
                        block = { ...$arr }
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
                        block = { ...$label }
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
    test("ignores comments inside nested structures", async () => {
        expect(
            await evalSource(`
                    a = 1 // trailing
                    block = {
                        // inner comment
                        b = 2
                    }
                    arr = [
                        1, // item comment
                        2,
                    ]
                `),
        ).toStrictEqual({ a: 1, block: { b: 2 }, arr: [1, 2] });
    });
});

describe("Errors", () => {
    test("reports key path syntax errors without a duplicated location", async () => {
        const error = await getRejection(evalSource('value = ref("x..y")'));
        expect(error.message).toBe("Invalid key path `x..y`: Expected a key but found `.` at 1:16");
    });

    test("locates invalid key paths in indented multi-line strings", async () => {
        const marked = 'value = ref("""\n    a.^.b\n    """)';
        const error = await getRejection(evalSource(marked.replace("^", "")));

        expect(error.code).toBe("eval.invalid-key");
        expect(error.reason).toBe("Invalid key path `a..b\\n`: Expected a key but found `.`");
        expect(error.loc?.offset).toBe(marked.indexOf("^"));
    });

    test.each([
        ["a key path", "a. = 1", 3],
        ["an embedded key", '"a${}" = 1', 4],
        ["a key escape", String.raw`"a\q" = 1`, 2],
        ["a string escape", String.raw`a = "b\q"`, 6],
    ])("rejects bad syntax in %s with its own location", async (_kind, source, offset) => {
        const document = parseRecovering(source).document;
        const error = await getRejection(new Evaluator().evaluate(document));
        expect(error.code).toBe("eval.invalid-syntax");
        expect(error.loc?.offset).toBe(offset);
    });

    test("rejects bad syntax nodes", async () => {
        const rejection = (async (): Promise<unknown> => {
            const document = parseRecovering("value = ").document;
            return new Evaluator().evaluate(document);
        })();

        await expect(rejection).rejects.toThrow(/Cannot evaluate.*invalid syntax/);
    });

    test.each([
        "a = [1, 2",
        "a = [1, 2\nb = 3\nc = 4",
        "a = [1,\nb = 2",
        "a = [1 2, 3]",
        "a = f(1, 2\nb = 3",
        "a = f([1, 2)\nb = 3",
        "s = {\n a = [1, 2\n}\nb = 3",
        's = {\n host = "x"\n port = 1',
        "a = [{ b = 1 ]\nc = 2",
        "foo[0 = 1\nb = 2",
        "@use [1, 2\nb = 3",
        'a = "${f(1}"',
    ])("rejects a document recovered from %j", async (source) => {
        const opts: EvaluatorOpts = {
            modifiers: { f: (args) => args[0] ?? null },
            directives: {
                async use(args, ctx: FunctionContext): Promise<DirectiveResult> {
                    const expressions = args.filter((arg) => arg.type !== "word");
                    await Promise.all(expressions.map((arg) => ctx.evaluate(arg)));

                    return undefined;
                },
            },
        };

        const document = parseRecovering(source).document;
        const error = await getRejection(new Evaluator(opts).evaluate(document));

        expect(error.code).toBe("eval.invalid-syntax");
    });

    test("reports undefined keys for missing block entries", async () => {
        const error = await getRejection(evalSource("$cfg = { a = 1 }\nvalue = $cfg.missing"));
        expect(error.code).toBe("eval.undefined-key");
        expect(error.reason).toBe("Undefined key `missing`");
    });

    test("reports type mismatches for indexed and accessed values", async () => {
        {
            const error = await getRejection(evalSource("$x = 1\nvalue = $x[0]"));
            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe("Value indexed with `0` must be an array but found int (1)");
        }

        {
            const error = await getRejection(evalSource("$x = 1\nvalue = $x.a"));
            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe("Value accessed with `a` must be a block but found int (1)");
        }
    });

    test("reports unknown directives with their name", async () => {
        const error = await getRejection(evalSource("@nope"));
        expect(error.code).toBe("eval.unknown-directive");
        expect(error.reason).toBe("Unknown directive `@nope`");
    });

    test("unknown modifiers carry code, location, and filename", async () => {
        const error = await getRejection(evalSource("value = nope(1)", { filename: "main.bconf" }));
        expect(error.code).toBe("eval.unknown-modifier");
        expect(error.filename).toBe("main.bconf");
        expect(error.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test("index out-of-bounds errors include the index and length", async () => {
        const error = await getRejection(evalSource("$arr = [1, 2]\nvalue = $arr[5]"));
        expect(error.code).toBe("eval.undefined-key");
        expect(error.reason).toBe("Array index 5 is out of bounds for an array of length 2");
    });

    test.each([
        [
            "an undefined ref",
            'x = 1\nv = ref("nope")',
            "eval.undefined-key",
            { offset: 10, row: 2, col: 5 },
        ],
        [
            "an undefined key",
            "$a = { b = 1 }\nv = $a.c",
            "eval.undefined-key",
            { offset: 22, row: 2, col: 8 },
        ],
        [
            "an index out of bounds",
            "$a = [1]\nv = $a[3]",
            "eval.undefined-key",
            { offset: 15, row: 2, col: 7 },
        ],
        [
            "an unknown directive",
            "\n @nope",
            "eval.unknown-directive",
            { offset: 2, row: 2, col: 2 },
        ],
        [
            "an undefined variable",
            "x = 1\n  y = $nope",
            "eval.undefined-variable",
            { offset: 12, row: 2, col: 7 },
        ],
    ])("locates %s at its source", async (_what, source, code, loc) => {
        const error = await getRejection(evalSource(source));

        expect(error.code).toBe(code);
        expect(error.loc).toStrictEqual(loc);
    });
});
