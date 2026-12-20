import { describe, expect, test, vi } from "vitest";
import { BconfError } from "../diagnostics/index.js";
import { Evaluator } from "./evaluator.js";
import { ArrayValue, BlockValue, FloatValue, toPlain, typeOf } from "./index.js";
import { Parser } from "../parser/parser.js";
import { evalSource, getRejection, makeLoader, parse, rejectSource } from "../../test/helpers.ts";
import {
    array,
    badExpression,
    badStatement,
    block,
    entry,
    bool,
    directive,
    documentNode,
    embedded,
    float,
    identifier,
    int,
    keyPath,
    keyValue,
    modifier,
    nullLiteral,
    resolver,
    spread,
    string,
    text,
    varKey,
    variable,
} from "../../test/nodes.ts";
import type { SourceLocation } from "../diagnostics/index.d.ts";
import type {
    DirectiveResult,
    EvaluatedValue,
    EvaluatorOpts,
    FunctionContext,
    LoadedFile,
    ModifierFn,
    ResolvedValue,
    Value,
} from "./types.d.ts";
import type { Expression, KeyValueNode, VariablePathNode } from "../parser/ast.d.ts";

// Options with an `@part` directive that returns `source` parsed as a document.
function returningDocument(source: string, filename?: string): EvaluatorOpts {
    const document = new Parser(source, filename === undefined ? {} : { filename }).parse()
        .document;
    return { filename: "/main.bconf", directives: { part: () => document } };
}

function makeString(value: string, start: number): EvaluatedValue {
    return string([text(value, start)], false, start);
}

function makeVariable(name: string, start: number): VariablePathNode {
    return variable([varKey(name, start)], start);
}

async function lookupWithModifier(source: string, path: string): Promise<Value | undefined> {
    let seen: Value | undefined;

    await evalSource(`${source}\nvalue = probe()`, {
        modifiers: {
            probe: async (_args, ctx) => {
                seen = await ctx.lookup(path);
                return null;
            },
        },
    });

    return seen;
}

// Own and inherited member names, without the constructor.
function members(ctx: object): Set<string> {
    const inherited = Object.getOwnPropertyNames(Object.getPrototypeOf(ctx) as object);
    return new Set([...Object.keys(ctx), ...inherited.filter((name) => name !== "constructor")]);
}

