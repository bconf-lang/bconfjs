import { describe, expect, test } from "vitest";
import { Evaluator } from "./evaluator.js";
import { Parser } from "../parser/parser.js";
import { evalSource, getRejection, makeLoader, parse } from "../../test/helpers.ts";
import { directive, int, string, text } from "../../test/nodes.ts";
import type {
    DirectiveResult,
    EvaluatorOpts,
    FileLoader,
    LoadedFile,
    ResolvedValue,
} from "./types.d.ts";

// `/1` imports `/2`, and so on up to `/last`.
function makeImportChain(last: number): FileLoader {
    const files = Array.from({ length: last }, (_, index) => [
        `/${index + 1}`,
        index + 1 === last ? "a = 1" : `\n...@import "/${index + 2}"`,
    ]);
    return makeLoader(Object.fromEntries(files) as Record<string, string>);
}

// Returns the next source on each call.
function makeSequenceLoader(sources: string[]): FileLoader {
    let calls = 0;
    return (specifier) => {
        const source = sources[calls] ?? "";
        calls += 1;
        return { id: specifier, source };
    };
}

// A plain value nested far past any engine's call stack.
function makeDeepValue(): ResolvedValue {
    let value: ResolvedValue = 1;

    for (let i = 0; i < 20_000; i++) {
        value = [value];
    }

    return value;
}

// Returns a function that resolves once it has been called twice, so that both callers are running
// at the same time. It resolves with the order of the calls.
function makeBarrier(): () => Promise<number> {
    let calls = 0;
    let open: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
        open = resolve;
    });

    return async () => {
        calls += 1;
        const order = calls;

        if (order === 2) {
            open?.();
        }

        await gate;
        return order;
    };
}

describe("Loading files", () => {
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
        expect(invalid.code).toBe("syntax.unexpected");
        expect(invalid.reason).toBe("Invalid UTF-8");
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
            "/a": '...@import "/shared"',
            "/b": '...@import "/shared"',
            "/main": '...@import "/a"\n...@import "/b"\n...@import "/shared"',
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
                "/a": '...@import "/b"',
                "/b": "value = double(2)\n...@mark",
            }),
            modifiers: { double: ([value]) => (value as number) * 2 },
            directives: { mark: (_args, ctx) => ctx.toNode({ marked: true }) },
        };

        expect(await evalSource('...@import "/a"', opts)).toStrictEqual({
            value: 4,
            marked: true,
        });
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
            parse('...@import "/many"'),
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

        const error = await getRejection(evaluator.evaluate(parse('...@import "/bad"')));

        expect(error.code).toBe("eval.undefined-variable");
        expect(error.filename).toBe("/bad");
        expect(error.loc).toStrictEqual({ offset: 10, row: 2, col: 5 });
        expect(error.message).toBe("Undefined variable `$missing` at /bad:2:5");
    });

    test("loads a file whose own filename was given", async () => {
        const evaluator = new Evaluator({
            filename: "/a",
            loadFile: makeLoader({ "/a": "a = 1" }),
        });

        expect((await evaluator.load("/a")).result).toStrictEqual({ a: 1 });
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
        expect(error.code).toBe("eval.file-load-failed");
        expect(error.filename).toBe("/main.bconf");
        const cause = error.cause;
        expect(cause).toBeInstanceOf(Error);
        expect((cause as Error).message).toBe("disk failure");
    });

    test.each([
        [
            "with no loader and no filename",
            { loadFile: null },
            "eval.no-file-loader",
            "No file loader is configured for `./a`",
            undefined,
        ],
        [
            "with no loader and a filename",
            { filename: "/m", loadFile: null },
            "eval.no-file-loader",
            "No file loader is configured for `./a`",
            "/m",
        ],
        [
            "with a failing loader and no filename",
            {
                loadFile: (): never => {
                    throw new Error("nope");
                },
            },
            "eval.file-load-failed",
            "Failed to load `./a`: nope",
            undefined,
        ],
        [
            "with a failing loader and a filename",
            {
                filename: "/m",
                loadFile: (): never => {
                    throw new Error("nope");
                },
            },
            "eval.file-load-failed",
            "Failed to load `./a` from `/m`: nope",
            "/m",
        ],
    ])(
        "reports an import failure %s",
        async (_case, opts: EvaluatorOpts, code, reason, filename) => {
            const error = await getRejection(evalSource('\n @import "./a"', opts));

            expect(error.code).toBe(code);
            expect(error.reason).toBe(reason);
            expect(error.filename).toBe(filename);
            expect(error.loc).toStrictEqual({ offset: 2, row: 2, col: 2 });
        },
    );

    test("reports a non-error loader failure as a string", async () => {
        const error = await getRejection(
            evalSource('\n @import "./a"', { loadFile: () => Promise.reject("nope") }),
        );

        expect(error.code).toBe("eval.file-load-failed");
        expect(error.reason).toBe("Failed to load `./a`: nope");
    });
});

