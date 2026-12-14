import { describe, expect, test } from "vitest";
import { BconfError, type Diagnostic, type ErrorCode } from "../diagnostics/index.js";
import { Parser } from "../parser/parser.js";
import { Evaluator } from "./index.js";
import {
    createArrayLiteralNode,
    createBadExpression,
    createBadStatement,
    createBlockLiteralNode,
    createBooleanLiteralNode,
    createDirectiveNode,
    createDocumentNode,
    createEmbeddedValueChunk,
    createFloatLiteralNode,
    createIdentifierNode,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    createModifierNode,
    createNullLiteralNode,
    createResolverNode,
    createSpreadNode,
    createStringLiteralNode,
    createTextChunk,
    createVariableKeyComponent,
    createVariablePathNode,
} from "../../test/nodes.ts";
import type {
    DirectiveResult,
    EvaluatedValue,
    EvaluatorOpts,
    FileLoader,
    FunctionContext,
    LoadedFile,
    ModifierFn,
    ResolvedValue,
} from "./types.d.ts";
import type { DocumentNode, Expression, KeyValueNode, VariablePathNode } from "../parser/ast.d.ts";

function delay(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
    });
}

function parse(source: string): DocumentNode {
    return new Parser(source).parse().document;
}

async function evalSource(source: string, opts?: EvaluatorOpts): Promise<unknown> {
    const document = parse(source);
    const { result } = await new Evaluator(opts).evaluate(document);
    return result;
}