describe("Custom modifiers", () => {
    test("supports synchronous and asynchronous modifiers with runtime values", async () => {
        expect(
            await evalSource(
                `
                            a = sync("x")
                            b = async(1)
                        `,
                {
                    modifiers: {
                        sync: ([value]) => {
                            expect(value).toBe("x");
                            return `sync:${typeof value}`;
                        },
                        async: async ([value]) => {
                            expect(value).toBe(1);
                            return `async:${typeof value}`;
                        },
                    },
                },
            ),
        ).toStrictEqual({ a: "sync:string", b: "async:number" });
    });

    test("passes every argument type as a runtime value", async () => {
        let seen: Value[] = [];

        expect(
            await evalSource(
                `
                            $var = 7
                            $cfg = { host = "localhost" }
                            result = capture("text", 3, 2.5, true, null, [1, "a"], $cfg, $var)
                        `,
                {
                    modifiers: {
                        capture: (args) => {
                            seen = args;
                            return "ok";
                        },
                    },
                },
            ),
        ).toStrictEqual({ result: "ok" });
        expect(seen).toHaveLength(8);
        expect(seen[0]).toBe("text");
        expect(seen[1]).toBe(3);
        expect(seen[2]).toBeInstanceOf(FloatValue);
        expect((seen[2] as FloatValue).value).toBe(2.5);
        expect(seen[3]).toBe(true);
        expect(seen[4]).toBeNull();
        expect(seen[5]).toBeInstanceOf(ArrayValue);
        expect(toPlain(seen[5] as ArrayValue)).toStrictEqual([1, "a"]);
        expect(seen[6]).toBeInstanceOf(BlockValue);
        expect(toPlain(seen[6] as BlockValue)).toStrictEqual({ host: "localhost" });
        expect(seen[7]).toBe(7);
    });

    test("returns every runtime type, including nested values", async () => {
        expect(
            await evalSource(
                `
                            s = echo("x")
                            i = echo(3)
                            f = echo(2.5)
                            b = echo(true)
                            n = echo(null)
                            a = echo([1, [2]])
                            o = echo({ nested = { list = [1, 2] } })
                        `,
                { modifiers: { echo: ([value]) => value! } },
            ),
        ).toStrictEqual({
            s: "x",
            i: 3,
            f: 2.5,
            b: true,
            n: null,
            a: [1, [2]],
            o: { nested: { list: [1, 2] } },
        });
    });

    test("chooses int or float for returned numbers and bigints", async () => {
        expect(
            await evalSource(
                `
                            a = string(echo(2))
                            b = string(echo(2.5))
                            c = string(negzero())
                            d = string(huge())
                            e = string(small())
                            f = big()
                        `,
                {
                    modifiers: {
                        echo: ([value]) => value!,
                        negzero: () => -0,
                        huge: () => 1e21,
                        small: () => 5n,
                        big: () => 2n ** 60n,
                    },
                },
            ),
        ).toStrictEqual({
            a: "2",
            b: "2.5",
            c: "0",
            d: "1000000000000000000000.0",
            e: "5",
            f: 2n ** 60n,
        });
    });

    test("preserves floats through an identity modifier", async () => {
        expect(
            await evalSource('value = "${id(1.0)}"', {
                modifiers: { id: ([value]) => value! },
            }),
        ).toStrictEqual({ value: "1.0" });
    });

    test("passes a block argument as the same shared BlockValue", async () => {
        const seen: BlockValue[] = [];

        await evalSource(
            `
                            $cfg = { host = "localhost" }
                            first = capture($cfg)
                            second = capture($cfg)
                        `,
            {
                modifiers: {
                    capture: (args) => {
                        const argument = args[0];
                        if (!(argument instanceof BlockValue)) {
                            throw new Error("Expected a BlockValue");
                        }
                        seen.push(argument);
                        return argument;
                    },
                },
            },
        );

        expect(seen).toHaveLength(2);
        expect(seen[0]).toBe(seen[1]);
        expect(seen[0]?.frozen).toBe(true);
        expect(toPlain(seen[0]!)).toStrictEqual({ host: "localhost" });
    });

    test("converts plain JavaScript values returned by a modifier", async () => {
        const kinds: string[] = [];

        expect(
            await evalSource(
                `
                            f = inspect(plainFloat())
                            b = inspect(plainBlock())
                        `,
                {
                    modifiers: {
                        plainFloat: () => 1.5,
                        plainBlock: () => ({ list: [1, 2] }),
                        inspect: ([value]) => {
                            if (value !== undefined) {
                                kinds.push(typeOf(value));
                            }
                            return value!;
                        },
                    },
                },
            ),
        ).toStrictEqual({ f: 1.5, b: { list: [1, 2] } });
        expect(kinds).toStrictEqual(["float", "block"]);
    });

    test("validates and converts unfrozen containers returned by a modifier", async () => {
        const mixed = new ArrayValue([{ a: 1 } as unknown as Value]);
        expect(
            await evalSource("value = mixed()", { modifiers: { mixed: () => mixed } }),
        ).toStrictEqual({ value: [{ a: 1 }] });
        expect(mixed.items[0]).toBeInstanceOf(BlockValue);

        const invalid = new ArrayValue([1, undefined as unknown as Value]);
        const error = await getRejection(
            evalSource("value = bad()", { modifiers: { bad: () => invalid } }),
        );
        expect(error.code).toBe("eval.function-failed");
        expect(error.reason).toBe(
            "Modifier `bad` must return a value but returned nothing at `[1]`",
        );
    });

    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const nonPlainCases: [string, unknown, string][] = [
        ["undefined", undefined, "nothing"],
        ["a function", (): number => 1, "a function"],
        ["a symbol", Symbol("x"), "a symbol"],
        ["a huge bigint", 2n ** 63n, "a bigint that does not fit in 64 bits"],
        ["NaN", Number.NaN, "NaN"],
        ["Infinity", Number.POSITIVE_INFINITY, "Infinity"],
        ["-Infinity", Number.NEGATIVE_INFINITY, "-Infinity"],
        ["a Date", new Date(0), "a Date"],
        ["a Map", new Map(), "a Map"],
        ["an empty key", { "": 1 }, "an empty key"],
        ["a circular reference", circular, "a circular reference at `self`"],
        [
            "a nested function",
            { server: { ports: [8080, (): number => 1] } },
            "a function at `server.ports[1]`",
        ],
        ["a nested undefined", [1, undefined], "nothing at `[1]`"],
        ["an array hole", Object.assign([], { 1: "b" }), "nothing at `[0]`"],
    ];

    test.each(nonPlainCases)("rejects %s at the call location", async (label, value, actual) => {
        const error = await getRejection(
            evalSource("value = echo()", {
                modifiers: { echo: () => value as ResolvedValue },
            }),
        );
        expect(error, label).toBeDefined();
        expect(error, label).toBeInstanceOf(BconfError);
        expect(error.code, label).toBe("eval.function-failed");
        expect(error.reason, label).toBe(
            `Modifier \`echo\` must return a value but returned ${actual}`,
        );
        expect(error.message, label).toBe(
            `Modifier \`echo\` must return a value but returned ${actual} at 1:9`,
        );
        expect(error.loc, label).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test("accepts the same object twice without a cycle", async () => {
        const shared = { id: 1 };

        expect(
            await evalSource("value = pair()", {
                modifiers: { pair: () => [shared, shared] },
            }),
        ).toStrictEqual({ value: [{ id: 1 }, { id: 1 }] });
    });

    test("returns blocks that behave like evaluated blocks", async () => {
        expect(
            await evalSource(
                `
                            $cfg = build()
                            port = $cfg.port
                            host = $cfg.host
                            wrap = { ...$cfg; port = 9000 }
                            $cfg.port = 8081
                            modified = $cfg.port
                            $cfg.list = [1, 2, 3]
                            appended = $cfg.list
                            passed = echo($cfg)
                        `,
                {
                    modifiers: {
                        build: () => ({ host: "localhost", port: 8080, list: [1, 2] }),
                        echo: ([value]) => value!,
                    },
                },
            ),
        ).toStrictEqual({
            port: 8080,
            host: "localhost",
            wrap: { host: "localhost", port: 9000, list: [1, 2] },
            modified: 8081,
            appended: [1, 2, 3],
            passed: { host: "localhost", port: 8081, list: [1, 2, 3] },
        });
    });

    test("overriding a built-in name uses the runtime value convention", async () => {
        const calls: unknown[][] = [];

        expect(
            await evalSource("value = trim(1)", {
                modifiers: {
                    trim: (args) => {
                        calls.push(args);
                        return 42;
                    },
                },
            }),
        ).toStrictEqual({ value: 42 });
        expect(calls).toStrictEqual([[1]]);
    });

    test("can evaluate a stored node in the calling scope", async () => {
        const stored = (parse("a = [$x, 2.0]").body[0] as KeyValueNode).value as Expression;
        const kinds: string[] = [];

        expect(
            await evalSource("$x = 1\nblock = {\n$x = 5\nvalue = read()\n}", {
                modifiers: {
                    read: async (_args, ctx) => {
                        const node = await ctx.evaluate(stored);
                        if (node.type === "array") {
                            kinds.push(...node.values.map(({ type }) => type));
                        }
                        return [await ctx.resolve(stored), await ctx.resolve(ctx.toNode("b"))];
                    },
                },
            }),
        ).toStrictEqual({ block: { value: [[5, 2], "b"] } });
        expect(kinds).toStrictEqual(["int", "float"]);
    });

    test("can evaluate a stored document with the registered functions", async () => {
        let stored = "$y = 3\na = double($x)\n...@mark";
        const opts: EvaluatorOpts = {
            modifiers: {
                double: ([value]) => (value as number) * 2,
                read: (_args, ctx) =>
                    ctx.resolve(new Parser(stored, { filename: "/stored.bconf" }).parse().document),
            },
            directives: { mark: (_args, ctx) => ctx.toNode({ marked: true }) },
        };

        expect(await evalSource("$x = 2\nvalue = read()", opts)).toStrictEqual({
            value: { a: 4, marked: true },
        });

        stored = "a = 1\nb = $missing";
        const error = await getRejection(evalSource("value = read()", opts));
        expect(error.filename).toBe("/stored.bconf");
        expect(error.loc).toMatchObject({ row: 2, col: 5 });
    });

    test("throws for unknown modifiers", async () => {
        await expect(evalSource("value = nope()")).rejects.toThrow(/Unknown modifier/);
    });

    test("looks up modifiers as own properties only", async () => {
        expect(
            await evalSource("value = toString(1)", {
                modifiers: { toString: () => "mine" },
            }),
        ).toStrictEqual({ value: "mine" });

        const inherited = [
            { source: "value = toString(1)", name: "toString" },
            { source: "value = constructor(1)", name: "constructor" },
        ];

        await Promise.all(
            inherited.map(async ({ source, name }) => {
                const error = await getRejection(evalSource(source));
                expect(error.code).toBe("eval.unknown-modifier");
                expect(error.reason).toBe(`Unknown modifier \`${name}\``);
            }),
        );

        const notAFunction = await getRejection(
            evalSource("value = nope(1)", {
                modifiers: { nope: 42 as unknown as ModifierFn },
            }),
        );
        expect(notAFunction.code).toBe("eval.function-failed");
        expect(notAFunction.reason).toMatch(/^Modifier `nope` threw during evaluation: /);
    });

    test("round-trips an own __proto__ key returned by a modifier", async () => {
        const value = JSON.parse(String.raw`{"__proto__":{"x":1},"y":2}`) as Record<
            string,
            ResolvedValue
        >;
        let seen: BlockValue | undefined;

        const result = (await evalSource("a = echo({ __proto__ = { x = 1 } })\nb = echoPlain()", {
            modifiers: {
                echo: (args) => {
                    const argument = args[0];
                    if (!(argument instanceof BlockValue)) {
                        throw new Error("Expected a BlockValue");
                    }
                    seen = argument;
                    return argument;
                },
                echoPlain: () => value,
            },
        })) as Record<string, Record<string, unknown>>;

        expect(seen).toBeInstanceOf(BlockValue);
        expect(seen?.entries.has("__proto__")).toBe(true);
        const nested = seen?.entries.get("__proto__");
        expect(nested).toBeInstanceOf(BlockValue);
        expect((nested as BlockValue).entries.get("x")).toBe(1);
        expect(result).toStrictEqual(
            JSON.parse(String.raw`{"a":{"__proto__":{"x":1}},"b":{"__proto__":{"x":1},"y":2}}`),
        );
        expect(Object.getPrototypeOf(result["b"])).toBe(Object.prototype);
        expect(Object.hasOwn(result["b"] ?? {}, "__proto__")).toBe(true);
    });
});

describe("Custom directives", () => {
    test("spreads documents returned by directives", async () => {
        expect(
            await evalSource("...@doc\nvalue = 1", {
                directives: {
                    doc: (_args, ctx) =>
                        documentNode(
                            [entry("fromDoc", int(7, ctx.loc.offset), ctx.loc.offset)],
                            "",
                            ctx.loc.offset,
                        ),
                },
            }),
        ).toStrictEqual({ fromDoc: 7, value: 1 });
    });

    describe("Returned documents", () => {
        test.each([
            ["spread", "a = 1\n...@part"],
            ["value", "a = 1\nb = @part"],
        ])("reports positions in the document's file when used as a %s", async (_use, source) => {
            const part = "// comment\n\nfirst = 1\nkey = $missing";
            const error = await getRejection(
                evalSource(source, returningDocument(part, "/dir/part.bconf")),
            );

            expect(error.code).toBe("eval.undefined-variable");
            expect(error.filename).toBe("/dir/part.bconf");
            expect(error.loc).toStrictEqual({
                offset: part.indexOf("$missing"),
                row: 4,
                col: 7,
            });
        });

        test.each([
            ["spread", "a = 1\n  ...@part", 6],
            ["value", "a = 1\nb=@part", 3],
        ])("points at the call without a filename when used as a %s", async (_use, source, col) => {
            const error = await getRejection(
                evalSource(source, returningDocument("first = 1\n\n\nkey = $missing")),
            );

            expect(error.code).toBe("eval.undefined-variable");
            expect(error.filename).toBe("/main.bconf");
            expect(error.loc).toStrictEqual({
                offset: source.indexOf("@part"),
                row: 2,
                col,
            });
        });

        test("reports later errors in the calling file", async () => {
            const source = "...@part\nb = $missing";
            const error = await getRejection(
                evalSource(source, returningDocument("a = 1", "/dir/part.bconf")),
            );

            expect(error.filename).toBe("/main.bconf");
            expect(error.loc?.row).toBe(2);
        });

        test("shares the root, variables and exports of the calling document", async () => {
            const part = '$shared = $base\n@export { $shared }\ncopy = ref("a")';
            const evaluator = new Evaluator(returningDocument(part, "/dir/part.bconf"));
            const { result, exports } = await evaluator.evaluate(
                parse("$base = 2\na = 1\n$part = @part\nb = $part.$shared\ncopy = $part.copy"),
            );

            expect(result).toStrictEqual({ a: 1, b: 2, copy: 1 });
            expect(exports).toStrictEqual(new Map([["$shared", 2]]));
        });

        test.each([
            ["/dir/part.bconf", "/dir/part.bconf"],
            [undefined, "/main.bconf"],
        ])("resolves imports of a document named %s from %s", async (filename, from) => {
            const calls: unknown[] = [];

            await evalSource("...@part", {
                ...returningDocument('...@import "./other.bconf"', filename),
                loadFile: (specifier, importer): LoadedFile => {
                    calls.push([specifier, importer]);
                    return { id: "/other.bconf", source: "a = 1" };
                },
            });
            expect(calls).toStrictEqual([["./other.bconf", from]]);
        });

        test.each(["/main.bconf", "/dir/part.bconf"])(
            "rejects a document that imports %s, which is being evaluated",
            async (path) => {
                const error = await getRejection(
                    evalSource("...@part", {
                        ...returningDocument(`...@import "${path}"`, "/dir/part.bconf"),
                        loadFile: makeLoader({ "/main.bconf": "", "/dir/part.bconf": "" }),
                    }),
                );

                expect(error.code).toBe("eval.circular-file");
            },
        );
    });

    const literalCases: [string, DirectiveResult, unknown][] = [
        ["string", string([text("text", 0)], false, 0), "text"],
        ["int", int(1, 0), 1],
        ["float", float(1.5, 0), 1.5],
        ["boolean", bool(true, 0), true],
        ["null", nullLiteral(0), null],
        ["array", array([int(2, 0)], 0), [2]],
        ["block", block([entry("key", int(3, 0), 0)], 0), { key: 3 }],
        ["doc", documentNode([entry("key", int(4, 0), 0)], "", 0), { key: 4 }],
    ];

    test.each(literalCases)(
        "accepts a %s literal node as a value",
        async (kind, result, expected) => {
            const directives: Record<string, () => DirectiveResult> = {
                [kind]: () => result,
            };

            expect(await evalSource(`value = @${kind}`, { directives })).toStrictEqual({
                value: expected,
            });
        },
    );

    const runtimeCases: [string, Value, unknown][] = [
        ["string", "text", "text"],
        ["int", 42, 42],
        ["bigint", 2n ** 60n, 2n ** 60n],
        ["float", new FloatValue(1.5), 1.5],
        ["boolean", true, true],
        ["null", null, null],
        ["array", new ArrayValue([1, "a"]), [1, "a"]],
        ["block", new BlockValue(new Map([["key", 3]])), { key: 3 }],
    ];

    test.each(runtimeCases)("accepts a runtime %s value", async (name, result, expected) => {
        const directives: Record<string, () => DirectiveResult> = {
            [name]: () => result,
        };

        expect(await evalSource(`value = @${name}`, { directives })).toStrictEqual({
            value: expected,
        });
    });

    test("returns a runtime block value as-is, keeping its variables", async () => {
        const returned = new BlockValue(new Map([["inner", "ok"]]), new Map([["$v", 2]]));
        let seen: Value | undefined;

        expect(
            await evalSource(
                `
                            $b = @block
                            inner = $b.inner
                            variable = $b.$v
                            same = pass(@block)
                        `,
                {
                    directives: { block: () => returned },
                    modifiers: {
                        pass: ([value]) => {
                            seen = value;
                            return value!;
                        },
                    },
                },
            ),
        ).toStrictEqual({ inner: "ok", variable: 2, same: { inner: "ok" } });
        expect(seen).toBe(returned);
    });

    test("resolves dynamic content in a returned string", async () => {
        expect(
            await evalSource(
                `
                        $name = "world"
                        text = @text
                    `,
                {
                    directives: {
                        text: (_args, ctx) =>
                            string(
                                [
                                    text("hello ", ctx.loc.offset),
                                    embedded(makeVariable("$name", ctx.loc.offset), ctx.loc.offset),
                                ],
                                false,
                                ctx.loc.offset,
                            ),
                    },
                },
            ),
        ).toStrictEqual({ text: "hello world" });
    });

    test("resolves dynamic content in a returned block", async () => {
        expect(
            await evalSource(
                `
                        $name = "world"
                        $extra = { added = 3 }
                        block = @block
                    `,
                {
                    directives: {
                        block: (_args, ctx) =>
                            block(
                                [
                                    keyValue(
                                        keyPath([varKey("local", ctx.loc.offset)], ctx.loc.offset),
                                        "=",
                                        int(10, ctx.loc.offset),
                                        ctx.loc.offset,
                                    ),
                                    entry(
                                        "copy",
                                        makeVariable("$name", ctx.loc.offset),
                                        ctx.loc.offset,
                                    ),
                                    spread(makeVariable("$extra", ctx.loc.offset), ctx.loc.offset),
                                ],
                                ctx.loc.offset,
                            ),
                    },
                },
            ),
        ).toStrictEqual({ block: { copy: "world", added: 3 } });
    });

    test("resolves dynamic content in a returned array", async () => {
        expect(
            await evalSource(
                `
                        $items = [1, 2]
                        array = @array
                    `,
                {
                    directives: {
                        array: (_args, ctx) =>
                            array(
                                [
                                    spread(makeVariable("$items", ctx.loc.offset), ctx.loc.offset),
                                    modifier(
                                        "upper",
                                        [makeString("x", ctx.loc.offset)],
                                        ctx.loc.offset,
                                    ),
                                ],
                                ctx.loc.offset,
                            ),
                    },
                },
            ),
        ).toStrictEqual({ array: [1, 2, "X"] });
    });

    test("a directive that returns nothing is null as a value", async () => {
        expect(
            await evalSource("value = @nothing", {
                directives: { nothing: () => undefined },
            }),
        ).toStrictEqual({ value: null });
    });

    test("distinguishes a directive returning null from one returning nothing", async () => {
        const directives = { nil: (): null => null, nothing: (): undefined => undefined };

        expect(await evalSource("value = @nil\nmissing = @nothing", { directives })).toStrictEqual({
            value: null,
            missing: null,
        });
        expect(await evalSource("@nothing", { directives })).toStrictEqual({});

        const error = await getRejection(evalSource("@nil", { directives }));
        expect(error.code).toBe("eval.function-failed");
        expect(error.reason).toBe(
            "Directive `@nil` must produce no result as a statement but produced null",
        );
    });

    test("looks up directives as own properties only", async () => {
        expect(
            await evalSource("@toString", {
                directives: { toString: () => undefined },
            }),
        ).toStrictEqual({});

        await Promise.all(
            ["toString", "constructor"].map(async (name) => {
                const error = await getRejection(evalSource(`@${name}`));
                expect(error.code).toBe("eval.unknown-directive");
                expect(error.reason).toBe(`Unknown directive \`@${name}\``);
            }),
        );
    });

    describe("Invalid results", () => {
        const start = 0;
        const unknownNode = { type: "unknown", start } as unknown as Expression;

        test("rejects an unknown node returned by a directive", async () => {
            const error = await getRejection(
                evalSource("value = @custom", {
                    directives: { custom: () => unknownNode as unknown as DirectiveResult },
                }),
            );
            expect(error.code).toBe("eval.function-failed");
            expect(error.reason).toBe(
                "Directive `@custom` must return a primitive, block, array, document, or nothing but returned unknown",
            );
            expect(error.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
        });

        test("rejects an unknown node inside a returned array", async () => {
            const error = await getRejection(
                evalSource("value = @custom", {
                    directives: { custom: () => array([unknownNode], start) },
                }),
            );
            expect(error.code).toBe("eval.invalid-node");
            expect(error.loc).toStrictEqual({ offset: 0, row: 1, col: 1 });
        });

        const invalidResults: [string, unknown, string][] = [
            ["a variable", makeVariable("$x", start), "variable"],
            ["a modifier", modifier("upper", [], start), "modifier"],
            ["a resolver", resolver([], start), "resolver"],
            ["a directive", directive("@nested", [], start), "directive"],
            ["a key-value", entry("key", int(1, start), start), "keyValue"],
            ["a spread", spread(int(1, start), start), "spread"],
            ["an identifier", identifier("key", start), "identifier"],
            ["a bad expression", badExpression(start), "badExpression"],
            ["a bad statement", badStatement(start), "badStatement"],
            ["a plain object", {}, "a value of type `object`"],
            ["a plain array", [], "a value of type `object`"],
            ["a function", (): number => 1, "a value of type `function`"],
        ];

        test.each(invalidResults)(
            "rejects %s in either position",
            async (label, result, actual) => {
                await Promise.all(
                    ["@probe", "value = @probe"].map(async (source) => {
                        const error = await getRejection(
                            evalSource(source, {
                                directives: { probe: () => result as DirectiveResult },
                            }),
                        );
                        expect(error.code, label).toBe("eval.function-failed");
                        expect(error.reason, label).toBe(
                            `Directive \`@probe\` must return a primitive, block, array, document, or nothing but returned ${actual}`,
                        );
                    }),
                );
            },
        );

        test.each([
            ["a string", string([text("text", start)], false, start), "a string"],
            ["an int", int(1, start), "int (1)"],
            ["a float", float(1.5, start), "float (1.5)"],
            ["a boolean", bool(true, start), "boolean (true)"],
            ["null", nullLiteral(start), "null"],
            ["an array", array([], start), "an array"],
            ["a block", block([], start), "a block"],
            ["a document", documentNode([], "", start), "a document"],
        ])("rejects %s produced by a statement directive", async (label, result, produced) => {
            const error = await getRejection(
                evalSource("@probe", { directives: { probe: () => result } }),
            );
            expect(error.code, label).toBe("eval.function-failed");
            expect(error.reason, label).toBe(
                `Directive \`@probe\` must produce no result as a statement but produced ${produced}`,
            );
        });

        test.each<[string, Value, string]>([
            ["a runtime string", "text", "a string"],
            ["a runtime int", 1, "int (1)"],
            ["a runtime float", new FloatValue(1.5), "float (1.5)"],
            ["a runtime boolean", true, "boolean (true)"],
            ["a runtime null", null, "null"],
            ["a runtime array", new ArrayValue([1]), "an array"],
            ["a runtime block", new BlockValue(new Map([["key", 1]])), "a block"],
        ])("rejects %s produced by a statement directive", async (label, result, produced) => {
            const error = await getRejection(
                evalSource("@probe", { directives: { probe: () => result } }),
            );
            expect(error.code, label).toBe("eval.function-failed");
            expect(error.reason, label).toBe(
                `Directive \`@probe\` must produce no result as a statement but produced ${produced}`,
            );
        });
    });

    describe("Discardable directives", () => {
        test("drops a discardable result without evaluating it as a statement", async () => {
            expect(
                await evalSource("@drop\nvalue = 1", {
                    directives: {
                        drop: {
                            discardable: true,
                            run: (_args, ctx) =>
                                string(
                                    [
                                        embedded(
                                            makeVariable("$missing", ctx.loc.offset),
                                            ctx.loc.offset,
                                        ),
                                    ],
                                    false,
                                    ctx.loc.offset,
                                ),
                        },
                    },
                }),
            ).toStrictEqual({ value: 1 });
        });

        test("evaluates a discardable result when used as a value", async () => {
            const opts: EvaluatorOpts = {
                directives: {
                    keep: {
                        discardable: true,
                        run: (_args, ctx) =>
                            block(
                                [
                                    entry(
                                        "copy",
                                        makeVariable("$value", ctx.loc.offset),
                                        ctx.loc.offset,
                                    ),
                                ],
                                ctx.loc.offset,
                            ),
                    },
                },
            };

            expect(await evalSource("$value = 2\nresult = @keep", opts)).toStrictEqual({
                result: { copy: 2 },
            });

            const error = await getRejection(evalSource("value = @keep", opts));
            expect(error.code).toBe("eval.undefined-variable");
        });

        test("an object definition without discardable still rejects a statement result", async () => {
            const error = await getRejection(
                evalSource("@probe", {
                    directives: {
                        probe: { run: (_args, ctx) => int(1, ctx.loc.offset) },
                    },
                }),
            );

            expect(error.code).toBe("eval.function-failed");
            expect(error.reason).toBe(
                "Directive `@probe` must produce no result as a statement but produced int (1)",
            );
        });
    });

    test("does not evaluate unused directive arguments", async () => {
        expect(
            await evalSource(
                `
                            @none $missing
                            value = 1
                        `,
                { directives: { none: () => undefined } },
            ),
        ).toStrictEqual({ value: 1 });
    });

    test("keeps variables in a block returned by a directive", async () => {
        expect(
            await evalSource(
                `
                            wrap = {
                                $value = @variable
                                inner = $value.$fromDirective
                            }
                        `,
                {
                    directives: {
                        variable: (_args, ctx) =>
                            block(
                                [
                                    keyValue(
                                        keyPath(
                                            [varKey("$fromDirective", ctx.loc.offset)],
                                            ctx.loc.offset,
                                        ),
                                        "=",
                                        makeString("merged", ctx.loc.offset),
                                        ctx.loc.offset,
                                    ),
                                ],
                                ctx.loc.offset,
                            ),
                    },
                },
            ),
        ).toStrictEqual({ wrap: { inner: "merged" } });
    });

    test("does not leak variables from directive blocks out of a block", async () => {
        await rejectSource(
            `
                        wrap = {
                            $value = @variable
                            inner = $value.$fromDirective
                        }
                        leak = $fromDirective
                    `,
            /Undefined variable/,
            {
                directives: {
                    variable: (_args, ctx) =>
                        block(
                            [
                                keyValue(
                                    keyPath(
                                        [varKey("$fromDirective", ctx.loc.offset)],
                                        ctx.loc.offset,
                                    ),
                                    "=",
                                    makeString("merged", ctx.loc.offset),
                                    ctx.loc.offset,
                                ),
                            ],
                            ctx.loc.offset,
                        ),
                },
            },
        );
    });
});

describe("Word arguments", () => {
    test("passes a word's exact text and evaluates its value", async () => {
        let seen: { text: string; type: string; value: unknown }[] = [];

        await evalSource("@probe 1.10 true false null -0 8080", {
            directives: {
                probe: async (args, ctx) => {
                    seen = await Promise.all(
                        args.map(async (arg) => {
                            if (arg.type !== "word") {
                                throw new Error("Expected a word argument");
                            }
                            const evaluated = await ctx.evaluate(arg);
                            return {
                                text: arg.text,
                                type: evaluated.type,
                                value: await ctx.resolve(arg),
                            };
                        }),
                    );

                    return undefined;
                },
            },
        });

        expect(seen.map(({ text: wordText }) => wordText)).toStrictEqual([
            "1.10",
            "true",
            "false",
            "null",
            "-0",
            "8080",
        ]);
        expect(seen.map(({ type }) => type)).toStrictEqual([
            "float",
            "boolean",
            "boolean",
            "null",
            "int",
            "int",
        ]);
        expect(seen[0]?.value).toBeInstanceOf(FloatValue);
        expect(seen[0]?.value).toStrictEqual(new FloatValue(1.1));
        expect(seen.slice(1).map(({ value }) => value)).toStrictEqual([true, false, null, 0, 8080]);
    });

    test.each(["007", "foo"])(
        "fails on a word without a value only when it is read: %s",
        async (wordText): Promise<void> => {
            const ignore = { directives: { ignore: (): undefined => undefined } };
            await expect(evalSource(`@ignore ${wordText}`, ignore)).resolves.toStrictEqual({});

            const error = await getRejection(
                evalSource(`@read ${wordText}`, {
                    directives: {
                        read: async (args, ctx) => {
                            const arg = args[0];
                            if (arg !== undefined) {
                                await ctx.resolve(arg);
                            }
                            return undefined;
                        },
                    },
                }),
            );

            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe(`Expected a value but found word \`${wordText}\``);
        },
    );

    test.each(["1e400", "9223372036854775808"])(
        "fails on an out-of-range word number only when it is read: %s",
        async (wordText): Promise<void> => {
            const ignore = { directives: { ignore: (): undefined => undefined } };
            await expect(evalSource(`@ignore ${wordText}`, ignore)).resolves.toStrictEqual({});

            const error = await getRejection(
                evalSource(`@read ${wordText}`, {
                    directives: {
                        read: async (args, ctx) => {
                            const arg = args[0];
                            if (arg !== undefined) {
                                await ctx.resolve(arg);
                            }
                            return undefined;
                        },
                    },
                }),
            );

            expect(error.code).toBe("syntax.number-out-of-range");
            expect(error.reason).toBe(`Numeric word \`${wordText}\` is out of range`);
        },
    );
});

describe("Custom function context", () => {
    test("resolve returns a runtime value and toNode converts it back", async () => {
        expect(
            await evalSource(
                `
                            $value = "hello"
                            result = @wrap $value
                        `,
                {
                    directives: {
                        wrap: async (args, ctx) => {
                            const node = args[0];
                            if (node === undefined) {
                                return undefined;
                            }
                            const value = await ctx.resolve(node);
                            return ctx.toNode({
                                value,
                                upper: typeof value === "string" ? value.toUpperCase() : "",
                            });
                        },
                    },
                },
            ),
        ).toStrictEqual({ result: { value: "hello", upper: "HELLO" } });
    });

    test("evaluate returns the evaluated node", async () => {
        let kind: string | undefined;

        expect(
            await evalSource("value = @probe 1.5", {
                directives: {
                    probe: async (args, ctx) => {
                        const node = args[0];
                        if (node === undefined) {
                            return undefined;
                        }
                        const evaluated = await ctx.evaluate(node);
                        kind = evaluated.type;
                        return evaluated;
                    },
                },
            }),
        ).toStrictEqual({ value: 1.5 });
        expect(kind).toBe("float");
    });

    test("spreads and reads blocks converted with toNode", async () => {
        const directives = {
            config: (_args: unknown, ctx: FunctionContext): EvaluatedValue =>
                ctx.toNode({ server: { host: "localhost" } }),
        };

        expect(await evalSource("...@config", { directives })).toStrictEqual({
            server: { host: "localhost" },
        });
        expect(
            await evalSource("$cfg = @config\nhost = $cfg.server.host", { directives }),
        ).toStrictEqual({ host: "localhost" });
    });

    test("normalizes negative zero in a returned float node", async () => {
        const { value } = (await evalSource("value = @number", {
            directives: { number: () => float(-0, 0) },
        })) as { value: number };
        expect(value).toBe(0);
    });

    test("converts a large returned int node to a bigint", async () => {
        expect(
            await evalSource("value = @number", {
                directives: { number: () => int(2 ** 60, 0) },
            }),
        ).toStrictEqual({ value: 2n ** 60n });
    });

    const invalid: [string, "int" | "float", unknown][] = [
        ["a fractional int", "int", 1.5],
        ["a NaN int", "int", Number.NaN],
        ["an out-of-range int", "int", 2n ** 63n],
        ["a string int", "int", "1"],
        ["an infinite float", "float", Number.POSITIVE_INFINITY],
        ["a NaN float", "float", Number.NaN],
        ["a bigint float", "float", 1n],
    ];

    test.each(invalid)("rejects %s", async (_label, type, number) => {
        const error = await getRejection(
            evalSource("value = @number", {
                directives: {
                    number: () => array([{ type, value: number, start: 0 } as EvaluatedValue], 0),
                },
            }),
        );
        expect(error.code).toBe("eval.invalid-node");
        expect(error.reason).toBe(`Invalid node: \`${String(number)}\` is not a valid ${type}`);
    });

    test("toNode accepts runtime values", async () => {
        let node: EvaluatedValue | undefined;

        const result = await evalSource("value = @float", {
            directives: {
                float: (_args, ctx) => {
                    node = ctx.toNode(new FloatValue(1.5));
                    return node;
                },
            },
        });

        expect(result).toStrictEqual({ value: 1.5 });
        expect(node).toMatchObject({ type: "float", value: 1.5 });
    });

    test("rejects invalid values passed to toNode", async () => {
        const error = await getRejection(
            evalSource("@bad", {
                directives: {
                    bad: (_args, ctx) => ctx.toNode((() => 1) as unknown as ResolvedValue),
                },
            }),
        );
        expect(error.code).toBe("eval.function-failed");
        expect(error.reason).toBe("Directive `@bad` must return a value but returned a function");
        expect(error.loc).toStrictEqual({ offset: 0, row: 1, col: 1 });
    });

    test("shares decorated state with nested evaluation", async () => {
        const state: Record<string, unknown> = {};

        expect(
            await evalSource("value = @withState readState()", {
                state,
                modifiers: {
                    readState: (_args, ctx) => {
                        const marker = ctx.state.marker;
                        return typeof marker === "string" ? marker : "missing";
                    },
                },
                directives: {
                    withState: async (args, ctx) => {
                        ctx.state.marker = "shared";
                        const arg = args[0];

                        if (arg === undefined) {
                            return undefined;
                        }

                        return ctx.evaluate(arg);
                    },
                },
            }),
        ).toStrictEqual({ value: "shared" });

        expect(state).toStrictEqual({ marker: "shared" });
    });

    const contextMembers = new Set([
        "after",
        "env",
        "evaluate",
        "export",
        "fail",
        "filename",
        "load",
        "loc",
        "lookup",
        "node",
        "resolve",
        "scoped",
        "state",
        "toNode",
        "warn",
    ]);

    test("modifiers and directives receive only the public members", async () => {
        let fromModifier = new Set<string>();
        let fromDirective = new Set<string>();

        await evalSource("value = probe()\n@probe", {
            modifiers: {
                probe: (_args, ctx) => {
                    fromModifier = members(ctx);
                    return 1;
                },
            },
            directives: {
                probe: (_args, ctx) => {
                    fromDirective = members(ctx);
                    return undefined;
                },
            },
        });

        expect(fromModifier).toStrictEqual(contextMembers);
        expect(fromDirective).toStrictEqual(contextMembers);
    });

    test("ctx.loc is the call location for modifiers and directives", async () => {
        let modifierLoc: SourceLocation | undefined;
        let directiveLoc: SourceLocation | undefined;

        await evalSource("value = probe()\n@mark", {
            modifiers: {
                probe: (_args, ctx) => {
                    modifierLoc = ctx.loc;
                    return 1;
                },
            },
            directives: {
                mark: (_args, ctx) => {
                    directiveLoc = ctx.loc;
                    return undefined;
                },
            },
        });

        expect(modifierLoc).toStrictEqual({ offset: 8, row: 1, col: 9 });
        expect(directiveLoc).toStrictEqual({ offset: 16, row: 2, col: 1 });
    });

    test("a user can replace a built-in directive by name", async () => {
        expect(
            await evalSource('...@import "./missing.bconf"', {
                directives: {
                    import: (_args, ctx) => ctx.toNode({ replaced: true }),
                },
            }),
        ).toStrictEqual({ replaced: true });
    });

    test("ctx.node is the call node", async () => {
        let modifierCall: FunctionContext["node"] | undefined;
        let modifierLoc: SourceLocation | undefined;
        let directiveCall: FunctionContext["node"] | undefined;

        await evalSource('value = probe("x")\n@mark 1', {
            modifiers: {
                probe: (_args, ctx) => {
                    modifierCall = ctx.node;
                    modifierLoc = ctx.loc;
                    return 1;
                },
            },
            directives: {
                mark: (_args, ctx) => {
                    directiveCall = ctx.node;
                    return undefined;
                },
            },
        });

        expect(modifierCall).toMatchObject({ type: "modifier", name: "probe" });
        expect(modifierCall?.args).toHaveLength(1);
        expect(modifierCall?.start).toBe(modifierLoc?.offset);
        expect(directiveCall).toMatchObject({ type: "directive", name: "@mark" });
        expect(directiveCall?.args).toHaveLength(1);
    });

    test("ctx.fail uses the given code and location", async () => {
        const source = 'value = fail("message")';
        const cause = new Error("why");
        const error = await getRejection(
            evalSource(source, {
                modifiers: {
                    fail: (_args, ctx) => {
                        const at = ctx.node.args[0];
                        if (at === undefined) {
                            throw new Error("Expected an argument");
                        }
                        return ctx.fail("custom message", {
                            code: "eval.invalid-argument",
                            at,
                            cause,
                            related: [{ reason: "more" }],
                        });
                    },
                },
            }),
        );

        expect(error.code).toBe("eval.invalid-argument");
        expect(error.reason).toBe("custom message");
        expect(error.loc).toStrictEqual({
            offset: source.indexOf('"message"'),
            row: 1,
            col: 14,
        });
        expect(error.cause).toBe(cause);
        expect(error.related).toStrictEqual([{ reason: "more" }]);
    });

    test("warn logs at the call, and once only logs a message the first time", async () => {
        const warn = vi.fn();

        await evalSource("a = always()\nb = always()\nc = once()\nd = once()", {
            filename: "main.bconf",
            logger: { warn },
            modifiers: {
                always: (_args, ctx) => {
                    ctx.warn("always");
                    return null;
                },
                once: (_args, ctx) => {
                    ctx.warn("once", { once: true });
                    return null;
                },
            },
        });

        expect(warn.mock.calls).toStrictEqual([
            ["always at main.bconf:1:5"],
            ["always at main.bconf:2:5"],
            ["once at main.bconf:3:5"],
        ]);
    });

    test("once warns only once across imports", async () => {
        const warn = vi.fn();
        const evaluator = new Evaluator({
            filename: "/main.bconf",
            logger: { warn },
            loadFile: makeLoader({
                "/a.bconf": "value = once()",
                "/b.bconf": "value = once()",
            }),
            modifiers: {
                once: (_args, ctx): number => {
                    ctx.warn("shared", { once: true });
                    return 1;
                },
            },
        });

        await evaluator.evaluate(
            parse('...@import "/a.bconf"\n...@import "/b.bconf"\nvalue = once()'),
        );

        expect(warn.mock.calls).toStrictEqual([["shared at /a.bconf:1:9"]]);
    });

    test("load evaluates a file relative to the calling file", async () => {
        const calls: [string, string | undefined][] = [];
        let loaded: { block: BlockValue; exports: ReadonlyMap<string, Value> } | undefined;

        expect(
            await evalSource('...@read "./child.bconf"', {
                filename: "/dir/main.bconf",
                loadFile: (specifier, from) => {
                    calls.push([specifier, from]);
                    return {
                        id: "/dir/child.bconf",
                        source: '$name = "child"\na = 1\n@export { $name }',
                    };
                },
                directives: {
                    read: async (_args, ctx) => {
                        const file = await ctx.load("./child.bconf");
                        loaded = file;
                        return file.block;
                    },
                },
            }),
        ).toStrictEqual({ a: 1 });
        expect(calls).toStrictEqual([["./child.bconf", "/dir/main.bconf"]]);
        expect(loaded?.exports).toStrictEqual(new Map([["$name", "child"]]));
    });

    test("load reports a loader failure with eval.file-load-failed", async () => {
        const error = await getRejection(
            evalSource("@load", {
                filename: "/dir/main.bconf",
                loadFile: () => {
                    throw new Error("disk failure");
                },
                directives: {
                    load: async (_args, ctx) => {
                        await ctx.load("./missing.bconf");
                        return undefined;
                    },
                },
            }),
        );

        expect(error.code).toBe("eval.file-load-failed");
        expect(error.reason).toBe(
            "Failed to load `./missing.bconf` from `/dir/main.bconf`: disk failure",
        );
        expect(error.filename).toBe("/dir/main.bconf");
        expect(error.cause).toBeInstanceOf(Error);
    });

    test("export adds a variable to the document's exports", async () => {
        const evaluation = await new Evaluator({
            modifiers: {
                exportValue: ([value], ctx): null => {
                    ctx.export("$fromFunction", value ?? null);
                    return null;
                },
            },
        }).evaluate(parse("value = exportValue(2)"));

        expect(evaluation.result).toStrictEqual({ value: null });
        expect(evaluation.exports).toStrictEqual(new Map([["$fromFunction", 2]]));
    });

    test.each([
        ["$bad", new Date(0), "Cannot export a Date as `$bad`"],
        ["bad", 1, "Expected an export name starting with `$` but found `bad`"],
    ])("export rejects %j = %o at the call", async (name, value, reason) => {
        const error = await getRejection(
            evalSource("a = 1\nvalue = exportValue()", {
                modifiers: {
                    exportValue: (_args, ctx): null => {
                        ctx.export(name, value as ResolvedValue);
                        return null;
                    },
                },
            }),
        );

        expect(error.code).toBe("eval.function-failed");
        expect(error.reason).toBe(reason);
        expect(error.loc).toStrictEqual({ offset: 14, row: 2, col: 9 });
    });

    test("a stack overflow in a function is reported as too deep", async () => {
        const recurse = (depth: number): number => recurse(depth + 1) + 1;
        const error = await getRejection(
            evalSource("value = overflow()", { modifiers: { overflow: () => recurse(0) } }),
        );

        expect(error.code).toBe("eval.too-deep");
    });

    describe("after", () => {
        const hook: EvaluatorOpts["directives"] = {
            hook: async ([name], ctx) => {
                const label = name === undefined ? "" : toPlain(await ctx.resolve(name));
                ctx.after(() => {
                    log.push(`after ${typeof label === "string" ? label : ""}`);
                });
                return undefined;
            },
        };
        const log: string[] = [];

        test("runs once the whole evaluation has finished, imports included", async () => {
            log.length = 0;
            await evalSource('@hook "main"\n...@import "/child.bconf"\nlast = mark()', {
                filename: "/main.bconf",
                loadFile: makeLoader({ "/child.bconf": '@hook "child"\nvalue = mark()' }),
                modifiers: {
                    mark: () => {
                        log.push("evaluated");
                        return 1;
                    },
                },
                directives: hook,
            });

            expect(log).toStrictEqual(["evaluated", "evaluated", "after main", "after child"]);
        });

        test("passes the calling block in its final state, which a copy does not freeze", async () => {
            let seen: BlockValue | undefined;
            const result = await evalSource(
                "$x = { a = 1\n @snap\n b = 2 }\ncopy = $x\n$x.a = 3\nlast = $x",
                {
                    directives: {
                        snap: (_args, ctx) => {
                            ctx.after((calling) => {
                                seen = calling;
                            });
                            return undefined;
                        },
                    },
                },
            );

            expect(result).toStrictEqual({ copy: { a: 1, b: 2 }, last: { a: 3, b: 2 } });
            expect(seen && toPlain(seen)).toStrictEqual({ a: 3, b: 2 });
        });

        test.each([
            ["the main file", '@hook\n...@import "/child.bconf"', "main.bconf", 1],
            ["an imported file", '...@import "/child.bconf"', "/child.bconf", 2],
        ])("fail keeps the location and filename in %s", async (_label, main, filename, row) => {
            const error = await getRejection(
                evalSource(main, {
                    filename: "main.bconf",
                    loadFile: makeLoader({ "/child.bconf": "a = 1\n@hook" }),
                    directives: {
                        hook: (_args, ctx) => {
                            ctx.after(() => ctx.fail("late failure"));
                            return undefined;
                        },
                    },
                }),
            );

            expect(error.code).toBe("eval.custom");
            expect(error.reason).toBe("late failure");
            expect(error.filename).toBe(filename);
            expect(error.loc?.row).toBe(row);
        });
    });

    describe("scoped", () => {
        const layout: EvaluatorOpts["directives"] = {
            layout: async ([layoutBlock, expression], ctx) => {
                const scoped = ctx.scoped();
                if (layoutBlock?.type === "block") {
                    await scoped.run(layoutBlock.body);
                }
                return expression === undefined ? undefined : scoped.resolve(expression);
            },
        };

        test("variables from run are visible to resolve on the scoped context", async () => {
            expect(
                await evalSource("value = @layout { $x = 5 } $x", { directives: layout }),
            ).toStrictEqual({ value: 5 });
        });

        test("variables from run do not reach the document", async () => {
            const error = await getRejection(
                evalSource("@layout { $x = 5 }\nvalue = $x", { directives: layout }),
            );

            expect(error.code).toBe("eval.undefined-variable");
        });
    });

    describe("lookup", () => {
        test("looks up a nested path", async () => {
            expect(await lookupWithModifier('server = { host = "localhost" }', "server.host")).toBe(
                "localhost",
            );
        });

        test("looks up an index path", async () => {
            expect(await lookupWithModifier('list = ["a", "b"]', "list[1]")).toBe("b");
        });

        test("returns undefined for a missing key", async () => {
            expect(await lookupWithModifier("a = 1", "b")).toBeUndefined();
        });

        test("returns null for a key set to null", async () => {
            expect(await lookupWithModifier("a = null", "a")).toBeNull();
        });

        test("returns a block as a runtime block", async () => {
            const value = await lookupWithModifier("block = { a = 1 }", "block");

            expect(value).toBeInstanceOf(BlockValue);
            expect(toPlain(value as BlockValue)).toStrictEqual({ a: 1 });
        });

        test("rejects an invalid path like ref", async () => {
            const error = await getRejection(
                evalSource("value = probe()", {
                    modifiers: {
                        probe: async (_args, ctx) => {
                            await ctx.lookup("x..y");
                            return null;
                        },
                    },
                }),
            );

            expect(error.code).toBe("eval.invalid-key");
            expect(error.reason).toBe("Invalid key path `x..y`: Expected a key but found `.`");
        });

        test("works from a directive", async () => {
            let seen: Value | undefined;

            await evalSource('server = { host = "localhost" }\n@probe', {
                directives: {
                    probe: async (_args, ctx) => {
                        seen = await ctx.lookup("server.host");
                        return undefined;
                    },
                },
            });

            expect(seen).toBe("localhost");
        });

        test("points at an invalid character inside a string argument", async () => {
            const marked = 'value = probe("a.^.b")';
            const error = await getRejection(
                evalSource(marked.replace("^", ""), {
                    modifiers: {
                        probe: async (_args, ctx) => {
                            const at = ctx.node.args[0];
                            return at === undefined
                                ? null
                                : ((await ctx.lookup("a..b", { at })) ?? null);
                        },
                    },
                }),
            );

            expect(error.code).toBe("eval.invalid-key");
            expect(error.reason).toBe("Invalid key path `a..b`: Expected a key but found `.`");
            expect(error.loc?.offset).toBe(marked.indexOf("^"));
        });

        test("returns a value that later writes do not share", async () => {
            const leak = {
                leak: async ([path]: Value[], ctx: FunctionContext): Promise<Value> =>
                    (await ctx.lookup(typeof path === "string" ? path : "")) ?? null,
            };

            expect(
                await evalSource(
                    `
                        $base = { host = "original"; $secret = "kept" }
                        a = { x = 1 }
                        b = leak("a")
                        b.x = 2
                        c = leak("$base")
                        c.host = "changed"
                        out = $base
                        secret = $base.$secret
                    `,
                    { modifiers: leak },
                ),
            ).toStrictEqual({
                a: { x: 1 },
                b: { x: 2 },
                c: { host: "changed" },
                out: { host: "original" },
                secret: "kept",
            });
        });
    });
});

describe("Errors from custom functions", () => {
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
        expect(error.code).toBe("eval.function-failed");
        const cause = error.cause;
        expect(cause).toBeInstanceOf(Error);
        expect((cause as Error).message).toBe("kaboom");
        expect(error.message).toMatch(/Modifier `boom` threw during evaluation/);
    });

    test("wraps directive throws with the directive name", async () => {
        const error = await getRejection(
            evalSource("@boom", {
                directives: {
                    boom() {
                        throw new Error("kaboom");
                    },
                },
            }),
        );
        expect(error.code).toBe("eval.function-failed");
        expect(error.reason).toBe("Directive `@boom` threw during evaluation: kaboom");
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
        expect(error).toBe(original);
        expect(error.filename).toBe("main.bconf");
        expect(error.message).toMatch(/original failure at main\.bconf:1:1/);
    });
});
