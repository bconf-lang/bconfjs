import { describe, expect, test, vi } from "vitest";
import { Evaluator } from "../eval/evaluator.js";
import { typeDirectives } from "bconfjs/types";
import { evalSource, getRejection, makeLoader, parse } from "../../test/helpers.ts";

const withTypes = { directives: typeDirectives };

// The type data of every built-in type without a layout.
const STRING = { kind: "string", min: null, max: null, values: null };
const INT = { kind: "int", min: null, max: null, values: null };
const ANY = { kind: "any", values: null };

// Evaluates a document and returns the value of `$T` from it.
async function typeOf(source: string): Promise<unknown> {
    const result = (await evalSource(`${source}\nout = $T`, withTypes)) as { out: unknown };
    return result.out;
}

// Evaluates a document with schemas checked, and returns the message of the error.
async function schemaError(source: string, code = "eval.schema-mismatch"): Promise<string> {
    const error = await getRejection(evalSource(source, withTypes));
    expect(error.code).toBe(code);
    return error.reason;
}

async function typeError(source: string): Promise<string> {
    const error = await getRejection(evalSource(source, withTypes));
    expect(error.code).toBe("eval.invalid-type");
    return error.reason;
}

describe("@type", () => {
    test("does nothing and warns once when the types subpath is not registered", async () => {
        const warn = vi.fn();
        const result = await evalSource(
            "$a = @type int\n$b = @type $Missing\nout = $a\nother = $b",
            { filename: "main.bconf", logger: { warn } },
        );

        expect(result).toStrictEqual({ out: null, other: null });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("Directive `@type` is not registered at main.bconf:1:6");
    });

    test("warns again on a second evaluation", async () => {
        const warn = vi.fn();
        const evaluator = new Evaluator({ filename: "main.bconf", logger: { warn } });
        const document = parse("$a = @type int\nout = $a");

        await evaluator.evaluate(document);
        await evaluator.evaluate(document);

        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenNthCalledWith(
            1,
            "Directive `@type` is not registered at main.bconf:1:6",
        );
        expect(warn).toHaveBeenNthCalledWith(
            2,
            "Directive `@type` is not registered at main.bconf:1:6",
        );
    });

    describe("Built-in types", () => {
        test.each([
            ["any", ANY],
            ["string", STRING],
            ["number", { kind: "number", min: null, max: null, values: null }],
            ["int", INT],
            ["float", { kind: "float", min: null, max: null, values: null }],
            ["boolean", { kind: "boolean", values: null }],
            ["null", { kind: "null" }],
            ["self", { kind: "self" }],
            ["word", { kind: "word" }],
            ["void", { kind: "void" }],
            ["array", { kind: "array", min: null, max: null, items: [], rest: ANY }],
            ["block", { kind: "block", keys: {}, optional: [], patterns: [] }],
            [
                "modifier",
                { kind: "modifier", name: null, desc: null, params: [], rest: null, returns: ANY },
            ],
            [
                "directive",
                {
                    kind: "directive",
                    name: null,
                    desc: null,
                    params: [],
                    rest: null,
                    returns: ANY,
                    discardable: false,
                },
            ],
        ])("@type %s has every detail with its default", async (name, data) => {
            expect(await typeOf(`$T = @type ${name}`)).toStrictEqual(data);
        });

        test("rejects a name that is not a built-in type", async () => {
            expect(await typeError("$T = @type integer")).toBe(
                "Expected the name of a built-in type or a variable but found word `integer`",
            );
        });

        test("rejects a literal as the type to start from", async () => {
            expect(await typeError('$T = @type "string"')).toBe(
                "Expected the name of a built-in type or a variable but found a string",
            );
        });

        test("rejects a variable that does not hold a type", async () => {
            expect(await typeError('$mode = "dev"\n$T = @type $mode')).toBe(
                "Expected a type but found a string",
            );
        });

        test("rejects @type as a statement, since nothing uses the type", async () => {
            const error = await getRejection(evalSource("@type int", withTypes));
            expect(error.code).toBe("eval.function-failed");
        });
    });

    describe("Layouts", () => {
        test("replaces the details the layout mentions and keeps the others", async () => {
            expect(
                await typeOf(
                    "$Port = @type int : { min = 1; max = 1024 }\n$T = @type $Port : { max = 65535 }",
                ),
            ).toStrictEqual({ kind: "int", min: 1, max: 65535, values: null });
        });

        test("does not change the type it starts from", async () => {
            const result = await evalSource(
                "$Port = @type int : { min = 1 }\n$Low = @type $Port : { max = 2 }\nport = $Port",
                withTypes,
            );
            expect(result).toStrictEqual({
                port: { kind: "int", min: 1, max: null, values: null },
            });
        });

        test("keeps the number type of min and max", async () => {
            expect(await typeOf("$T = @type number : { min = 0.5; max = 2 }")).toStrictEqual({
                kind: "number",
                min: 0.5,
                max: 2,
                values: null,
            });
        });

        test("can use variables, modifiers and spreads", async () => {
            expect(
                await typeOf(`
                    $limits = { min = 1 }
                    $T = @type string : {
                        ...$limits
                        $top = 10
                        max = max($top, 5)
                    }
                `),
            ).toStrictEqual({ kind: "string", min: 1, max: 10, values: null });
        });

        test.each([
            [
                "`boolean` has no `min`",
                "@type boolean : { min = 1 }",
                "Expected a detail of the type `boolean` but found `min`",
            ],
            [
                '"a" is not an integer',
                '@type int : { values = [1, "a"] }',
                "Expected allowed values that are an integer but found a string",
            ],
            [
                "1 is less than `min`",
                "@type int : { min = 5; values = [1] }",
                "Expected allowed values within `min` and `max` but found int (1)",
            ],
            [
                "two items are required but `max` only allows one",
                "@type array : { items = [@type int, @type int]; max = 1 }",
                "Expected `max` to be at least the number of items (2) but found 1",
            ],
            [
                "`min` is greater than `max`",
                "@type int : { min = 2; max = 1 }",
                "Expected `min` to be at most `max` (1) but found 2",
            ],
            [
                "`min` is more than the items when there is no rest",
                "@type array : { items = [@type int]; rest = @type void; min = 2 }",
                "Expected `min` to be at most the number of items (1) but found 2",
            ],
            [
                "a length is negative",
                "@type string : { min = -1 }",
                "Expected `min` to be null or an integer of at least 0 but found int (-1)",
            ],
            [
                "a layout is a variable",
                "$limits = { min = 1 }\n$T = @type int : $limits",
                "Expected a block, resolver or array as the layout but found a value of type `variable`",
            ],
        ])("rejects a layout where %s", async (_, source, message) => {
            expect(await typeError(source.includes("$T") ? source : `$T = ${source}`)).toBe(
                message,
            );
        });

        test("rejects a layout that makes a kept detail invalid", async () => {
            expect(
                await typeError(
                    '$Mode = @type string : { values = ["dev", "prod"] }\n$T = @type $Mode : { max = 3 }',
                ),
            ).toBe("Expected allowed values within `min` and `max` but found string `prod`");
        });

        test("rejects a layout without a colon before it", async () => {
            const error = await getRejection(evalSource("$T = @type int { min = 1 }", withTypes));
            expect(error.code).toBe("eval.invalid-argument");
        });

        test("only sets a detail with ?= if the layout has not set it", async () => {
            expect(await typeOf("$T = @type int : { min = 1; min ?= 2; max ?= 3 }")).toStrictEqual({
                kind: "int",
                min: 1,
                max: 3,
                values: null,
            });
        });
    });

    describe("Layout error locations", () => {
        test.each([
            ['out = @type int : { min = "x" }', 26],
            ['out = @type int : { max = "x" }', 26],
            ["out = @type int : { values = 1 }", 29],
            ['out = @type int : { values = [1, "a"] }', 18],
            ["out = @type array : { items = 1 }", 30],
            ["out = @type modifier : { params = [1] }", 35],
            ["out = @type modifier : { params = [{ optional = 1 }] }", 48],
            ["out = @type modifier : { rest = { optional = true } }", 34],
            ["out = @type modifier : { returns = @type void }", 35],
            ['$d = { min = "x" }\nout = @type int : { ...$d }', 39],
        ])("reports %s at the value", async (source, offset) => {
            const error = await getRejection(evalSource(source, withTypes));
            expect(error.code).toBe("eval.invalid-type");
            expect(error.loc).toMatchObject({ offset });
        });
    });

    describe("Short forms", () => {
        test.each([
            ['@type string : ("dev" | "prod")', { ...STRING, values: ["dev", "prod"] }],
            [
                "@type any : (@type number | null)",
                {
                    kind: "any",
                    values: [
                        { kind: "number", min: null, max: null, values: null },
                        { kind: "null" },
                    ],
                },
            ],
            [
                '@type any : (@type int | "auto")',
                { kind: "any", values: [INT, { ...STRING, values: ["auto"] }] },
            ],
            [
                "@type array : [...@type string]",
                { kind: "array", min: null, max: null, items: [], rest: STRING },
            ],
            [
                "@type array : [@type int, ...@type string]",
                { kind: "array", min: null, max: null, items: [INT], rest: STRING },
            ],
            [
                "@type array : [@type int, @type int]",
                { kind: "array", min: null, max: null, items: [INT, INT], rest: { kind: "void" } },
            ],
        ])("%s", async (source, data) => {
            expect(await typeOf(`$T = ${source}`)).toStrictEqual(data);
        });

        test("adds the values of a type that lists them", async () => {
            expect(
                await typeOf(
                    '$Mode = @type string : ("dev" | "prod")\n$T = @type string : ($Mode | "staging")',
                ),
            ).toStrictEqual({ ...STRING, values: ["dev", "prod", "staging"] });
        });

        test("keeps the other details", async () => {
            expect(
                await typeOf('$T = @type string : { max = 4 }\n$T = @type $T : ("dev")'),
            ).toStrictEqual({
                ...STRING,
                max: 4,
                values: ["dev"],
            });
        });

        test.each([
            [
                "a type without a list of values",
                '$String = @type string\n$T = @type string : ($String | "staging")',
            ],
            [
                "a type with a `max`",
                '$Short = @type string : { values = ["a", "b"]; max = 1 }\n$T = @type string : ($Short | "staging")',
            ],
        ])("rejects a branch that is %s", async (_, source) => {
            expect(await typeError(source)).toBe(
                "Expected a value, or a type with a list of values and no `min` or `max`, but found a type without one",
            );
        });

        test("rejects a branch with a condition", async () => {
            expect(await typeError('$T = @type string : (true => "a" | "b")')).toBe(
                "Expected a branch without a condition in a type but found one with a condition",
            );
        });

        test("rejects values of the wrong kind", async () => {
            expect(await typeError("$T = @type float : (1)")).toBe(
                "Expected allowed values that are a float but found int (1)",
            );
        });

        test("rejects a spread before other items", async () => {
            expect(await typeError("$T = @type array : [...@type string, @type int]")).toBe(
                "Expected a spread only as the last item of an array type but found one before another item",
            );
        });
    });

    describe("Literals as types", () => {
        test.each([
            ['"dev"', { ...STRING, values: ["dev"] }],
            ["8080", { ...INT, values: [8080] }],
            ["1.5", { kind: "float", min: null, max: null, values: [1.5] }],
            ["true", { kind: "boolean", values: [true] }],
            ["null", { kind: "null" }],
            [
                "{ host = @type string }",
                { kind: "block", keys: { host: STRING }, optional: [], patterns: [] },
            ],
            ["[...@type string]", { kind: "array", min: null, max: null, items: [], rest: STRING }],
            ['("dev")', { ...STRING, values: ["dev"] }],
            ['("dev" | "prod")', { ...STRING, values: ["dev", "prod"] }],
            ["(1 | 2)", { ...INT, values: [1, 2] }],
            ["(0.5 | 1)", { kind: "number", min: null, max: null, values: [0.5, 1] }],
            [
                '("auto" | null)',
                { kind: "any", values: [{ ...STRING, values: ["auto"] }, { kind: "null" }] },
            ],
            [
                '("dev" | @type string)',
                { kind: "any", values: [{ ...STRING, values: ["dev"] }, STRING] },
            ],
        ])("%s", async (literal, data) => {
            expect(await typeOf(`$T = @type array : [${literal}]`)).toMatchObject({
                items: [data],
            });
        });

        test("a union with a limited branch is an any with that branch", async () => {
            expect(
                await typeOf(
                    '$Short = @type string : { values = ["a"]; max = 1 }\n$T = @type array : [("dev" | $Short)]',
                ),
            ).toMatchObject({
                items: [
                    {
                        kind: "any",
                        values: [
                            { ...STRING, values: ["dev"] },
                            { ...STRING, max: 1, values: ["a"] },
                        ],
                    },
                ],
            });
        });

        test("never merges arrays", async () => {
            expect(
                await typeOf("$T = @type any : ([...@type string] | [...@type int])"),
            ).toMatchObject({ kind: "any", values: [{ kind: "array" }, { kind: "array" }] });
        });

        test("never merges blocks", async () => {
            expect(
                await typeOf("$T = @type any : ({ a = @type int } | { b = @type int })"),
            ).toMatchObject({ kind: "any", values: [{ kind: "block" }, { kind: "block" }] });
        });

        test("a spread of a single value needs parentheses", async () => {
            expect(await typeOf('$T = @type array : [...("dev")]')).toMatchObject({
                rest: { ...STRING, values: ["dev"] },
            });
        });

        test("rejects a string with an embedded value", async () => {
            expect(await typeError('$x = "a"\n$T = @type array : ["${$x}"]')).toBe(
                "Expected a string without embedded values but found one with an embedded value",
            );
        });
    });

    describe("Block layouts", () => {
        test("describes required and optional keys", async () => {
            expect(
                await typeOf("$T = @type block : { port ?= @type int; host = @type string }"),
            ).toStrictEqual({
                kind: "block",
                keys: { port: INT, host: STRING },
                optional: ["port"],
                patterns: [],
            });
        });

        test("sorts the optional keys by code point", async () => {
            expect(
                await typeOf(
                    '$T = @type block : { b ?= 1; "\u{1F600}" ?= 1; "\u{E000}" ?= 1; a ?= 1 }',
                ),
            ).toMatchObject({ optional: ["a", "b", "\u{E000}", "\u{1F600}"] });
        });

        test("replaces keys on expansion and keeps the others", async () => {
            const result = (await evalSource(
                `
                $Tls = @type block : { cert = @type string }
                $Server = @type block : { host ?= @type string; tls = $Tls }
                replaced = @type $Server : { host = @type string; tls = { key = @type string } }
                expanded = @type $Server : { tls = @type $Tls : { key = @type string } }
            `,
                withTypes,
            )) as Record<string, { keys: Record<string, { keys: object }>; optional: string[] }>;

            expect(result.replaced?.optional).toStrictEqual([]);
            expect(Object.keys(result.replaced?.keys.tls?.keys ?? {})).toStrictEqual(["key"]);
            expect(Object.keys(result.expanded?.keys.tls?.keys ?? {})).toStrictEqual([
                "cert",
                "key",
            ]);
            expect(result.expanded?.optional).toStrictEqual(["host"]);
        });

        test("the last of the same key wins", async () => {
            expect(await typeOf("$T = @type block : { a ?= 1; a = 2 }")).toStrictEqual({
                kind: "block",
                keys: { a: { ...INT, values: [2] } },
                optional: [],
                patterns: [],
            });
        });

        test.each([
            ["a key without a value", "{ debug }", "a key without a type"],
            ["a dotted key", "{ a.b = 1 }", "a key path"],
            ["a spread", "{ ...$x }", "a spread"],
        ])("rejects %s", async (_, layout, found) => {
            expect(await typeError(`$x = {}\n$T = @type block : ${layout}`)).toBe(
                `Expected a single key and its type in a block layout but found ${found}`,
            );
        });

        test("can describe keys named like details", async () => {
            expect(await typeOf("$T = @type block : { min = 1 }")).toMatchObject({
                keys: { min: { ...INT, values: [1] } },
            });
        });
    });

    describe("Pattern keys", () => {
        test("are stored with their parts", async () => {
            expect(
                await typeOf(`
                    $Region = @type string : ("eu" | "us")
                    $T = @type block : { "\${$Region}-\${@type string}x" = @type int }
                `),
            ).toStrictEqual({
                kind: "block",
                keys: {},
                optional: [],
                patterns: [
                    { key: [{ ...STRING, values: ["eu", "us"] }, "-", STRING, "x"], type: INT },
                ],
            });
        });

        test("replace the same pattern and add a different one", async () => {
            expect(
                await typeOf(`
                    $T = @type block : { "x-\${@type string}" = 1; "y-\${@type string}" = 2 }
                    $T = @type $T : { "x-\${@type string}" = 3; "x-\${@type string : { max = 1 }}" = 4 }
                `),
            ).toMatchObject({
                patterns: [
                    { key: ["x-", STRING], type: { values: [3] } },
                    { key: ["y-", STRING], type: { values: [2] } },
                    { key: ["x-", { ...STRING, max: 1 }], type: { values: [4] } },
                ],
            });
        });

        test.each([
            [
                "an int",
                '{ "${@type int}" = @type string }',
                "Expected a type of the kind `string` in a pattern key but found an integer",
            ],
            [
                "a plain string",
                '{ "${$prefix}${@type string}" = @type string }',
                "Expected a type but found a string",
            ],
        ])("rejects %s in a pattern", async (_, layout, message) => {
            expect(await typeError(`$prefix = "x-"\n$T = @type block : ${layout}`)).toBe(message);
        });

        test("can use self in the type of a pattern", async () => {
            expect(
                await typeOf('$T = @type block : { "n-${@type string}" = @type self }'),
            ).toMatchObject({ patterns: [{ key: ["n-", STRING], type: { kind: "self" } }] });
        });

        test("rejects ?= after a pattern key", async () => {
            expect(await typeError('$T = @type block : { "${@type string}" ?= 1 }')).toBe(
                "Expected `=` after a pattern key but found `?=`",
            );
        });
    });

    describe("Type data", () => {
        test("is the same as the spec's example", async () => {
            expect(
                await typeOf(`
                    $T = @type block : {
                        host = @type string
                        port ?= @type int : { min = 1 }
                        tags = [...@type string]
                        "x-\${@type string}" = @type int
                    }
                `),
            ).toStrictEqual({
                kind: "block",
                keys: {
                    host: STRING,
                    port: { ...INT, min: 1 },
                    tags: { kind: "array", min: null, max: null, items: [], rest: STRING },
                },
                optional: ["port"],
                patterns: [{ key: ["x-", STRING], type: INT }],
            });
        });

        test("can be read and expanded", async () => {
            expect(
                await typeOf(`
                    $Server = @type block : { port ?= @type int : { min = 1 } }
                    $T = @type block : {
                        server_port = $Server.keys.port
                        low = @type $Server.keys.port : { max = 1024 }
                    }
                `),
            ).toMatchObject({
                keys: { server_port: { min: 1, max: null }, low: { min: 1, max: 1024 } },
            });
        });

        test("can be written by hand, with defaults for missing details", async () => {
            expect(
                await typeOf(
                    '$hand = { kind = "block"; keys = { a = { kind = "int"; min = 1 } } }\n$T = @type $hand',
                ),
            ).toStrictEqual({
                kind: "block",
                keys: { a: { ...INT, min: 1 } },
                optional: [],
                patterns: [],
            });
        });

        test.each([
            [
                "an unknown detail",
                '{ kind = "int"; size = 1 }',
                "Expected a detail of the type `int` but found `size`",
            ],
            [
                "an unknown kind",
                '{ kind = "integer" }',
                "Expected a type but found a block whose `kind` is `integer`",
            ],
            ["no kind", "{ min = 1 }", "Expected a type but found a block whose `kind` is missing"],
            [
                "a detail that @type would not allow",
                '{ kind = "int"; min = 2; max = 1 }',
                "Expected `min` to be at most `max` (1) but found 2",
            ],
            [
                "an optional key without a type",
                '{ kind = "block"; optional = ["a"] }',
                "Expected the optional keys to have a type but found `a` without one",
            ],
            [
                "a pattern with empty text",
                '{ kind = "block"; patterns = [{ key = ["", { kind = "string" }]; type = { kind = "any" } }] }',
                "Expected the text of a pattern key between its types, and never empty, but found other text",
            ],
            [
                "a pattern with no parts",
                '{ kind = "block"; patterns = [{ key = []; type = { kind = "any" } }] }',
                "Expected a type in a pattern key but found nothing",
            ],
        ])("rejects hand-written data with %s", async (_, data, message) => {
            expect(await typeError(`$hand = ${data}\n$T = @type $hand`)).toBe(message);
        });

        test("can be changed like any other block", async () => {
            expect(await typeOf("$T = @type int\n$T.min = 3\n$T = @type $T")).toStrictEqual({
                ...INT,
                min: 3,
            });
        });
    });

    describe("Types that contain themselves", () => {
        test("are stored as self", async () => {
            expect(
                await typeOf(
                    "$T = @type block : { value = @type int; children ?= [...@type self] }",
                ),
            ).toMatchObject({ keys: { children: { rest: { kind: "self" } } } });
        });
    });

    describe("Modifier and directive types", () => {
        test("describe a modifier", async () => {
            expect(
                await typeOf(`
                    $T = @type modifier : {
                        name = "secret"
                        desc = "Reads a secret from the vault."
                        params = [
                            { name = "path"; type = @type string },
                            { name = "version"; type = @type int; optional },
                        ]
                        returns = @type string
                    }
                `),
            ).toStrictEqual({
                kind: "modifier",
                name: "secret",
                desc: "Reads a secret from the vault.",
                params: [
                    { name: "path", desc: null, type: STRING, optional: false },
                    { name: "version", desc: null, type: INT, optional: true },
                ],
                rest: null,
                returns: STRING,
            });
        });

        test("describe a directive, as in the spec", async () => {
            expect(
                await typeOf(`
                    $T = @type directive : {
                        name = "deny"
                        rest = { name = "service"; type = @type word }
                        returns = @type void
                    }
                `),
            ).toStrictEqual({
                kind: "directive",
                name: "deny",
                desc: null,
                params: [],
                rest: { name: "service", desc: null, type: { kind: "word" } },
                returns: { kind: "void" },
                discardable: false,
            });
        });

        test("read parameter types as literals", async () => {
            expect(
                await typeOf(
                    '$T = @type modifier : { params = [{ name = "kind"; type = ("file" | "directory") }] }',
                ),
            ).toMatchObject({ params: [{ type: { ...STRING, values: ["file", "directory"] } }] });
        });

        test("read a parameter like any other layout", async () => {
            expect(
                await typeOf(`
                    $T = @type modifier : {
                        params = [{ $n = "first"; name = $n; name ?= "second"; ...{ desc = "d" }; desc ?= "e" }]
                    }
                `),
            ).toMatchObject({ params: [{ name: "first", desc: "d" }] });
        });

        test("can add to the parameters of another with a spread", async () => {
            expect(
                await typeOf(`
                    $secret = @type modifier : { name = "secret"; params = [{ name = "path"; type = @type string }] }
                    $T = @type $secret : {
                        name = "secret_number"
                        params = [...$secret.params, { name = "base"; type = @type int; optional }]
                    }
                `),
            ).toMatchObject({
                name: "secret_number",
                params: [{ name: "path" }, { name: "base", optional: true }],
            });
        });

        test("accepts hand-written modifier data with defaults", async () => {
            expect(
                await typeOf(
                    '$hand = { kind = "modifier"; params = [{ name = "a" }] }\n$T = @type $hand',
                ),
            ).toStrictEqual({
                kind: "modifier",
                name: null,
                desc: null,
                params: [{ name: "a", desc: null, type: ANY, optional: false }],
                rest: null,
                returns: ANY,
            });
        });

        test("accepts hand-written directive data with defaults", async () => {
            expect(
                await typeOf(
                    '$hand = { kind = "directive"; params = [{ type = { kind = "word" } }]; rest = { name = "r" } }\n$T = @type $hand',
                ),
            ).toStrictEqual({
                kind: "directive",
                name: null,
                desc: null,
                params: [{ name: null, desc: null, type: { kind: "word" }, optional: false }],
                rest: { name: "r", desc: null, type: ANY },
                returns: ANY,
                discardable: false,
            });
        });

        test.each([
            [
                "a modifier with `optional` in `rest`",
                '{ kind = "modifier"; rest = { optional = true } }',
                "Expected `name`, `desc`, `type` in a parameter but found `optional`",
            ],
            [
                "a directive with `optional` in `rest`",
                '{ kind = "directive"; rest = { optional = true } }',
                "Expected `name`, `desc`, `type` in a parameter but found `optional`",
            ],
            [
                "a modifier parameter with type `word`",
                '{ kind = "modifier"; params = [{ type = { kind = "word" } }] }',
                "Expected a type that describes a value but found a type of the kind `word`",
            ],
        ])("rejects hand-written data for %s", async (_, data, message) => {
            expect(await typeError(`$hand = ${data}\n$T = @type $hand`)).toBe(message);
        });

        test.each([
            [
                "a required parameter after an optional one",
                "@type modifier : { params = [{ optional }, {}] }",
                "Expected the required parameters before the optional ones but found a parameter after one",
            ],
            [
                "`word` as the type of a modifier parameter",
                "@type modifier : { params = [{ type = @type word }] }",
                "Expected a type that describes a value but found a type of the kind `word`",
            ],
            [
                "`void` as what a modifier returns",
                "@type modifier : { returns = @type void }",
                "Expected a type that describes a value but found a type of the kind `void`",
            ],
            [
                "`discardable` on a modifier",
                "@type modifier : { discardable = true }",
                "Expected a detail of the type `modifier` but found `discardable`",
            ],
            [
                "a modifier type inside another type",
                "@type block : { f = @type modifier }",
                "Expected a type that describes a value but found a type of the kind `modifier`",
            ],
        ])("rejects %s", async (_, source, message) => {
            expect(await typeError(`$T = ${source}`)).toBe(message);
        });
    });
});

