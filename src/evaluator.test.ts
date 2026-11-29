import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parse } from "./parser.js";
import { EvaluationError, evaluate } from "./evaluator.js";
import {
    createBlockLiteralNode,
    createDocumentNode,
    createIdentifierNode,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    createStringLiteralNode,
    createTextChunk,
} from "./nodes.js";
import type {
    DirectiveResult,
    EvaluatedValue,
    EvaluationContext,
    EvaluatorOpts,
    Expression,
    FileLoader,
    IdentifierNode,
    KeyValueNode,
    SourceLocation,
} from "./types.js";

const location: SourceLocation = { offset: 0, row: 1, col: 0 };

async function evalSource(source: string, opts?: EvaluatorOpts): Promise<unknown> {
    return evaluate(parse(source), opts);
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

/**
 * @param {EvaluatedValue[]} args
 * @returns {EvaluatedValue}
 */
function syncModifier(args: EvaluatedValue[]): EvaluatedValue {
    const value = args[0];
    assert.ok(value);
    return makeString(`sync:${value.type}`, location);
}

/**
 * @param {EvaluatedValue[]} args
 * @returns {Promise<EvaluatedValue>}
 */
async function asyncModifier(args: EvaluatedValue[]): Promise<EvaluatedValue> {
    const value = args[0];
    assert.ok(value);
    return makeString(`async:${value.type}`, location);
}

/**
 * @param {unknown[]} _args
 * @param {EvaluationContext} ctx
 * @returns {DirectiveResult}
 */
function addDirective(_args: unknown[], ctx: EvaluationContext): DirectiveResult {
    return createBlockLiteralNode(
        [makeEntry("added", createIntLiteralNode(42, ctx.loc), ctx.loc)],
        ctx.loc,
    );
}

/**
 * @param {unknown[]} _args
 * @param {EvaluationContext} ctx
 * @returns {DirectiveResult}
 */
function documentDirective(_args: unknown[], ctx: EvaluationContext): DirectiveResult {
    return createDocumentNode(
        [makeEntry("fromDoc", createIntLiteralNode(7, ctx.loc), ctx.loc)],
        ctx.loc,
    );
}

/**
 * @param {unknown[]} _args
 * @param {EvaluationContext} ctx
 * @returns {DirectiveResult}
 */
function valueDirective(_args: unknown[], ctx: EvaluationContext): DirectiveResult {
    return createIntLiteralNode(9, ctx.loc);
}

/**
 * @param {EvaluatedValue[]} _args
 * @param {EvaluationContext} ctx
 * @returns {EvaluatedValue}
 */
function readStateModifier(_args: EvaluatedValue[], ctx: EvaluationContext): EvaluatedValue {
    const marker = ctx.state.marker;
    return makeString(typeof marker === "string" ? marker : "missing", ctx.loc);
}

/**
 * @param {(IdentifierNode | Expression)[]} args
 * @param {EvaluationContext} ctx
 * @returns {Promise<DirectiveResult>}
 */
async function withStateDirective(
    args: (IdentifierNode | Expression)[],
    ctx: EvaluationContext,
): Promise<DirectiveResult> {
    ctx.state.marker = "shared";
    const arg = args[0];

    if (arg === undefined || arg.type === "identifier") {
        return undefined;
    }

    return ctx.evaluate(arg);
}

describe("Evaluation", () => {
    test("evaluates primitives and strings", async () => {
        assert.deepEqual(
            await evalSource(`
                a = 1
                b = 1.5
                c = true
                d = null
                e = "hello"
            `),
            { a: 1, b: 1.5, c: true, d: null, e: "hello" },
        );
    });

    test("evaluates embedded values", async () => {
        assert.deepEqual(
            await evalSource(`
                $name = "world"
                greeting = "Hello, \${$name}!"
            `),
            { greeting: "Hello, world!" },
        );
    });

    test("supports last-assign-wins, conditional assignment, and append", async () => {
        assert.deepEqual(
            await evalSource(`
                a = 1
                a = 2
                b ?= 1
                b ?= 2
                c << 1
                c << 2
                d = 1
                d << 2
            `),
            { a: 2, b: 1, c: [1, 2], d: [2] },
        );
    });

    test("evaluates dotted keys and array indexes", async () => {
        assert.deepEqual(
            await evalSource(`
                a.b.c = 1
                arr[0] = "first"
                arr[2] = "third"
                multi[1][1] = "nested"
            `),
            {
                a: { b: { c: 1 } },
                arr: ["first", null, "third"],
                multi: [null, [null, "nested"]],
            },
        );
    });

    test("evaluates negative array indexes", async () => {
        assert.deepEqual(
            await evalSource(`
                arr[0] = 1
                arr[1] = 2
                arr[-2] = 3
            `),
            { arr: [3, 2] },
        );
    });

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

    test("arrays and spreads evaluate in order", async () => {
        assert.deepEqual(
            await evalSource(`
                $items = [2, 3]
                values = [1, ...$items, 4]
            `),
            { values: [1, 2, 3, 4] },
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

    test("resolvers are lazy and evaluate left to right", async () => {
        assert.deepEqual(
            await evalSource(`
                value = (true => "yes" | $undefined)
                fallback = (false => "no" | "fallback")
            `),
            { value: "yes", fallback: "fallback" },
        );
    });

    test("ignores comments", async () => {
        assert.deepEqual(
            await evalSource(`
                // comment
                a = 1 // trailing
            `),
            { a: 1 },
        );
    });
});

describe("Built-in modifiers", () => {
    test("converts primitive values", async () => {
        assert.deepEqual(
            await evalSource(`
                a = string(42)
                b = int("3.9")
                c = float(5)
                d = bool("")
                e = bool("x")
            `),
            { a: "42", b: 3, c: 5.0, d: false, e: true },
        );
    });

    test("keeps integers and floats distinct for eq()", async () => {
        assert.deepEqual(
            await evalSource(`
                a = eq(1, 1)
                b = eq(1, 1.0)
            `),
            { a: true, b: false },
        );
    });

    test("supports strings, arrays, and blocks", async () => {
        assert.deepEqual(
            await evalSource(`
                $cfg = { host = "localhost"; port = 8080 }
                a = trim("  value  ")
                b = upper("hello")
                c = len([1, 2, 3])
                d = keys($cfg)
                e = entries($cfg)
            `),
            {
                a: "value",
                b: "HELLO",
                c: 3,
                d: ["host", "port"],
                e: [
                    ["host", "localhost"],
                    ["port", 8080],
                ],
            },
        );
    });

    test("supports numeric and equality modifiers", async () => {
        assert.deepEqual(
            await evalSource(`
                a = min(3, 1, 2)
                b = max(-1, 2, 1)
                c = clamp(10, 1, 5)
                d = lt(1, 2)
                e = not(false)
                f = all(true, true)
                g = some(false, true)
                h = coalesce(null, "fallback")
                i = eq(min(3, 1, 2), 1)
                j = eq(clamp(10, 1, 5), 5)
                k = eq(max(1, 2.0), 2)
            `),
            {
                a: 1,
                b: 2,
                c: 5,
                d: true,
                e: true,
                f: true,
                g: true,
                h: "fallback",
                i: true,
                j: true,
                k: false,
            },
        );
    });

    test("supports ref, defined, and env", async () => {
        assert.deepEqual(
            await evalSource(
                `
                    server.host = "localhost"
                    a = ref("server.host")
                    b = defined("server.host")
                    c = defined("server.missing")
                    d = env("APP_ENV")
                `,
                { env: { APP_ENV: "prod" } },
            ),
            { server: { host: "localhost" }, a: "localhost", b: true, c: false, d: "prod" },
        );
    });

    test("throws when an environment variable is missing", async () => {
        await assert.rejects(evalSource(`value = env("MISSING")`, { env: {} }), EvaluationError);
    });

    test("throws for unknown modifiers", async () => {
        await assert.rejects(evalSource("value = nope()"), /Unknown modifier nope/);
    });
});

describe("Registries and directives", () => {
    test("supports synchronous and asynchronous custom modifiers", async () => {
        assert.deepEqual(
            await evalSource(
                `
                    a = sync("x")
                    b = async(1)
                `,
                { modifiers: { sync: syncModifier, async: asyncModifier } },
            ),
            { a: "sync:string", b: "async:int" },
        );
    });

    test("merges blocks returned by statement directives", async () => {
        assert.deepEqual(
            await evalSource("@add\nvalue = 1", {
                directives: { add: addDirective },
            }),
            { added: 42, value: 1 },
        );
    });

    test("merges documents returned by statement directives", async () => {
        assert.deepEqual(
            await evalSource("@doc\nvalue = 1", {
                directives: { doc: documentDirective },
            }),
            { fromDoc: 7, value: 1 },
        );
    });

    test("uses expression nodes returned by value directives", async () => {
        assert.deepEqual(
            await evalSource("value = @answer", {
                directives: { answer: valueDirective },
            }),
            { value: 9 },
        );
    });

    test("shares decorated state with nested evaluation", async () => {
        const state: Record<string, unknown> = {};

        assert.deepEqual(
            await evalSource("value = @withState readState()", {
                state,
                modifiers: { readState: readStateModifier },
                directives: { withState: withStateDirective },
            }),
            { value: "shared" },
        );

        assert.deepEqual(state, { marker: "shared" });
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
});

describe("File directives", () => {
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
});

describe("Evaluation errors", () => {
    test("rejects bad syntax nodes", async () => {
        await assert.rejects(
            evaluate(parse("value = ", { recover: true })),
            /Cannot evaluate invalid syntax/,
        );
    });

    test("rejects undefined variables", async () => {
        await assert.rejects(evalSource("value = $missing"), /Undefined variable/);
    });
});