// Parses source text with both stages recovering, the way the old recovering `parse` did.
function parseRecovering(input: string): {
    document: DocumentNode;
    diagnostics: Diagnostic[];
} {
    const parser = new Parser(input, { recover: true });
    const { document, diagnostics } = parser.parse();
    diagnostics.sort((left, right) => (left.loc?.offset ?? -1) - (right.loc?.offset ?? -1));
    return { document, diagnostics };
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

// `/1` imports `/2`, and so on up to `/last`.
function makeImportChain(last: number): FileLoader {
    const files = Array.from({ length: last }, (_, index) => [
        `/${index + 1}`,
        index + 1 === last ? "a = 1" : `\n@import "/${index + 2}"`,
    ]);
    return makeLoader(Object.fromEntries(files) as Record<string, string>);
}

// Options with an `@part` directive that returns `source` parsed as a document.
function returningDocument(source: string, filename?: string): EvaluatorOpts {
    const document = new Parser(source, filename === undefined ? {} : { filename }).parse()
        .document;
    return { filename: "/main.bconf", directives: { part: () => document } };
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
 * @param {unknown} error
 * @param {ErrorCode} code
 * @returns {string} The reason of the error
 */
function expectReason(error: unknown, code: ErrorCode): string {
    const failure = error as BconfError;
    expect(failure).toBeInstanceOf(BconfError);
    expect(failure.code).toBe(code);
    return failure.reason;
}

function makeString(value: string, start: number): EvaluatedValue {
    return createStringLiteralNode([createTextChunk(value, start)], false, start);
}

/**
 * A plain value nested far past any engine's call stack.
 *
 * @returns {ResolvedValue}
 */
function makeDeepValue(): ResolvedValue {
    let value: ResolvedValue = 1;

    for (let i = 0; i < 20_000; i++) {
        value = [value];
    }

    return value;
}

function makeEntry(name: string, value: Expression, start: number): KeyValueNode {
    return createKeyValueNode(
        createKeyPathNode([createIdentifierNode(name, start)], start),
        "=",
        value,
        start,
    );
}

function makeVariable(name: string, start: number): VariablePathNode {
    return createVariablePathNode([createVariableKeyComponent(name, start)], start);
}

describe("Documents", () => {
    test("evaluates empty documents and empty statements", async () => {
        expect(await evalSource("")).toStrictEqual({});
        expect(await evalSource("   \n\t\n// only a comment\n")).toStrictEqual({});
        expect(await evalSource(";;;\na = 1;;;\n;;;")).toStrictEqual({ a: 1 });
    });
});

describe("File evaluation", () => {
    test("reparses a file when the loader returns different source", async () => {
        const evaluator = new Evaluator({ loadFile: makeSequenceLoader(["v = 1", "v = 2"]) });

        expect((await evaluator.load("config")).result).toStrictEqual({ v: 1 });
        expect((await evaluator.load("config")).result).toStrictEqual({ v: 2 });
    });

    test("decodes bytes from a loader as strict UTF-8", async () => {
        const files: Record<string, Uint8Array> = {
            text: new TextEncoder().encode('name = "é😀"'),
            bom: new TextEncoder().encode("\uFEFFa = 1"),
            doubleBom: new TextEncoder().encode("\uFEFF\uFEFFa = 1"),
            invalid: new Uint8Array([0x61, 0x3d, 0xff]),
        };
        const evaluator = new Evaluator({
            loadFile: (id): LoadedFile => ({ id, source: files[id] ?? "" }),
        });

        expect((await evaluator.load("text")).result).toStrictEqual({ name: "é😀" });
        expect((await evaluator.load("bom")).result).toStrictEqual({ a: 1 });

        // Only one BOM is allowed, so the second one must reach the lexer.
        const doubleBom = await getRejection(evaluator.load("doubleBom"));
        expect(doubleBom.code).toBe("syntax.unexpected");
        expect(doubleBom.reason).toBe("Unexpected character `\uFEFF`");

        const invalid = await getRejection(evaluator.load("invalid"));
        expect(invalid.code).toBe("eval.file-load-failed");
        expect(invalid.cause).toBeInstanceOf(TypeError);
    });

    test("reparses a file imported twice in one document", async () => {
        const document = parse('first = @import "/v"\nsecond = @import "/v"');
        const loadFile = makeSequenceLoader(["v = 1", "v = 2"]);

        expect((await new Evaluator({ loadFile }).evaluate(document)).result).toStrictEqual({
            first: { v: 1 },
            second: { v: 2 },
        });
    });

    test("runs a custom modifier in a shared file once per import", async () => {
        let calls = 0;
        const files: Record<string, string> = {
            "/shared": "value = count()",
            "/a": '@import "/shared"',
            "/b": '@import "/shared"',
            "/main": '@import "/a"\n@import "/b"\n@import "/shared"',
        };
        const evaluator = new Evaluator({
            loadFile: makeLoader(files),
            modifiers: {
                count: (): number => {
                    calls += 1;
                    return calls;
                },
            },
        });

        expect((await evaluator.load("/main")).result).toStrictEqual({ value: 3 });
        expect(calls).toBe(3);

        expect((await evaluator.load("/main")).result).toStrictEqual({ value: 6 });
        expect(calls).toBe(6);
    });

    test("gives nested imports the custom functions of the evaluator", async () => {
        const opts: EvaluatorOpts = {
            loadFile: makeLoader({
                "/a": '@import "/b"',
                "/b": "value = double(2)\n@mark",
            }),
            modifiers: { double: ([value]) => (value as number) * 2 },
            directives: { mark: (_args, ctx) => ctx.toNode({ marked: true }) },
        };

        expect(await evalSource('@import "/a"', opts)).toStrictEqual({ value: 4, marked: true });
    });

    test("evaluates again after the source of an imported file changed", async () => {
        let source = "value = count()";
        let calls = 0;
        const evaluator = new Evaluator({
            loadFile: (): LoadedFile => ({ id: "file", source }),
            modifiers: {
                count: (): number => {
                    calls += 1;
                    return calls;
                },
            },
        });

        expect((await evaluator.load("file")).result).toStrictEqual({ value: 1 });

        source = "value = 7";
        expect((await evaluator.load("file")).result).toStrictEqual({ value: 7 });
        expect(calls).toBe(1);
    });

    test("imports many top-level keys without overflowing the stack", async () => {
        const keys = 150_000;
        const source = Array.from({ length: keys }, (_, index) => `key${index} = ${index}`).join(
            "\n",
        );
        const evaluator = new Evaluator({
            filename: "/main",
            loadFile: makeLoader({ "/many": source }),
        });

        const { result } = await evaluator.evaluate<Record<string, number>>(
            parse('@import "/many"'),
        );

        expect(Object.keys(result)).toHaveLength(keys);
        expect(result.key0).toBe(0);
        expect(result.key149999).toBe(149_999);
    });

    test("locates evaluation errors in an imported file", async () => {
        const evaluator = new Evaluator({
            filename: "/main",
            loadFile: makeLoader({ "/bad": "a = 1\nb = $missing" }),
        });

        const error = await getRejection(evaluator.evaluate(parse('@import "/bad"')));

        expect(error.code).toBe("eval.undefined-variable");
        expect(error.filename).toBe("/bad");
        expect(error.loc).toStrictEqual({ offset: 10, row: 2, col: 5 });
        expect(error.message).toBe("Undefined variable `$missing` at /bad:2:5");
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

        expect(first.result).toStrictEqual({ shared: true, a: 1 });
        expect(second.result).toStrictEqual({ shared: true, b: 1 });
    });

    test("evaluates the same file concurrently from a directive", async () => {
        const files: Record<string, string> = { "/shared": "@wait\nshared = true" };
        const opts: EvaluatorOpts = {
            filename: "/main",
            loadFile: makeLoader(files),
            directives: {
                wait: async (): Promise<undefined> => {
                    await delay(5);
                    return undefined;
                },
                twice: async (_args, ctx): Promise<DirectiveResult> => {
                    const path = createStringLiteralNode(
                        [createTextChunk("/shared", ctx.loc.offset)],
                        false,
                        ctx.loc.offset,
                    );
                    const statement = createDirectiveNode("@import", [path], ctx.loc.offset);
                    const results = await Promise.all([
                        ctx.evaluate(statement),
                        ctx.evaluate(statement),
                    ]);
                    return createIntLiteralNode(results.length, ctx.loc.offset);
                },
            },
        };

        expect((await new Evaluator(opts).evaluate(parse("value = @twice"))).result).toStrictEqual({
            value: 2,
        });
    });

    test("loads a file whose own filename was given", async () => {
        const evaluator = new Evaluator({
            filename: "/a",
            loadFile: makeLoader({ "/a": "a = 1" }),
        });

        expect((await evaluator.load("/a")).result).toStrictEqual({ a: 1 });
    });

    test("uses the filename remembered by the parsed document", async () => {
        const froms: (string | undefined)[] = [];
        const document = new Parser('@import "./child.bconf"\nwho = name()', {
            filename: "/dir/main.bconf",
        }).parse().document;
        const evaluator = new Evaluator({
            loadFile: (specifier, from): LoadedFile => {
                froms.push(from);
                return { id: "/dir/child.bconf", source: "a = 1" };
            },
            modifiers: {
                name: (_args, ctx): string => ctx.filename ?? "",
            },
        });

        expect((await evaluator.evaluate(document)).result).toStrictEqual({
            a: 1,
            who: "/dir/main.bconf",
        });
        expect(froms).toStrictEqual(["/dir/main.bconf"]);
    });

    test("lets the evaluate filename override the document's", async () => {
        const froms: (string | undefined)[] = [];
        const document = new Parser('@import "./child.bconf"', {
            filename: "/dir/main.bconf",
        }).parse().document;

        await new Evaluator({
            filename: "/other/main.bconf",
            loadFile: (_specifier, from): LoadedFile => {
                froms.push(from);
                return { id: "child", source: "" };
            },
        }).evaluate(document);

        expect(document.filename).toBe("/dir/main.bconf");
        expect(froms).toStrictEqual(["/other/main.bconf"]);
    });

    test("uses each document's filename on every evaluate", async () => {
        const froms: (string | undefined)[] = [];
        const evaluator = new Evaluator({
            loadFile: (_specifier, from): LoadedFile => {
                froms.push(from);
                return { id: `${from}/child`, source: "" };
            },
        });

        await evaluator.evaluate(
            new Parser('@import "./child.bconf"', { filename: "/one/main" }).parse().document,
        );
        await evaluator.evaluate(
            new Parser('@import "./child.bconf"', { filename: "/two/main" }).parse().document,
        );

        await evaluator.load("/three");

        expect(froms).toStrictEqual(["/one/main", "/two/main", undefined]);
    });

    test("accepts a URL filename and load specifier", async () => {
        const calls: [string, string | undefined][] = [];
        const filename = new URL("file:///dir/main.bconf");
        const evaluator = new Evaluator({
            filename,
            loadFile: (specifier, from): LoadedFile => {
                calls.push([specifier, from]);
                return { id: "file:///dir/child.bconf", source: "a = 1" };
            },
        });

        expect((await evaluator.load(new URL("file:///dir/child.bconf"))).result).toStrictEqual({
            a: 1,
        });
        expect(calls).toStrictEqual([["file:///dir/child.bconf", filename.href]]);
    });

    test("still rejects real circular file evaluation", async () => {
        const files: Record<string, string> = {
            "/a": '@import "/b"',
            "/b": '@import "/a"',
        };
        const evaluator = new Evaluator({ loadFile: makeLoader(files) });

        const error = await getRejection(evaluator.load("/a"));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.circular-file");
        expect(error.message).toBe("Circular file evaluation: /a -> /b -> /a");
    });

    test("still rejects a cycle when part of it was already loaded", async () => {
        const files: Record<string, string> = {
            "/a": '@import "/c"\n@import "/b"',
            "/b": '@import "/c"\n@import "/a"',
            "/c": "c = 1",
        };
        const evaluator = new Evaluator({ loadFile: makeLoader(files) });

        const error = await getRejection(evaluator.load("/a"));

        expect(error.code).toBe("eval.circular-file");
        expect(error.message).toBe("Circular file evaluation: /a -> /b -> /a");
        expect(error.filename).toBe("/a");
    });

    describe("Import depth", () => {
        const main = '@import "/1"';

        test("allows 20 nested imports by default", async () => {
            expect(await evalSource(main, { loadFile: makeImportChain(20) })).toStrictEqual({
                a: 1,
            });

            const error = await getRejection(evalSource(main, { loadFile: makeImportChain(21) }));
            expect(error.code).toBe("eval.too-deep");
            expect(error.reason).toBe("Imports are nested deeper than 20 files");
            expect(error.loc).toMatchObject({ row: 2, col: 1 });
            expect(error.filename).toBe("/20");
        });

        test.each([0, 1, 2, 30])("can be set to %i", async (maxImportDepth) => {
            const filename = "/main";
            const loads: [string, EvaluatorOpts][] = [
                ["without a filename", {}],
                ["with a filename", { filename }],
            ];

            for (const [name, opts] of loads) {
                const run = (last: number): Promise<unknown> =>
                    evalSource(main, { ...opts, maxImportDepth, loadFile: makeImportChain(last) });

                if (maxImportDepth > 0) {
                    // oxlint-disable-next-line no-await-in-loop -- each case on its own
                    expect(await run(maxImportDepth), name).toStrictEqual({ a: 1 });
                }
                // oxlint-disable-next-line no-await-in-loop -- each case on its own
                expect((await getRejection(run(maxImportDepth + 1))).code, name).toBe(
                    "eval.too-deep",
                );
            }
        });

        test("does not count the file that is loaded directly", async () => {
            const two = new Evaluator({ maxImportDepth: 1, loadFile: makeImportChain(2) });
            const three = new Evaluator({ maxImportDepth: 1, loadFile: makeImportChain(3) });

            expect((await two.load("/1")).result).toStrictEqual({ a: 1 });
            expect((await getRejection(three.load("/1"))).code).toBe("eval.too-deep");
        });

        test("does not limit how many files one document imports", async () => {
            const source = Array.from({ length: 50 }, (_, i) => `x${i} = (@import "/1")`).join(
                "\n",
            );
            const result = await evalSource(source, {
                maxImportDepth: 1,
                loadFile: makeImportChain(1),
            });

            expect(Object.keys(result as object)).toHaveLength(50);
        });
    });

    test("returns the variables exported with @export from evaluate", async () => {
        const document = parse('$$host = "localhost"\n@export { $$host }');

        expect(await new Evaluator().evaluate(document)).toStrictEqual({
            result: {},
            exports: new Map([["$$host", "localhost"]]),
        });
    });

    test("returns the variables exported with @export from load", async () => {
        const evaluator = new Evaluator({
            loadFile: (): LoadedFile => ({
                id: "entry",
                source: '$$host = "localhost"\n@export { $$host }',
            }),
        });

        expect(await evaluator.load("entry")).toStrictEqual({
            result: {},
            exports: new Map([["$$host", "localhost"]]),
        });
    });

    test("starts every evaluate without exports", async () => {
        const evaluator = new Evaluator();

        const first = await evaluator.evaluate(parse('$$host = "localhost"\n@export { $$host }'));
        const second = await evaluator.evaluate(parse("a = 1"));

        expect(first.exports.size).toBe(1);
        expect(second.exports.size).toBe(0);
    });

    test("evaluates two documents at once without sharing variables or exports", async () => {
        let open: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => {
            open = (): void => resolve(undefined);
        });
        let waiting = 0;

        const evaluator = new Evaluator({
            modifiers: {
                hold: async (): Promise<number> => {
                    waiting += 1;
                    const order = waiting;

                    if (waiting === 2) {
                        open?.();
                    }

                    // Both evaluations have to reach this call before either can finish.
                    await gate;
                    return order;
                },
            },
        });

        const source = '$name = "NAME"\n@export { $name }\nname = $name\nheld = hold()';
        const first = evaluator.evaluate(parse(source.replace("NAME", "first")));
        const second = evaluator.evaluate(parse(source.replace("NAME", "second")));
        const [a, b] = await Promise.all([first, second]);

        expect(a.result["name"]).toBe("first");
        expect(a.exports).toStrictEqual(new Map([["$name", "first"]]));
        expect(b.result["name"]).toBe("second");
        expect(b.exports).toStrictEqual(new Map([["$name", "second"]]));

        const held = [Number(a.result["held"]), Number(b.result["held"])];
        expect(held).toContain(1);
        expect(held).toContain(2);
    });
});

describe("Malformed nodes from custom functions", () => {
    const start = 0;
    const unknownNode = { type: "unknown", start } as unknown as Expression;

    test("rejects an unknown node returned by a directive", async () => {
        const error = await getRejection(
            evalSource("value = @custom", {
                directives: { custom: () => unknownNode as unknown as DirectiveResult },
            }),
        );
        expect(expectReason(error, "eval.function-failed")).toBe(
            "Directive `@custom` must return a primitive, block, array, document, or nothing but returned unknown",
        );
        expect(error.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test("rejects an unknown node inside a returned array", async () => {
        const error = await getRejection(
            evalSource("value = @custom", {
                directives: { custom: () => createArrayLiteralNode([unknownNode], start) },
            }),
        );
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.invalid-node");
        expect(error.loc).toStrictEqual({ offset: 0, row: 1, col: 1 });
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

describe("Modifiers", () => {
    describe("Custom modifiers", () => {
        test("supports synchronous and asynchronous modifiers with plain values", async () => {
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

        test("supports structured modifier results", async () => {
            expect(
                await evalSource(
                    `
                            a = array()
                            b = block()
                        `,
                    {
                        modifiers: {
                            array: () => [1, 2],
                            block: () => ({ fromModifier: 6 }),
                        },
                    },
                ),
            ).toStrictEqual({ a: [1, 2], b: { fromModifier: 6 } });
        });

        test("passes every argument type as a plain value", async () => {
            let seen: unknown;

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
            expect(seen).toStrictEqual([
                "text",
                3,
                2.5,
                true,
                null,
                [1, "a"],
                { host: "localhost" },
                7,
            ]);
        });

        test("returns every plain type, including nested values", async () => {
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

        test("rejects values that are not plain at the call location", async () => {
            const circular: Record<string, unknown> = {};
            circular.self = circular;

            const cases: [string, unknown, string][] = [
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

            await Promise.all(
                cases.map(async ([label, value, actual]) => {
                    const error = await getRejection(
                        evalSource("value = echo()", {
                            modifiers: { echo: () => value as ResolvedValue },
                        }),
                    );
                    expect(error, label).toBeDefined();
                    expect(error, label).toBeInstanceOf(BconfError);
                    expect(error.code, label).toBe("eval.function-failed");
                    expect(error.reason, label).toBe(
                        `Modifier \`echo\` must return a plain value but returned ${actual}`,
                    );
                    expect(error.message, label).toBe(
                        `Modifier \`echo\` must return a plain value but returned ${actual} at 1:9`,
                    );
                    expect(error.loc, label).toStrictEqual({ offset: 8, row: 1, col: 9 });
                }),
            );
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
                            wrap { ...$cfg; port = 9000 }
                            $cfg.port = 8081
                            modified = $cfg.port
                            $cfg.list << 3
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

        test("mutating arguments does not affect variables", async () => {
            expect(
                await evalSource(
                    `
                            $cfg = { host = "localhost"; list = [1] }
                            $list = [1, 2]
                            result = mutate($cfg, $list)
                            after = $cfg
                            afterList = $list
                        `,
                    {
                        modifiers: {
                            mutate: (args) => {
                                const config = args[0];
                                const list = args[1];
                                if (
                                    typeof config !== "object" ||
                                    config === null ||
                                    Array.isArray(config) ||
                                    !Array.isArray(list)
                                ) {
                                    throw new Error("unexpected argument types");
                                }
                                config.host = "changed";
                                if (!Array.isArray(config.list)) {
                                    throw new Error("unexpected argument types");
                                }
                                config.list.push(2);
                                list.push(3);
                                return null;
                            },
                        },
                    },
                ),
            ).toStrictEqual({
                result: null,
                after: { host: "localhost", list: [1] },
                afterList: [1, 2],
            });
        });

        test("overriding a built-in name uses the plain convention", async () => {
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
                await evalSource("$x = 1\nblock {\n$x = 5\nvalue = read()\n}", {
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
            let stored = "$y = 3\na = double($x)\n@mark";
            const opts: EvaluatorOpts = {
                modifiers: {
                    double: ([value]) => (value as number) * 2,
                    read: (_args, ctx) =>
                        ctx.resolve(
                            new Parser(stored, { filename: "/stored.bconf" }).parse().document,
                        ),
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
                    expect(expectReason(error, "eval.unknown-modifier")).toBe(
                        `Unknown modifier \`${name}\``,
                    );
                }),
            );

            const notAFunction = await getRejection(
                evalSource("value = nope(1)", {
                    modifiers: { nope: 42 as unknown as ModifierFn },
                }),
            );
            expect(expectReason(notAFunction, "eval.function-failed")).toMatch(
                /^Modifier `nope` threw during evaluation: /,
            );
        });

        test("round-trips an own __proto__ key returned by a modifier", async () => {
            const value = JSON.parse(String.raw`{"__proto__":{"x":1},"y":2}`) as Record<
                string,
                ResolvedValue
            >;
            let seen: Record<string, unknown> | undefined;

            const result = (await evalSource("a = echo({ __proto__ { x = 1 } })\nb = echoPlain()", {
                modifiers: {
                    echo: (args) => {
                        seen = args[0] as Record<string, unknown>;
                        return args[0] ?? null;
                    },
                    echoPlain: () => value,
                },
            })) as Record<string, Record<string, unknown>>;

            expect(seen).toBeDefined();
            expect(Object.hasOwn(seen ?? {}, "__proto__")).toBe(true);
            expect(Object.getPrototypeOf(seen ?? {})).toBe(Object.prototype);
            expect(result).toStrictEqual(
                JSON.parse(String.raw`{"a":{"__proto__":{"x":1}},"b":{"__proto__":{"x":1},"y":2}}`),
            );
            expect(Object.getPrototypeOf(result["b"])).toBe(Object.prototype);
            expect(Object.hasOwn(result["b"] ?? {}, "__proto__")).toBe(true);
        });
    });
});

describe("Custom function context", () => {
    const contextKeys = [
        "loc",
        "env",
        "state",
        "filename",
        "fail",
        "lookup",
        "evaluate",
        "resolve",
        "toNode",
    ];

    test("custom modifiers receive only the public members", async () => {
        let keys: string[] = [];

        await evalSource("value = probe()", {
            modifiers: {
                probe: (_args, ctx) => {
                    keys = Object.keys(ctx);
                    return 1;
                },
            },
        });

        expect(keys).toStrictEqual(contextKeys);
    });

    test("custom directives receive only the public members", async () => {
        let keys: string[] = [];

        await evalSource("@probe", {
            directives: {
                probe: (_args, ctx) => {
                    keys = Object.keys(ctx);
                    return undefined;
                },
            },
        });

        expect(keys).toStrictEqual(contextKeys);
    });

    test("ctx.loc is the call location for modifiers and directives", async () => {
        /** @type {{ offset: number; row: number; col: number } | undefined} */
        let modifierLoc;
        /** @type {{ offset: number; row: number; col: number } | undefined} */
        let directiveLoc;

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

    test("overriding a built-in name receives only the public members", async () => {
        const modifierSeen: string[] = [];
        const directiveSeen: string[] = [];

        await evalSource("value = trim(1)\n@import", {
            modifiers: {
                trim: (_args, ctx) => {
                    modifierSeen.push(...Object.keys(ctx));
                    return 1;
                },
            },
            directives: {
                import: (_args, ctx) => {
                    directiveSeen.push(...Object.keys(ctx));
                    return undefined;
                },
            },
        });

        expect(modifierSeen).toStrictEqual(contextKeys);
        expect(directiveSeen).toStrictEqual(contextKeys);
    });
});

async function lookupWithModifier(
    source: string,
    path: string,
): Promise<ResolvedValue | undefined> {
    let seen: ResolvedValue | undefined;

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

describe("Evaluation context lookup", () => {
    test("looks up a nested path", async () => {
        expect(await lookupWithModifier('server { host = "localhost" }', "server.host")).toBe(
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

    test("returns a block as a plain object", async () => {
        expect(await lookupWithModifier("block { a = 1 }", "block")).toStrictEqual({ a: 1 });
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

        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
        expect(error.code).toBe("eval.invalid-key");
        expect(error.reason).toBe("Invalid key path `x..y`: Expected a key but found `.`");
    });

    test("works from a directive", async () => {
        let seen: ResolvedValue | undefined;

        await evalSource('server { host = "localhost" }\n@probe', {
            directives: {
                probe: async (_args, ctx) => {
                    seen = await ctx.lookup("server.host");
                    return undefined;
                },
            },
        });

        expect(seen).toBe("localhost");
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

describe("Directives", () => {
    describe("Custom directives", () => {
        test("merges blocks returned by statement directives", async () => {
            expect(
                await evalSource("@add\nvalue = 1", {
                    directives: {
                        add: (_args, ctx) =>
                            createBlockLiteralNode(
                                [
                                    makeEntry(
                                        "added",
                                        createIntLiteralNode(42, ctx.loc.offset),
                                        ctx.loc.offset,
                                    ),
                                ],
                                ctx.loc.offset,
                            ),
                    },
                }),
            ).toStrictEqual({ added: 42, value: 1 });
        });

        test("merges documents returned by statement directives", async () => {
            expect(
                await evalSource("@doc\nvalue = 1", {
                    directives: {
                        doc: (_args, ctx) =>
                            createDocumentNode(
                                [
                                    makeEntry(
                                        "fromDoc",
                                        createIntLiteralNode(7, ctx.loc.offset),
                                        ctx.loc.offset,
                                    ),
                                ],
                                "",
                                ctx.loc.offset,
                            ),
                    },
                }),
            ).toStrictEqual({ fromDoc: 7, value: 1 });
        });

        describe("Returned documents", () => {
            test.each([
                ["statement", "a = 1\n@part"],
                ["value", "a = 1\nb = @part"],
            ])(
                "reports positions in the document's file when used as a %s",
                async (_use, source) => {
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
                },
            );

            test.each([
                ["statement", "a = 1\n  @part"],
                ["value", "a = 1\nb=@part"],
            ])("points at the call without a filename when used as a %s", async (_use, source) => {
                const error = await getRejection(
                    evalSource(source, returningDocument("first = 1\n\n\nkey = $missing")),
                );

                expect(error.code).toBe("eval.undefined-variable");
                expect(error.filename).toBe("/main.bconf");
                expect(error.loc).toStrictEqual({
                    offset: source.indexOf("@part"),
                    row: 2,
                    col: 3,
                });
            });

            test("reports later errors in the calling file", async () => {
                const source = "@part\nb = $missing";
                const error = await getRejection(
                    evalSource(source, returningDocument("a = 1", "/dir/part.bconf")),
                );

                expect(error.filename).toBe("/main.bconf");
                expect(error.loc?.row).toBe(2);
            });

            test("shares the root, variables and exports of the calling document", async () => {
                const part = '$$shared = $base\n@export { $$shared }\ncopy = ref("a")';
                const evaluator = new Evaluator(returningDocument(part, "/dir/part.bconf"));
                const { result, exports } = await evaluator.evaluate(
                    parse("$base = 2\na = 1\n@part\nb = $$shared"),
                );

                expect(result).toStrictEqual({ a: 1, copy: 1, b: 2 });
                expect(exports).toStrictEqual(new Map([["$$shared", 2]]));
            });

            test.each([
                ["/dir/part.bconf", "/dir/part.bconf"],
                [undefined, "/main.bconf"],
            ])("resolves imports of a document named %s from %s", async (filename, from) => {
                const calls: unknown[] = [];

                await evalSource("@part", {
                    ...returningDocument('@import "./other.bconf"', filename),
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
                        evalSource("@part", {
                            ...returningDocument(`@import "${path}"`, "/dir/part.bconf"),
                            loadFile: makeLoader({ "/main.bconf": "", "/dir/part.bconf": "" }),
                        }),
                    );

                    expect(error.code).toBe("eval.circular-file");
                },
            );
        });

        test("accepts each literal node kind as a value", async () => {
            const start = 0;
            const directives: Record<string, () => DirectiveResult> = {
                string: () =>
                    createStringLiteralNode([createTextChunk("text", start)], false, start),
                int: () => createIntLiteralNode(1, start),
                float: () => createFloatLiteralNode(1.5, start),
                boolean: () => createBooleanLiteralNode(true, start),
                null: () => createNullLiteralNode(start),
                array: () => createArrayLiteralNode([createIntLiteralNode(2, start)], start),
                block: () =>
                    createBlockLiteralNode(
                        [makeEntry("key", createIntLiteralNode(3, start), start)],
                        start,
                    ),
                doc: () =>
                    createDocumentNode(
                        [makeEntry("key", createIntLiteralNode(4, start), start)],
                        "",
                        start,
                    ),
            };

            expect(
                await evalSource(
                    `
                            a = @string
                            b = @int
                            c = @float
                            d = @boolean
                            e = @null
                            f = @array
                            g = @block
                            h = @doc
                        `,
                    { directives },
                ),
            ).toStrictEqual({
                a: "text",
                b: 1,
                c: 1.5,
                d: true,
                e: null,
                f: [2],
                g: { key: 3 },
                h: { key: 4 },
            });
        });

        test("resolves dynamic content in the calling scope", async () => {
            expect(
                await evalSource(
                    `
                            $name = "world"
                            $items = [1, 2]
                            $extra = { added = 3 }
                            text = @text
                            block = @block
                            array = @array
                        `,
                    {
                        directives: {
                            text: (_args, ctx) =>
                                createStringLiteralNode(
                                    [
                                        createTextChunk("hello ", ctx.loc.offset),
                                        createEmbeddedValueChunk(
                                            makeVariable("$name", ctx.loc.offset),
                                            ctx.loc.offset,
                                        ),
                                    ],
                                    false,
                                    ctx.loc.offset,
                                ),
                            block: (_args, ctx) =>
                                createBlockLiteralNode(
                                    [
                                        createKeyValueNode(
                                            createKeyPathNode(
                                                [
                                                    createVariableKeyComponent(
                                                        "local",
                                                        ctx.loc.offset,
                                                    ),
                                                ],
                                                ctx.loc.offset,
                                            ),
                                            "=",
                                            createIntLiteralNode(10, ctx.loc.offset),
                                            ctx.loc.offset,
                                        ),
                                        makeEntry(
                                            "copy",
                                            makeVariable("$name", ctx.loc.offset),
                                            ctx.loc.offset,
                                        ),
                                        createSpreadNode(
                                            makeVariable("$extra", ctx.loc.offset),
                                            ctx.loc.offset,
                                        ),
                                    ],
                                    ctx.loc.offset,
                                ),
                            array: (_args, ctx) =>
                                createArrayLiteralNode(
                                    [
                                        createSpreadNode(
                                            makeVariable("$items", ctx.loc.offset),
                                            ctx.loc.offset,
                                        ),
                                        createModifierNode(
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
            ).toStrictEqual({
                text: "hello world",
                block: { copy: "world", added: 3 },
                array: [1, 2, "X"],
            });
        });

        test("treats no directive node as null in value position", async () => {
            expect(
                await evalSource("value = @nothing", {
                    directives: { nothing: () => undefined },
                }),
            ).toStrictEqual({ value: null });
        });

        test("throws for unknown directives", async () => {
            await expect(evalSource("@nope")).rejects.toThrow(/Unknown directive/);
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
                    expect(expectReason(error, "eval.unknown-directive")).toBe(
                        `Unknown directive \`@${name}\``,
                    );
                }),
            );
        });

        test("rejects results that are not literal nodes in either position", async () => {
            const start = 0;
            const cases: [string, unknown, string][] = [
                ["a variable", makeVariable("$x", start), "variable"],
                ["a modifier", createModifierNode("upper", [], start), "modifier"],
                ["a resolver", createResolverNode([], start), "resolver"],
                ["a directive", createDirectiveNode("@nested", [], start), "directive"],
                [
                    "a key-value",
                    makeEntry("key", createIntLiteralNode(1, start), start),
                    "keyValue",
                ],
                ["a spread", createSpreadNode(createIntLiteralNode(1, start), start), "spread"],
                ["an identifier", createIdentifierNode("key", start), "identifier"],
                ["a bad expression", createBadExpression(start), "badExpression"],
                ["a bad statement", createBadStatement(start), "badStatement"],
                ["a number", 42, "a value of type `number`"],
                ["a string", "text", "a value of type `string`"],
                ["null", null, "null"],
                ["a plain object", {}, "a value of type `object`"],
            ];

            await Promise.all(
                cases.flatMap(([label, result, actual]) =>
                    ["@probe", "value = @probe"].map(async (source) => {
                        const error = await getRejection(
                            evalSource(source, {
                                directives: { probe: () => result as DirectiveResult },
                            }),
                        );
                        expect(expectReason(error, "eval.function-failed"), label).toBe(
                            `Directive \`@probe\` must return a primitive, block, array, document, or nothing but returned ${actual}`,
                        );
                    }),
                ),
            );
        });

        test("rejects literal nodes other than a block as statements", async () => {
            const start = 0;
            const cases: [string, DirectiveResult, string][] = [
                [
                    "a string",
                    createStringLiteralNode([createTextChunk("text", start)], false, start),
                    "string",
                ],
                ["an int", createIntLiteralNode(1, start), "int"],
                ["a float", createFloatLiteralNode(1.5, start), "float"],
                ["a boolean", createBooleanLiteralNode(true, start), "boolean"],
                ["null", createNullLiteralNode(start), "null"],
                ["an array", createArrayLiteralNode([], start), "array"],
            ];

            await Promise.all(
                cases.map(async ([label, result, actual]) => {
                    const error = await getRejection(
                        evalSource("@probe", { directives: { probe: () => result } }),
                    );
                    expect(expectReason(error, "eval.function-failed"), label).toBe(
                        `Directive \`@probe\` must return a block or nothing but returned ${actual}`,
                    );
                }),
            );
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

        test("merges variables from directive blocks into the current scope", async () => {
            expect(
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
                                                        ctx.loc.offset,
                                                    ),
                                                ],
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
            ).toStrictEqual({ value: "merged" });

            expect(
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
                                                        ctx.loc.offset,
                                                    ),
                                                ],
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
                                                    ctx.loc.offset,
                                                ),
                                            ],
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

    describe("Plain values in directive context", () => {
        test("resolve returns a plain value and toNode converts it back", async () => {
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
                                if (node === undefined || node.type === "identifier") {
                                    return undefined;
                                }
                                const plain = await ctx.resolve(node);
                                return ctx.toNode({
                                    value: plain,
                                    upper: typeof plain === "string" ? plain.toUpperCase() : "",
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
                            if (node === undefined || node.type === "identifier") {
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

        test("merges and reads blocks converted with toNode", async () => {
            const directives = {
                config: (_args: unknown, ctx: FunctionContext): EvaluatedValue =>
                    ctx.toNode({ server: { host: "localhost" } }),
            };

            expect(await evalSource("@config", { directives })).toStrictEqual({
                server: { host: "localhost" },
            });
            expect(
                await evalSource("$cfg = @config\nhost = $cfg.server.host", { directives }),
            ).toStrictEqual({ host: "localhost" });
        });

        test("follows the number rules for returned nodes", async () => {
            const { value } = (await evalSource("value = @number", {
                directives: { number: () => createFloatLiteralNode(-0, 0) },
            })) as { value: number };
            expect(value).toBe(0);

            expect(
                await evalSource("value = @number", {
                    directives: { number: () => createIntLiteralNode(2 ** 60, 0) },
                }),
            ).toStrictEqual({ value: 2n ** 60n });

            const invalid: ["int" | "float", unknown][] = [
                ["int", 1.5],
                ["int", Number.NaN],
                ["int", 2n ** 63n],
                ["int", "1"],
                ["float", Number.POSITIVE_INFINITY],
                ["float", Number.NaN],
                ["float", 1n],
            ];

            await Promise.all(
                invalid.map(async ([type, number]) => {
                    const error = await getRejection(
                        evalSource("value = @number", {
                            directives: {
                                number: () =>
                                    createArrayLiteralNode(
                                        [{ type, value: number, start: 0 } as EvaluatedValue],
                                        0,
                                    ),
                            },
                        }),
                    );
                    expect(expectReason(error, "eval.invalid-node")).toBe(
                        `Invalid node: \`${String(number)}\` is not a valid ${type}`,
                    );
                }),
            );
        });

        test("rejects non-plain values passed to toNode", async () => {
            const error = await getRejection(
                evalSource("@bad", {
                    directives: {
                        bad: (_args, ctx) => ctx.toNode((() => 1) as unknown as ResolvedValue),
                    },
                }),
            );
            expect(error).toBeDefined();
            expect(error).toBeInstanceOf(BconfError);
            expect(expectReason(error, "eval.function-failed")).toBe(
                "Directive `@bad` must return a plain value but returned a function",
            );
            expect(error.loc).toStrictEqual({ offset: 0, row: 1, col: 1 });
        });
    });

    describe("Evaluation context", () => {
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

                            if (arg === undefined || arg.type === "identifier") {
                                return undefined;
                            }

                            return ctx.evaluate(arg);
                        },
                    },
                }),
            ).toStrictEqual({ value: "shared" });

            expect(state).toStrictEqual({ marker: "shared" });
        });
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
                                createArrayLiteralNode(
                                    [
                                        createIntLiteralNode(3, ctx.loc.offset),
                                        createIntLiteralNode(4, ctx.loc.offset),
                                    ],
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
                                createBlockLiteralNode(
                                    [
                                        makeEntry(
                                            "fromDirective",
                                            createIntLiteralNode(5, ctx.loc.offset),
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

describe("Error handling", () => {
    test("reports key path syntax errors without a duplicated location", async () => {
        const error = await getRejection(evalSource('value = ref("x..y")'));
        expect(error).toBeDefined();
        expect(error).toBeInstanceOf(BconfError);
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
                expect(error).toBeDefined();
                expect(error).toBeInstanceOf(BconfError);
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

                expect(error).toBeDefined();
                expect(error).toBeInstanceOf(BconfError);
                expect(error.code).toBe("eval.invalid-syntax");
            }),
        );
    });

    test("reports values that nest past the engine stack as eval.too-deep", async () => {
        const source = `$x = 1\n${"$x = [$x]\n".repeat(5_000)}value = $x\n`;
        const cases: (() => Promise<unknown>)[] = [
            (): Promise<unknown> => new Evaluator().evaluate(parse(source)),
            (): Promise<unknown> =>
                new Evaluator({
                    filename: "deep.bconf",
                    loadFile: makeLoader({ "deep.bconf": source }),
                }).load("deep.bconf"),
        ];

        await Promise.all(
            cases.map(async (run) => {
                const error = await getRejection(run());
                expect(error).toBeDefined();
                expect(error.code).toBe("eval.too-deep");
                expect(error.reason).toBe("Value is nested too deeply");
            }),
        );
    });

    test("reports a deeply nested plain value from a modifier", async () => {
        const error = await getRejection(
            evalSource("value = deep()", { modifiers: { deep: makeDeepValue } }),
        );
        expect(error).toBeDefined();
        expect(error.code).toBe("eval.too-deep");
    });

    test("recognizes stack overflows from other engines", async () => {
        const overflows = [
            Object.assign(new RangeError("Maximum call stack size exceeded"), {
                name: "RangeError",
            }),
            Object.assign(new Error("too much recursion"), { name: "InternalError" }),
        ];

        await Promise.all(
            overflows.map(async (overflow) => {
                const value = {
                    get key(): never {
                        throw overflow;
                    },
                };

                const error = await getRejection(
                    evalSource("value = boom()", { modifiers: { boom: () => value } }),
                );
                expect(error).toBeDefined();
                expect(error.code).toBe("eval.too-deep");
            }),
        );
    });

    test("keeps RangeErrors that are not stack overflows", async () => {
        const value = {
            get key(): never {
                throw new RangeError("out of range");
            },
        };

        const error = await getRejection(
            evalSource("value = boom()", { modifiers: { boom: () => value } }),
        );
        expect(error).toBeDefined();
        expect(error.code).toBe("eval.internal");
    });

    test("reports undefined keys for missing block entries", async () => {
        const error = await getRejection(evalSource("$cfg = { a = 1 }\nvalue = $cfg.missing"));
        expect(error).toBeDefined();
        expect(expectReason(error, "eval.undefined-key")).toBe("Undefined key `missing`");
    });

    test("reports type mismatches for indexed and accessed values", async () => {
        {
            const error = await getRejection(evalSource("$x = 1\nvalue = $x[0]"));
            expect(error).toBeDefined();
            expect(expectReason(error, "eval.type-mismatch")).toBe(
                "Value indexed with `0` must be an array but found int (1)",
            );
        }

        {
            const error = await getRejection(evalSource("$x = 1\nvalue = $x.a"));
            expect(error).toBeDefined();
            expect(expectReason(error, "eval.type-mismatch")).toBe(
                "Value accessed with `a` must be a block but found int (1)",
            );
        }
    });

    test("reports unknown directives with their name", async () => {
        const error = await getRejection(evalSource("@nope"));
        expect(error).toBeDefined();
        expect(expectReason(error, "eval.unknown-directive")).toBe("Unknown directive `@nope`");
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
        expect(error).toBeDefined();
        expect(expectReason(error, "eval.function-failed")).toBe(
            "Directive `@boom` threw during evaluation: kaboom",
        );
    });
});
