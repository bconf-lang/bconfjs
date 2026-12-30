import { describe, expect, test } from "vitest";
import { Parser } from "../tooling.js";
import {
    createEvaluator,
    evalSource,
    getRejection,
    parseRecovering,
    rejectSource,
} from "../../test/helpers.ts";
import type { DirectiveResult, EvaluatorOpts, FunctionContext } from "./types.d.ts";

describe("Keys", () => {
    test("rejects empty resolved keys", async () => {
        await rejectSource(
            `
                    $empty = ""
                    "\${$empty}" = "value"
                `,
            /A key cannot be an empty string/,
        );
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
    test("locates an undefined variable at its start with end positions on", async () => {
        const source = "value = $missing";
        const document = new Parser(source, { endPositions: true }).parse().document;

        const error = await getRejection(createEvaluator().evaluate(document));

        expect(error.code).toBe("eval.undefined-variable");
        expect(error.loc).toStrictEqual({ offset: 8, row: 1, col: 9 });
    });

    test("a path declares a variable that does not exist yet", async () => {
        expect(await evalSource("$x.a = 1\nvalue = $x")).toStrictEqual({ value: { a: 1 } });
    });

    describe("Variables inside copied blocks", () => {
        const base = `
            $base = { $name = "base"; host = "localhost"; inner = { $port = 80; open } }
            $list = [$base]
        `;

        test.each([
            ["an array spread", "$copy = [...$list]", "$copy[0].$name"],
            ["an inline array spread", "$copy = [...[{ $a = 1 }]]", "$copy[0].$a"],
            ["a modifier", "$copy = coalesce(null, $base)", "$copy.$name"],
        ])("are left out when copied through %s", async (_how, copy, read) => {
            await expect(evalSource(`${base}\n${copy}`)).resolves.toBeDefined();
            await expect(evalSource(`${base}\n${copy}\nvalue = ${read}`)).rejects.toThrow(
                /Undefined variable/,
            );
        });
    });
});

describe("Strings", () => {
    test("rejects blocks inside embedded values", async () => {
        await rejectSource(
            `
                    $cfg = { host = "localhost" }
                    bad = "Value: \${$cfg}"
                `,
            /Expected `string \| number \| boolean \| null`, found `block`/,
        );
    });
});

describe("Blocks", () => {
    test("reassigning a key keeps its position", async () => {
        const result = (await evalSource("a = 1\nb = 2\na = 3")) as Record<string, unknown>;

        expect(Object.entries(result)).toStrictEqual([
            ["a", 3],
            ["b", 2],
        ]);
    });
});

describe("Spreads", () => {
    describe("Arrays", () => {
        test("spreads custom modifier and directive results into arrays", async () => {
            expect(
                await evalSource(
                    `
                            c = [...array()]
                            d = [...@array]
                        `,
                    {
                        modifiers: {
                            array: () => [1, 2],
                        },
                        directives: {
                            array: () => [3, 4],
                        },
                    },
                ),
            ).toStrictEqual({ c: [1, 2], d: [3, 4] });
        });
    });

    describe("Blocks", () => {
        test("spreads custom modifier and directive results into blocks", async () => {
            expect(
                await evalSource(
                    `
                            server = {
                                ...block()
                                ...@block
                            }
                        `,
                    {
                        modifiers: {
                            block: () => ({ fromModifier: 6 }),
                        },
                        directives: {
                            block: () => ({ fromDirective: 5 }),
                        },
                    },
                ),
            ).toStrictEqual({
                server: {
                    fromModifier: 6,
                    fromDirective: 5,
                },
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
                /Expected `block`, found `array`/,
            );

            await rejectSource(
                `
                        $cfg = { a = 1 }
                        arr = [...$cfg]
                    `,
                /Expected `array`, found `block`/,
            );
        });
    });
});

describe("Resolvers", () => {
    test("rejects non-boolean conditions and missing fallbacks", async () => {
        await rejectSource(
            `
                    $env = "prod"
                    port = ($env => 3000 | 8080)
                `,
            /Expected `boolean`, found `"prod"`/,
        );

        await rejectSource(`port = (false => 443)`, /Every condition is `false`/);
    });
});

describe("Errors", () => {
    test.each([
        ["a key path", "a. = 1", 3],
        ["an embedded key", '"a${}" = 1', 4],
        ["a key escape", String.raw`"a\q" = 1`, 2],
        ["a string escape", String.raw`a = "b\q"`, 6],
    ])("rejects bad syntax in %s with its own location", async (_kind, source, offset) => {
        const document = parseRecovering(source).document;
        const error = await getRejection(createEvaluator().evaluate(document));
        expect(error.code).toBe("eval.invalid-syntax");
        expect(error.loc?.offset).toBe(offset);
    });

    test("rejects bad syntax nodes", async () => {
        const rejection = (async (): Promise<unknown> => {
            const document = parseRecovering("value = ").document;
            return createEvaluator().evaluate(document);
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
                    await Promise.all(expressions.map((arg) => ctx.resolve(arg)));

                    return undefined;
                },
            },
        };

        const document = parseRecovering(source).document;
        const error = await getRejection(createEvaluator(opts).evaluate(document));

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
            expect(error.reason).toBe("Cannot read item `0` of `int`");
        }

        {
            const error = await getRejection(evalSource("$x = 1\nvalue = $x.a"));
            expect(error.code).toBe("eval.type-mismatch");
            expect(error.reason).toBe("Cannot read key `a` of `int`");
        }
    });

    test("reports a variable read from a value that cannot have one", async () => {
        const error = await getRejection(evalSource("$n = 1\nx = $n.$b"));
        expect(error.reason).toBe("Cannot read variable `$b` of `int`");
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
        expect(error.reason).toBe("Undefined item `5`: the array has 2 items");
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