describe("@schema", () => {
    test("fails when @type is not registered while @schema is", async () => {
        const warn = vi.fn();
        const error = await getRejection(
            evalSource("@schema block : { a = @type int }\na = 1", {
                directives: { schema: typeDirectives.schema },
                filename: "main.bconf",
                logger: { warn },
            }),
        );
        expect(error.code).toBe("eval.invalid-type");
        expect(error.reason).toBe("Expected a type but found null");
        expect(error.loc).toMatchObject({ row: 1, col: 23 });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith("Directive `@type` is not registered at main.bconf:1:23");
    });

    test("does nothing and warns once when the types subpath is not registered", async () => {
        const warn = vi.fn();
        const result = await evalSource(
            "a = @schema $Missing : { a = @nothing }\n@schema $AlsoMissing : { b = @nothing }\nport = 1",
            { filename: "main.bconf", logger: { warn } },
        );

        expect(result).toStrictEqual({ a: null, port: 1 });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
            "Directive `@schema` is not registered at main.bconf:1:5",
        );
    });

    test("accepts a block that matches", async () => {
        expect(
            await evalSource(
                `
                    $Server = @type block : { host = @type string; port ?= @type int }
                    @schema block : { server = $Server; debug ?= @type boolean }
                    server = { host = "localhost"; port = 8080 }
                `,
                withTypes,
            ),
        ).toStrictEqual({ server: { host: "localhost", port: 8080 } });
    });

    test("used as a value, is null and still checks the block it is in", async () => {
        expect(await schemaError("x = @schema block : { b = @type int }\nb = true")).toBe(
            "Expected an integer at `b` but found boolean (true)",
        );
        expect(
            await evalSource("x = @schema block : { b = @type int }\nb = 1", withTypes),
        ).toStrictEqual({ x: null, b: 1 });
    });

    test("checks changes made after the @schema", async () => {
        expect(
            await schemaError(`
                $Server = @type block : { host = @type string; port ?= @type int }
                @schema block : { server = $Server; debug ?= @type boolean }
                server = { host = "localhost"; port = 8080 }
                server.port = "8080"
            `),
        ).toBe("Expected an integer at `server.port` but found string `8080`");
    });

    test.each([
        [
            "a missing key",
            "@schema block : { host = @type string }",
            "Expected a value at `host` but found nothing",
        ],
        [
            "null where the type does not allow it",
            "@schema block : { a ?= @type int }\na = null",
            "Expected an integer at `a` but found null",
        ],
        [
            "a float for an int",
            "@schema block : { a = @type int }\na = 1.0",
            "Expected an integer at `a` but found float (1)",
        ],
        [
            "a value that is not listed",
            '@schema block : { a = ("dev" | "prod") }\na = "test"',
            "Expected one of `dev`, `prod` at `a` but found string `test`",
        ],
        [
            "a string that is too long",
            '@schema block : { a = @type string : { max = 2 } }\na = "\u{1F600}\u{1F600}\u{1F600}"',
            "Expected a string with at most 2 characters at `a` but found 3 characters",
        ],
        [
            "a number below min",
            "@schema block : { a = @type number : { min = 1.5 } }\na = 1",
            "Expected a number of at least 1.5 at `a` but found int (1)",
        ],
        [
            "an array with the wrong items",
            '@schema block : { modes = ["dev", "prod"] }\nmodes = ["dev"]',
            "Expected an array with 2 items at `modes` but found 1 items",
        ],
        [
            "an array shorter than a large minimum",
            "@schema block : { a = @type array : { min = 9223372036854775807 } }\na = []",
            "Expected an array with at least 9223372036854775807 items at `a` but found 0 items",
        ],
        [
            "an item of the wrong type",
            '@schema block : { tags = [...@type string] }\ntags = ["a", 1]',
            "Expected a string at `tags[1]` but found int (1)",
        ],
    ])("rejects %s", async (_, source, message) => {
        expect(await schemaError(source)).toBe(message);
    });

    test("compares numbers by value", async () => {
        expect(await evalSource("@schema block : { a = (1 | 2) }\na = 2", withTypes)).toStrictEqual(
            {
                a: 2,
            },
        );
        expect(
            await evalSource("@schema block : { a = @type number : (1.0) }\na = 1", withTypes),
        ).toStrictEqual({ a: 1 });
    });

    test("a literal block describes a key named like a detail", async () => {
        expect(
            await evalSource(
                '@schema block : { size = { min = 1 } }\nsize = { min = 1; other = "x" }',
                withTypes,
            ),
        ).toStrictEqual({ size: { min: 1, other: "x" } });
    });

    test("every schema of a block must match", async () => {
        expect(
            await schemaError(`
                @schema block : { a = @type int }
                @schema block : { b = @type int }
                a = 1
            `),
        ).toBe("Expected a value at `b` but found nothing");
    });

    test("only checks the variables a schema uses, not the ones in the block", async () => {
        expect(
            await evalSource('@schema block : { a = @type int }\n$b = "x"\na = 1', withTypes),
        ).toStrictEqual({ a: 1 });
    });

    test("points at the @schema", async () => {
        const error = await getRejection(
            evalSource("a = 1\n  @schema block : { a = @type string }", withTypes),
        );
        expect(error.loc).toMatchObject({ row: 2, col: 3 });
    });

    test("the variables it uses must be declared before it", async () => {
        const error = await getRejection(
            evalSource("@schema $Later\n$Later = @type block", withTypes),
        );
        expect(error.code).toBe("eval.undefined-variable");
    });

    test("rejects a self without a block around it", async () => {
        expect(await typeError("@schema array : [...@type self]")).toBe(
            "Expected `self` inside a block type but found it outside one",
        );
    });

    test.each([
        ["a modifier type", "@schema modifier"],
        ["a directive type", "@schema directive"],
    ])("rejects %s", async (_, source) => {
        expect(await typeError(source)).toMatch(/^Expected a type that describes a value/);
    });

    describe("Blocks and copies", () => {
        test("a block that replaces the checked one is not checked", async () => {
            expect(
                await evalSource(
                    `
                        $Server = @type block : { host = @type string; port ?= @type int }
                        server = { @schema $Server; host = "localhost" }
                        server = { host = 1 }
                    `,
                    withTypes,
                ),
            ).toStrictEqual({ server: { host: 1 } });
        });

        test("changes to the same block from outside are checked", async () => {
            expect(
                await schemaError(`
                    server = { @schema block : { port ?= @type int }; host = "localhost" }
                    server.port = "8080"
                `),
            ).toBe("Expected an integer at `port` but found string `8080`");
        });

        test("a copy does not have the schema", async () => {
            expect(
                await evalSource(
                    `
                        $server = { @schema block : { port = @type int }; port = 1 }
                        copy = $server
                        copy.port = "x"
                        other = { ...$server; port = "y" }
                    `,
                    withTypes,
                ),
            ).toStrictEqual({ copy: { port: "x" }, other: { port: "y" } });
        });

        test("the original of a copy is still checked", async () => {
            expect(
                await schemaError(`
                    $server = { @schema block : { port = @type int }; port = 1 }
                    copy = $server
                    $server.port = "x"
                `),
            ).toBe("Expected an integer at `port` but found string `x`");
        });

        test("a schema in a branch that is never reached is not checked", async () => {
            expect(
                await evalSource(
                    "server = (false => { @schema block : { a = @type int } } | { b = 1 })",
                    withTypes,
                ),
            ).toStrictEqual({ server: { b: 1 } });
        });
    });

    describe("Imported files", () => {
        const loadFile = makeLoader({
            base: "@schema block : { port = @type int }\nport = 8080",
            broken: '@schema block : { port = @type int }\nport = "x"',
        });

        test("are checked too", async () => {
            const error = await getRejection(
                evalSource('...@import "broken"', { ...withTypes, loadFile }),
            );
            expect(error.code).toBe("eval.schema-mismatch");
            expect(error.filename).toBe("broken");
        });

        test("are checked when imported into a variable", async () => {
            const error = await getRejection(
                evalSource('$x = @import "broken"', { ...withTypes, loadFile }),
            );
            expect(error.code).toBe("eval.schema-mismatch");
            expect(error.filename).toBe("broken");
        });

        test("do not pass their schema to the block they return", async () => {
            expect(
                await evalSource('...@import "base"\nport = "8080"', { ...withTypes, loadFile }),
            ).toStrictEqual({ port: "8080" });
        });

        test("need a schema in the importing file to check its changes", async () => {
            const error = await getRejection(
                evalSource(
                    '$base = @import "base"\n@schema block : { port = @type int }\n...$base\nport = "8080"',
                    {
                        ...withTypes,
                        loadFile,
                    },
                ),
            );
            expect(error.reason).toBe("Expected an integer at `port` but found string `8080`");
        });
    });

    describe("Pattern keys", () => {
        const headers = `
            $Region = @type string : ("eu" | "us")
            $Id = @type string : { min = 1; max = 3 }
            @schema block : {
                "x-\${@type string}" = @type string
                "\${$Region}-\${$Id}" = @type int
            }
        `;

        test("match keys by their parts", async () => {
            expect(
                await evalSource(`${headers}\nx-trace = "abc"\neu-a1 = 1\nother = true`, withTypes),
            ).toStrictEqual({ "x-trace": "abc", "eu-a1": 1, other: true });
        });

        test("check the value of every matching key", async () => {
            expect(await schemaError(`${headers}\nx-count = 1`)).toBe(
                "Expected a string at `x-count` but found int (1)",
            );
        });

        test("can match an empty part", async () => {
            expect(await schemaError(`${headers}\nx- = 1`)).toBe(
                "Expected a string at `x-` but found int (1)",
            );
        });

        test("a key must match every pattern that matches it", async () => {
            expect(
                await schemaError(`
                    @schema block : {
                        "a\${@type string}" = @type int
                        "\${@type string}b" = @type int : { min = 5 }
                    }
                    ab = 1
                `),
            ).toBe("Expected a number of at least 5 at `ab` but found int (1)");
        });

        test("do not apply to keys listed by name", async () => {
            expect(
                await evalSource(
                    '@schema block : { "x-${@type string}" = @type int; x-name = @type string }\nx-name = "a"',
                    withTypes,
                ),
            ).toStrictEqual({ "x-name": "a" });
        });
    });

    describe("Strict schemas", () => {
        const server = "$Server = @type block : { host = @type string; port ?= @type int }";

        test("reject a key the type does not describe", async () => {
            expect(
                await schemaError(`
                    ${server}
                    @schema block : { server = $Server } { strict }
                    server = { host = "localhost"; prot = 8080 }
                `),
            ).toBe(
                "Expected no key that the type does not describe at `server.prot` but found key `prot`",
            );
        });

        test("allow keys that a pattern describes, or in a block with no keys", async () => {
            expect(
                await evalSource(
                    `
                        @schema block : {
                            "\${@type string}" = @type any
                            meta ?= @type block
                            any ?= @type any
                        } { strict }
                        a = 1
                        meta = { b = 2 }
                        any = { c = 3 }
                    `,
                    withTypes,
                ),
            ).toStrictEqual({ a: 1, meta: { b: 2 }, any: { c: 3 } });
        });

        test("reaches blocks in arrays and in the branches of any", async () => {
            expect(
                await schemaError(`
                    @schema block : { list = [...@type block : { a = @type int }] } { strict }
                    list = [{ a = 1; b = 2 }]
                `),
            ).toBe(
                "Expected no key that the type does not describe at `list[0].b` but found key `b`",
            );
            expect(
                await schemaError(`
                    @schema block : { x = @type any : (@type block : { a = @type int } | null) } { strict }
                    x = { a = 1; b = 2 }
                `),
            ).toMatch(/^Expected .* at `x` but found/);
        });

        test("is off without the option", async () => {
            expect(
                await evalSource(
                    `${server}\n@schema $Server { strict = false }\nhost = "h"\nextra = 1`,
                    withTypes,
                ),
            ).toStrictEqual({ host: "h", extra: 1 });
        });

        test.each([
            [
                "an unknown option",
                "@schema block { loose }",
                "@schema: expected the option `strict` but found `loose`",
            ],
            [
                "a non-boolean",
                "@schema block { strict = 1 }",
                "@schema: expected `strict` to be a boolean but found int (1)",
            ],
            [
                "options that are not a block",
                "@schema block $options",
                "@schema: expected a block of options after the type but found a value of type `variable`",
            ],
        ])("reject %s", async (_, source, message) => {
            const error = await getRejection(evalSource(`$options = {}\n${source}`, withTypes));
            expect(error.reason).toBe(message);
        });
    });

    describe("Types that contain themselves", () => {
        const node = `
            $Node = @type block : { value = @type int; children ?= [...@type self] }
            $Named = @type $Node : { name = @type string }
        `;

        test("check every level", async () => {
            expect(
                await schemaError(`
                    ${node}
                    @schema block : { node = $Node }
                    node = { value = 1; children = [{ value = 2; children = [{ value = "x" }] }] }
                `),
            ).toBe(
                "Expected an integer at `node.children[0].children[0].value` but found string `x`",
            );
        });

        test("mean the expanded type in an expanded type", async () => {
            expect(
                await schemaError(`
                    ${node}
                    @schema block : { node = $Named }
                    node = { name = "a"; value = 1; children = [{ value = 2 }] }
                `),
            ).toBe("Expected a value at `node.children[0].name` but found nothing");
        });
    });

    test("an any of blocks matches one of them", async () => {
        const address = `
            $Address = @type any : (
                | { kind = "tcp"; port = @type int }
                | { kind = "unix"; path = @type string }
            )
            @schema block : { address = $Address }
        `;

        expect(
            await evalSource(`${address}\naddress = { kind = "unix"; path = "/s" }`, withTypes),
        ).toStrictEqual({
            address: { kind: "unix", path: "/s" },
        });
        expect(await schemaError(`${address}\naddress = { kind = "tcp"; path = "/s" }`)).toBe(
            "Expected a value that matches one of the types at `address` but found a block",
        );
    });

    test("the type of a whole file can come from another file", async () => {
        const loadFile = makeLoader({
            types: `
                $Server = @type block : { host = @type string; port ?= @type int }
                $Config = @type block : { servers = [...$Server] }
                @export { $Config }
            `,
        });

        const error = await getRejection(
            evalSource(
                '$types = @import "types"\n@schema $types.$Config\nservers = [{ host = "a"; port = "1" }]',
                {
                    ...withTypes,
                    loadFile,
                },
            ),
        );
        expect(error.reason).toBe("Expected an integer at `servers[0].port` but found string `1`");
    });
});
