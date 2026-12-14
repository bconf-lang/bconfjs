import { describe, expect, test } from "vitest";
import { BconfError } from "../diagnostics/index.js";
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
    test("supports boolean and block shorthand", async () => {
        expect(
            await evalSource(`
                    enabled
                    config { host = "localhost" }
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
        test("skips conditional assignments when the target exists", async () => {
            expect(
                await evalSource(`
                        b ?= 1
                        b ?= 2
                    `),
            ).toStrictEqual({ b: 1 });
        });

        test("appends values with the push operator", async () => {
            expect(
                await evalSource(`
                        c << 1
                        c << 2
                        d = 1
                        d << 2
                    `),
            ).toStrictEqual({ c: [1, 2], d: [2] });
        });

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
                            arr[0] = 1
                            arr[0] ?= env("MISSING")
                            arr[1] ?= "second"
                            missing.value ?= "created"
                            cfg_missing = $cfg.missing
                        `,
                    { env: {} },
                ),
            ).toStrictEqual({
                server: { port: 8080 },
                arr: [1, "second"],
                missing: { value: "created" },
                cfg_missing: "fallback",
            });
        });

        test("conditional assignment is lazy in variable declarations", async () => {
            const files = {
                "/config.bconf": `@export { $y = 1; $y ?= env("MISSING"); $x ?= "fallback" }`,
            };

            expect(
                await evalSource(
                    `
                            @import "/config.bconf"
                            value = $x
                            kept = $y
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
                        arr[0] = null
                        arr[0] ?= 2
                        missing[0] ?= "x"
                    `),
            ).toStrictEqual({ a: null, arr: [null], missing: ["x"] });
        });
    });

    test("appends through variables and block keys", async () => {
        expect(
            await evalSource(`
                    $ports << 8080
                    $ports << 443
                    ports = $ports
                    list << 1
                    list << 2
                    scalar = 1
                    scalar << 2
                `),
        ).toStrictEqual({ ports: [8080, 443], list: [1, 2], scalar: [2] });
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
                    a."b".c = 1
                    a.d = 2
                    before = ref("a")
                    a = { c = 321 }
                    after = ref("a")
                `),
        ).toStrictEqual({
            a: { c: 321 },
            before: { b: { c: 1 }, d: 2 },
            after: { c: 321 },
        });
    });

    test("handles positive, negative, padded, and multidimensional indexes", async () => {
        expect(
            await evalSource(`
                    foo[0] = "first"
                    foo[1] = "second"
                    foo[+1] = "second"
                    foo[4] = "third"
                    foo[-2] = "fourth"
                    foo[-7] = "fifth"
                    multi[1][1] = "nested"
                `),
        ).toStrictEqual({
            foo: ["fifth", null, "first", "second", null, "fourth", "third"],
            multi: [null, [null, "nested"]],
        });
    });

    test("limits how many items an index can add", async () => {
        const { a, b } = (await evalSource("a[999999] = 1\nb[-1000000] = 1")) as {
            a: unknown[];
            b: unknown[];
        };
        expect([a.length, a.at(-1)]).toStrictEqual([1_000_000, 1]);
        expect([b.length, b[0]]).toStrictEqual([1_000_000, 1]);

        // The limit is on what is added, not on the length of the array.
        const grown = (await evalSource("a[999999] = 1\na[1999999] = 1")) as { a: unknown[] };
        expect(grown.a).toHaveLength(2_000_000);

        const cases = [
            ["1000000", "1000000"],
            ["-1000001", "-1000001"],
            ["300000000", "300000000"],
            ["9".repeat(400), "Infinity"],
        ];
        for (const [index, shown] of cases) {
            // oxlint-disable-next-line no-await-in-loop -- one large array at a time
            const error = await getRejection(evalSource(`x[${index}] = 1`));
            expect(error.code).toBe("eval.invalid-key");
            expect(error.message).toBe(
                `Array index ${shown} adds more than 1000000 items to an array of length 0 at 1:2`,
            );
        }
    });

    test("treats __proto__ as an ordinary key", async () => {
        expect(await evalSource("__proto__ { x = 1 }")).toStrictEqual(
            JSON.parse(String.raw`{"__proto__":{"x":1}}`),
        );
        expect(await evalSource("a.__proto__.x = 1")).toStrictEqual(
            JSON.parse(String.raw`{"a":{"__proto__":{"x":1}}}`),
        );

        const result = (await evalSource('"__proto__" { y = 2 }')) as Record<string, object>;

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
    test("variables are scoped, copied, and excluded from output", async () => {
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

    test("block-local appends do not mutate outer variables", async () => {
        expect(
            await evalSource(`
                    $list = [1]
                    $child = {
                        $list << 2
                        local = $list
                    }
                    outer = $list
                    inner = $child.local
                `),
        ).toStrictEqual({ outer: [1], inner: [2] });
    });

    test("copies constants and supports mutable nested assignment", async () => {
        expect(
            await evalSource(`
                    $$CONFIG = { port = 8080 }
                    server.port = $$CONFIG.port
                    $mutable = $$CONFIG
                    $mutable.port = 443
                    a = $mutable.port
                    b = $$CONFIG.port
                `),
        ).toStrictEqual({ server: { port: 8080 }, a: 443, b: 8080 });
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
        expect(
            await evalSource(`
                    $x = 1
                    block { $x = 2; inner = $x }
                    outer = $x
                `),
        ).toStrictEqual({ block: { inner: 2 }, outer: 1 });
    });

    test("child assignments shadow parent constants", async () => {
        expect(
            await evalSource(`
                    $$X = 1
                    block { $$X = 2; inner = $$X }
                    outer = $$X
                `),
        ).toStrictEqual({ block: { inner: 2 }, outer: 1 });
    });

    test("path writes in a nested block shadow parent variables", async () => {
        expect(
            await evalSource(`
                    $x = { a = 1 }
                    block {
                        $x.a = 2
                        inner = $x.a
                    }
                    outer = $x.a
                `),
        ).toStrictEqual({ block: { inner: 2 }, outer: 1 });
    });

    test("appends in a nested block shadow parent variables", async () => {
        expect(
            await evalSource(`
                    $list = [1]
                    block {
                        $list << 2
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

    test("supports append and conditional assignment through variable keys", async () => {
        expect(
            await evalSource(`
                    $c = { $list = [1]; $flag = 1 }
                    $c.$list << 2
                    $c.$flag ?= 2
                    list = $c.$list
                    flag = $c.$flag
                `),
        ).toStrictEqual({ list: [1, 2], flag: 1 });
    });

    test("rejects writes to undeclared and constant block variables", async () => {
        await rejectSource("$c = { value = 1 }; $c.$missing = 2", /Undefined variable/);
        await rejectSource("$c = { $$K = 1 }; $c.$$K = 2", /Cannot modify constant/);
    });

    test("a path does not reach variables outside the block it leads to", async () => {
        const source = "$x = 1\n$block = { $own = 2 }\nblock = { key = 3 }\n";

        await rejectSource(`${source}value = $block.$x`, /Undefined variable `\$x`/);
        await rejectSource(`${source}block.$x ?= 4`, /Undefined variable `\$x`/);
        await rejectSource(`${source}block.$x = 4`, /Undefined variable `\$x`/);
        expect(await evalSource(`${source}value = $block.$own`)).toStrictEqual({
            block: { key: 3 },
            value: 2,
        });
    });

    test("assigns through mutable variable paths", async () => {
        expect(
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
        ).toStrictEqual({ arr_value: [null, "one"], port: 443, tls: true });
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
    });

    test("variable copies do not share nested values", async () => {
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

    test("rejects reassignment and nested modification of constants", async () => {
        await expect(
            evalSource(`
                    $$x = 1
                    $$x = 2
                `),
        ).rejects.toBeInstanceOf(BconfError);

        await expect(
            evalSource(`
                    $$cfg = { port = 8080 }
                    $$cfg.port = 443
                `),
        ).rejects.toBeInstanceOf(BconfError);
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
            "$x = { a = 1 }\nblock { $x.b = 2; inner = $x }\nouter = $x.a",
            { block: { inner: { b: 2 } }, outer: 1 },
        ],
        [
            "an append",
            "$list = [1]\nblock { $list << 2; inner = $list }\nouter = $list",
            { block: { inner: [2] }, outer: [1] },
        ],
        [
            "a fallback",
            "$x = 1\nblock { $x ?= 5; inner = $x }\nouter = $x",
            { block: { inner: 5 }, outer: 1 },
        ],
    ])(
        "declares a new inner variable for %s instead of copying the outer one",
        async (_how, source, expected) => {
            expect(await evalSource(source)).toStrictEqual(expected);
        },
    );

    test("reads the outer variable while evaluating a shadowing assignment", async () => {
        expect(
            await evalSource(`
                    $x = { a = 1 }
                    block {
                        $x = $x.a
                        inner = $x
                    }
                    outer = $x.a
                `),
        ).toStrictEqual({ block: { inner: 1 }, outer: 1 });
    });

    test.each([
        ["a path", "$x.a = 1", "value = $x", { a: 1 }],
        ["an index path", "$x[2] = 1", "value = $x", [null, null, 1]],
        ["an append", "$x << 1", "value = $x", [1]],
        ["a fallback", "$x ?= 1", "value = $x", 1],
        ["a path append", "$x.a << 1", "value = $x", { a: [1] }],
        ["a constant append", "$$LIST << 1", "value = $$LIST", [1]],
        ["a constant path", "$$CONFIG.port = 8080", "value = $$CONFIG.port", 8080],
    ])(
        "declares a variable with %s and nothing declared first",
        async (_how, assignment, read, expected) => {
            expect(await evalSource(`${assignment}\n${read}`)).toStrictEqual({ value: expected });
        },
    );

    test.each([
        ["a reassignment", "$$C = 1\n$$C = 2"],
        ["a write through a path", "$$C = { }\n$$C.port = 1"],
        ["an append", "$$C = [1]\n$$C << 2"],
        ["an append through a path", "$$C = { list = [] }\n$$C.list << 1"],
        ["a fallback that would add", "$$C = { }\n$$C.new ?= 1"],
    ])("rejects %s to a constant in the block", async (_how, source) => {
        await rejectSource(source, /constant/i);
    });

    test("allows a fallback that does not change a constant", async () => {
        expect(
            await evalSource(`
                    $$C = { port = 1 }
                    $$C.port ?= 2
                    value = $$C.port
                `),
        ).toStrictEqual({ value: 1 });
    });

    test("shadows a constant in an outer block with a path", async () => {
        expect(
            await evalSource(`
                    $$C = 1
                    block { $$C.a = 1; inner = $$C.a }
                    outer = $$C
                `),
        ).toStrictEqual({ block: { inner: 1 }, outer: 1 });
    });

    test.each([
        ["a scalar", "$x = 1\n$x.a = 2", { a: 2 }],
        ["a block", "$x = { a = 1 }\n$x[1] = 2", [null, 2]],
        ["an array", "$x = [1]\n$x.a = 2", { a: 2 }],
    ])("replaces %s on the way with an empty container", async (_how, source, expected) => {
        expect(await evalSource(`${source}\nvalue = $x`)).toStrictEqual({ value: expected });
    });

    test("replaces a scalar behind a variable key on the way", async () => {
        expect(
            await evalSource(`
                    $cfg = { $v = 1 }
                    $cfg.$v.a = 1
                    whole = $cfg.$v
                    value = $cfg.$v.a
                `),
        ).toStrictEqual({ whole: { a: 1 }, value: 1 });
    });

    test.each([
        ["a write", "$cfg.$new = 1"],
        ["an append", "$cfg.$new << 1"],
        ["a fallback", "$cfg.$new ?= 1"],
    ])("rejects %s to an undeclared block variable", async (_how, statement) => {
        await rejectSource(`$cfg = { value = 1 }\n${statement}`, /Undefined variable `\$new`/);
    });

    test("does not change a variable shared by two importing files", async () => {
        const files: Record<string, string> = {
            "/shared": "$state = { list = [1]; port = 80 }\n@export { $state }",
            "/one": '@import "/shared"\n$state.list << 2\n$state.port = 443\nlist = $state.list\nport = $state.port',
            "/two": '@import "/shared"\nlist = $state.list\nport = $state.port',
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
            $base = { $name = "base"; host = "localhost"; inner { $port = 80; open } }
            $list = [$base]
            doc { $name = "doc"; inner { $port = 80 } }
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
                    spread { ...$base }
                    $ref = ref("$base")
                    $base.name = "changed"
                    $base.nested.list << 2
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
                    pairs[1][1].d << 2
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
    test.each([
        {
            name: "a block can read the part of it that is done",
            source: `
                config { a = 1; b = 2 }
                config {
                    b = 3
                    had_a = defined("config.a")
                    c = ref("config.b")
                    copy = ref("config")
                    d = 4
                }
            `,
            expected: {
                config: {
                    b: 3,
                    had_a: false,
                    c: 3,
                    copy: { b: 3, had_a: false, c: 3 },
                    d: 4,
                },
            },
        },
        {
            name: "only the assigned key is emptied",
            source: `
                app { name = "demo"; server { port = 80 } }
                app.server {
                    title = ref("app.name")
                    had_port = defined("app.server.port")
                }
            `,
            expected: { app: { name: "demo", server: { title: "demo", had_port: false } } },
        },
        {
            name: "an array item is emptied and filled in",
            source: `
                servers[0] = { host = "localhost"; url = "http://\${ref("servers[0].host")}" }
            `,
            expected: { servers: [{ host: "localhost", url: "http://localhost" }] },
        },
        {
            name: "array items can read the items before them but not themselves",
            source: `
                list = [1, 2, ref("list[0]")]
                jobs = [{ id = 1 }, { id = 2; needs = ref("jobs[-1].id"); self = defined("jobs[1]") }]
            `,
            expected: {
                list: [1, 2, 1],
                jobs: [{ id: 1 }, { id: 2, needs: 1, self: false }],
            },
        },
        {
            name: "an array does not see its previous value",
            source: 'ports = [80]\nports = [...ref("ports"), 443]',
            expected: { ports: [443] },
        },
        {
            name: "an appended block is not visible until it is done",
            source: 'jobs = [1]\njobs << { first = ref("jobs[0]"); seen = defined("jobs[1]") }',
            expected: { jobs: [1, { first: 1, seen: false }] },
        },
        {
            name: "other values can read the previous value",
            source: 'config { host = "a" }\nconfig = ref("config.host")',
            expected: { config: "a" },
        },
        {
            name: "variables change once their value is done",
            source: `
                $x = { host = "a" }
                $x = { old = $x.host; mid = defined("$x.old"); ...$x }
                $ports = [80]
                $ports = [...$ports, 443]
                x = $x
                ports = $ports
            `,
            expected: { x: { old: "a", mid: false, host: "a" }, ports: [80, 443] },
        },
        {
            name: "a path with a variable in it changes once its value is done",
            source: `
                a { $x = { b = 1 } }
                a.$x.b = { seen = ref("a.$x.b") }
                b = ref("a.$x.b")
            `,
            expected: { a: {}, b: { seen: 1 } },
        },
    ])("$name", async ({ source, expected }) => {
        expect(await evalSource(source)).toStrictEqual(expected);
    });

    test("a copy of a block that is being filled in stays as it was", async () => {
        expect(
            await evalSource(`
                a {
                    list = [1, ref("a"), 2]
                    $copy = ref("a")
                    later = 1
                    copy = $copy
                }
            `),
        ).toStrictEqual({
            a: { list: [1, { list: [1] }, 2], later: 1, copy: { list: [1, { list: [1] }, 2] } },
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

        expect(result).toStrictEqual({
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
        expect(Object.keys(result).slice(0, 2)).toStrictEqual(["k0", "k1"]);
        expect(Object.keys(result).length).toBe(12);
    });

    test("appends and conditional assignments target existing keys in large blocks", async () => {
        expect(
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
        ).toStrictEqual({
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
        });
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

        test("arrays and spreads evaluate in order", async () => {
            expect(
                await evalSource(`
                        $items = [2, 3]
                        values = [1, ...$items, 4]
                    `),
            ).toStrictEqual({ values: [1, 2, 3, 4] });
        });
    });

    describe("Blocks", () => {
        test("spreads variables, literals, modifiers, directives, and resolvers into blocks", async () => {
            expect(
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
                        server {
                            ...$base
                            port = 9000
                        }
                    `),
            ).toStrictEqual({ server: { host: "localhost", port: 9000 } });
        });

        test("block spreads copy final values", async () => {
            expect(
                await evalSource(`
                        $base = { list << 1 }
                        $copy = {
                            ...$base
                            list << 2
                        }
                        list = $copy.list
                    `),
            ).toStrictEqual({ list: [1, 2] });
        });

        test("block spreads do not copy variables", async () => {
            await expect(
                evalSource(`
                        $base = { $secret = 1; public = $secret }
                        copy {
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
                        copy { ...$base }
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
                        server { ...$a; ...$b; port = 4 }
                        server2 { port = 4; ...$a }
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
        expect(
            await evalSource(`
                    // comment
                    a = 1 // trailing
                `),
        ).toStrictEqual({ a: 1 });
    });

    test("ignores comments inside nested structures", async () => {
        expect(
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
        ).toStrictEqual({ a: 1, block: { b: 2 }, arr: [1, 2] });
    });
});

describe("Errors", () => {
    test("reports key path syntax errors without a duplicated location", async () => {
        const error = await getRejection(evalSource('value = ref("x..y")'));
        expect(error.message).toBe("Invalid key path `x..y`: Expected a key but found `.` at 1:16");
    });

    test("rejects bad syntax in keys and strings with its own location", async () => {
        const cases = [
            { source: "a. = 1", offset: 3 },
            { source: '"a${}" = 1', offset: 4 },
            { source: String.raw`"a\q" = 1`, offset: 2 },
            { source: String.raw`a = "b\q"`, offset: 6 },
        ];

        await Promise.all(
            cases.map(async ({ source, offset }) => {
                const document = parseRecovering(source).document;
                const error = await getRejection(new Evaluator().evaluate(document));
                expect(error.code).toBe("eval.invalid-syntax");
                expect(error.loc?.offset).toBe(offset);
            }),
        );
    });

    test("rejects bad syntax nodes", async () => {
        const rejection = (async (): Promise<unknown> => {
            const document = parseRecovering("value = ").document;
            return new Evaluator().evaluate(document);
        })();

        await expect(rejection).rejects.toThrow(/Cannot evaluate.*invalid syntax/);
    });

    test("rejects documents recovered from broken containers", async () => {
        const sources = [
            "a = [1, 2",
            "a = [1, 2\nb = 3\nc = 4",
            "a = [1,\nb = 2",
            "a = [1 2, 3]",
            "a = f(1, 2\nb = 3",
            "a = f([1, 2)\nb = 3",
            "s {\n a = [1, 2\n}\nb = 3",
            's {\n host = "x"\n port = 1',
            "a = [{ b = 1 ]\nc = 2",
            "foo[0 = 1\nb = 2",
            "@use [1, 2\nb = 3",
            'a = "${f(1}"',
        ];

        const opts: EvaluatorOpts = {
            modifiers: { f: (args) => args[0] ?? null },
            directives: {
                async use(args, ctx: FunctionContext): Promise<DirectiveResult> {
                    const expressions = args.filter((arg) => arg.type !== "identifier");
                    await Promise.all(expressions.map((arg) => ctx.evaluate(arg)));

                    return undefined;
                },
            },
        };

        await Promise.all(
            sources.map(async (source) => {
                const document = parseRecovering(source).document;
                const error = await getRejection(new Evaluator(opts).evaluate(document));

                expect(error.code).toBe("eval.invalid-syntax");
            }),
        );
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
});