describe("Filenames", () => {
    test("uses the filename remembered by the parsed document", async () => {
        const froms: (string | undefined)[] = [];
        const document = new Parser('...@import "./child.bconf"\nwho = name()', {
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
        const document = new Parser('...@import "./child.bconf"', {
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
            new Parser('...@import "./child.bconf"', { filename: "/one/main" }).parse().document,
        );
        await evaluator.evaluate(
            new Parser('...@import "./child.bconf"', { filename: "/two/main" }).parse().document,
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
});

describe("Exports", () => {
    test("returns the variables exported with @export from evaluate", async () => {
        const document = parse('$host = "localhost"\n@export { $host }');

        expect(await new Evaluator().evaluate(document)).toStrictEqual({
            result: {},
            exports: new Map([["$host", "localhost"]]),
        });
    });

    test("returns the variables exported with @export from load", async () => {
        const evaluator = new Evaluator({
            loadFile: (): LoadedFile => ({
                id: "entry",
                source: '$host = "localhost"\n@export { $host }',
            }),
        });

        expect(await evaluator.load("entry")).toStrictEqual({
            result: {},
            exports: new Map([["$host", "localhost"]]),
        });
    });

    test("starts every evaluate without exports", async () => {
        const evaluator = new Evaluator();

        const first = await evaluator.evaluate(parse('$host = "localhost"\n@export { $host }'));
        const second = await evaluator.evaluate(parse("a = 1"));

        expect(first.exports.size).toBe(1);
        expect(second.exports.size).toBe(0);
    });
});

describe("Concurrent evaluation", () => {
    test("evaluates a shared file concurrently without a false circular error", async () => {
        const both = makeBarrier();
        const files: Record<string, string> = {
            a: '...@import "shared"\na = 1',
            b: '...@import "shared"\nb = 1',
            shared: "@wait\nshared = true",
        };
        const evaluator = new Evaluator({
            loadFile: makeLoader(files),
            directives: {
                wait: async (): Promise<undefined> => {
                    await both();
                    return undefined;
                },
            },
        });

        const [first, second] = await Promise.all([evaluator.load("a"), evaluator.load("b")]);

        expect(first.result).toStrictEqual({ shared: true, a: 1 });
        expect(second.result).toStrictEqual({ shared: true, b: 1 });
    });

    test("evaluates the same file concurrently from a directive", async () => {
        const both = makeBarrier();
        const files: Record<string, string> = { "/shared": "@wait\nshared = true" };
        const opts: EvaluatorOpts = {
            filename: "/main",
            loadFile: makeLoader(files),
            directives: {
                wait: async (): Promise<undefined> => {
                    await both();
                    return undefined;
                },
                twice: async (_args, ctx): Promise<DirectiveResult> => {
                    const path = string([text("/shared", ctx.loc.offset)], false, ctx.loc.offset);
                    const statement = directive("@import", [path], ctx.loc.offset);
                    const results = await Promise.all([
                        ctx.evaluate(statement),
                        ctx.evaluate(statement),
                    ]);
                    return int(results.length, ctx.loc.offset);
                },
            },
        };

        expect((await new Evaluator(opts).evaluate(parse("value = @twice"))).result).toStrictEqual({
            value: 2,
        });
    });

    test("evaluates two documents at once without sharing variables or exports", async () => {
        const both = makeBarrier();
        const evaluator = new Evaluator({
            modifiers: { hold: both },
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

describe("Circular files", () => {
    test("rejects a cycle when part of it was already loaded", async () => {
        const files: Record<string, string> = {
            "/a": '...@import "/c"\n...@import "/b"',
            "/b": '...@import "/c"\n...@import "/a"',
            "/c": "c = 1",
        };
        const evaluator = new Evaluator({ loadFile: makeLoader(files) });

        const error = await getRejection(evaluator.load("/a"));

        expect(error.code).toBe("eval.circular-file");
        expect(error.message).toBe("Circular file evaluation: /a -> /b -> /a");
        expect(error.filename).toBe("/a");
    });

    test("reports circular file evaluation with a chain", async () => {
        const files = {
            "/a.bconf": '...@import "/b.bconf"',
            "/b.bconf": '...@import "/a.bconf"',
        };

        const error = await getRejection(
            evalSource('...@import "/a.bconf"', {
                filename: "/main.bconf",
                loadFile: makeLoader(files),
            }),
        );
        expect(error.code).toBe("eval.circular-file");
        expect(error.message).toMatch(/a\.bconf.*b\.bconf.*a\.bconf/);
    });
});

describe("Import depth", () => {
    const main = '...@import "/1"';

    test("allows 20 nested imports by default", async () => {
        expect(await evalSource(main, { loadFile: makeImportChain(20) })).toStrictEqual({
            a: 1,
        });

        const error = await getRejection(evalSource(main, { loadFile: makeImportChain(21) }));
        expect(error.code).toBe("eval.too-deep");
        expect(error.reason).toBe("Imports are nested deeper than 20 files");
        expect(error.loc).toMatchObject({ row: 2, col: 4 });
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
            expect((await getRejection(run(maxImportDepth + 1))).code, name).toBe("eval.too-deep");
        }
    });

    test("does not count the file that is loaded directly", async () => {
        const two = new Evaluator({ maxImportDepth: 1, loadFile: makeImportChain(2) });
        const three = new Evaluator({ maxImportDepth: 1, loadFile: makeImportChain(3) });

        expect((await two.load("/1")).result).toStrictEqual({ a: 1 });
        expect((await getRejection(three.load("/1"))).code).toBe("eval.too-deep");
    });

    test("does not limit how many imports one document has", async () => {
        const source = Array.from({ length: 50 }, (_, i) => `x${i} = (@import "/1")`).join("\n");
        const result = await evalSource(source, {
            maxImportDepth: 1,
            loadFile: makeImportChain(1),
        });

        expect(Object.keys(result as object)).toHaveLength(50);
    });
});

describe("Engine errors", () => {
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
                expect(error.code).toBe("eval.too-deep");
                expect(error.reason).toBe("Value is nested too deeply");
            }),
        );
    });

    test("reports a deeply nested plain value from a modifier", async () => {
        const error = await getRejection(
            evalSource("value = deep()", { modifiers: { deep: makeDeepValue } }),
        );
        expect(error.code).toBe("eval.too-deep");
    });

    test.each([
        [
            "RangeError",
            Object.assign(new RangeError("Maximum call stack size exceeded"), {
                name: "RangeError",
            }),
        ],
        [
            "InternalError",
            Object.assign(new Error("too much recursion"), { name: "InternalError" }),
        ],
    ])("recognizes stack overflows from a %s", async (_engine, overflow) => {
        const value = {
            get key(): never {
                throw overflow;
            },
        };

        const error = await getRejection(
            evalSource("value = boom()", { modifiers: { boom: () => value } }),
        );
        expect(error.code).toBe("eval.too-deep");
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
        expect(error.code).toBe("eval.internal");
    });
});
