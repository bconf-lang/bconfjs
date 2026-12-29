import { describe, expect, test } from "vitest";
import {
    createEvaluator,
    evalSource,
    getRejection,
    makeLoader,
    parseRecovering,
} from "../../test/helpers.ts";

const INT = { kind: "int" };
const literal = (value: unknown): object => ({ kind: "literal", value });

// Evaluates a document and returns the value of `$T` from it.
async function typeOf(source: string): Promise<unknown> {
    const result = (await evalSource(`${source}\nout = $T`)) as { out: unknown };
    return result.out;
}

describe("@type", () => {
    describe("Arguments", () => {
        test.each([
            ["there is no type", "$T = @type"],
            ["the colon before the details is missing", "$T = @type int { min = 1 }"],
            ["a single colon is followed by contents", "$T = @type array : string"],
            ["nothing follows the colon", "$T = @type int :"],
            ["there is an argument too many", "$T = @type int : { min = 1 } {}"],
        ])("fails when %s", async (_, source) => {
            await expect(evalSource(source)).rejects.toMatchObject({
                code: "eval.invalid-argument",
            });
        });
    });

    describe("Ways to write a type", () => {
        test("an array in a variable is a type for each of its items", async () => {
            expect(
                await typeOf('$value = ["a", [1], { kind = "int" }]\n$T = @type $value'),
            ).toStrictEqual({
                kind: "array",
                items: [literal("a"), { kind: "array", items: [literal(1)], contents: null }, INT],
                contents: null,
            });
        });

        test.each([
            ["a name that is not built in", "@type integer"],
            ["a block in a variable that is not a type", "$v = { a = 1 }\n$T = @type $v"],
            ["a single branch with a condition", '@type (true => "dev")'],
        ])("rejects %s", async (_, source) => {
            const document = source.includes("$T =") ? source : `$T = ${source}`;
            await expect(evalSource(document)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Details", () => {
        test.each([
            ["details that are not a block", "int : 5"],
            ["a kind, which is not a detail", 'int : { kind = "int" }'],
            ["a desc that is not a string", "int : { desc = 1 }"],
            ["examples that are not an array", "int : { examples = 1 }"],
            ["deprecated that is not a boolean", 'int : { deprecated = "yes" }'],
            ["unique that is not a boolean", "array : { unique = 1 }"],
            ["strict that is not a boolean", "block : { strict = null }"],
            ["a min that is not a number", 'int : { min = "1" }'],
            ["a min greater than max, for a number", "number : { min = 2; max = 1.5 }"],
            ["a string length that is a float", "string : { min = 1.0 }"],
            ["values that are not an array", "int : { values = 1 }"],
            ["a value that is not a primitive", "any : { values = [[1]] }"],
            ["a value of the wrong kind", 'int : { values = [1, "a"] }'],
        ])("rejects %s", async (_, type) => {
            await expect(evalSource(`$T = @type ${type}`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Defaults and examples", () => {
        test.each([
            ["the contents", "array : { default = [1] } : string"],
            ["void, which no value matches", "void : { default = null }"],
        ])("must match %s", async (_, type) => {
            await expect(evalSource(`$T = @type ${type}`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });

        test("are not checked for a type with an unbound self, even inside a block type", async () => {
            expect(
                await typeOf(`
                    $List = @type array : { default = [1]; examples = ["a"] } : self
                    $T = @type { list = $List }
                `),
            ).toStrictEqual({
                kind: "block",
                keys: {
                    list: {
                        kind: "array",
                        default: [1],
                        examples: ["a"],
                        contents: { kind: "self" },
                    },
                },
            });
        });
    });

    describe("Contents", () => {
        test("are rejected for a type that has none", async () => {
            await expect(evalSource("$T = @type int :: int")).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Building on a type", () => {
        test("replaces a default with null, since a default cannot be removed", async () => {
            expect(
                await typeOf(
                    "$A = @type any : { default = 1 }\n$T = @type $A : { default = null }",
                ),
            ).toStrictEqual({ kind: "any", default: null });
        });
    });

    describe("Array types", () => {
        test("can spread a type with more items than a function can take arguments", async () => {
            const source = `$a = [${"1,".repeat(200_000)}]\n$T = @type [...$a]\nlast = $T.items[-1]`;
            expect(await evalSource(source)).toStrictEqual({ last: literal(1) });
        });

        test.each([
            ["an item after a spread with contents", "[...@type array :: int, @type int]"],
            ["a spread of a string type", "[...@type string]"],
            ["a max below the listed items", "[@type int, @type int] : { max = 1 }"],
            ["a min above the listed items without contents", "[@type int] : { min = 2 }"],
        ])("rejects %s", async (_, type) => {
            await expect(evalSource(`$T = @type ${type}`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Block types", () => {
        test("take the contents of the last spread that has them", async () => {
            expect(
                await typeOf(
                    "$T = @type { ...@type block :: string; ...@type block :: int; ...@type block }",
                ),
            ).toStrictEqual({ kind: "block", contents: INT });
        });

        test.each([
            ["a key without a type", "{ debug }"],
            [
                "a spread of a union of block types",
                "{ ...@type (@type block | { a = @type int }) }",
            ],
            ["more required keys than max", "{ a = 1; b = 2 } : { max = 1 }"],
        ])("rejects %s", async (_, type) => {
            await expect(evalSource(`$T = @type ${type}`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Pattern keys", () => {
        test("leave out empty text", async () => {
            expect(await typeOf('$T = @type { "${""}${@type string}" = @type int }')).toStrictEqual(
                {
                    kind: "block",
                    patterns: [{ key: [{ kind: "string" }], type: INT }],
                },
            );
        });

        test("cannot contain self", async () => {
            await expect(
                evalSource('$T = @type { "x-${@type self}" = @type int }'),
            ).rejects.toMatchObject({ code: "eval.invalid-type" });
        });

        test("cannot be assigned with ?=", async () => {
            await expect(
                evalSource('$T = @type { "x-${@type string}" ?= @type int }'),
            ).rejects.toMatchObject({ code: "eval.invalid-type" });
        });
    });
});

describe("Documents parsed with recovery", () => {
    test.each(["$T = @type {", "$T = @type { ) }", "$T = @type { a.= @type int }"])(
        "report the invalid syntax in the type of %j",
        async (source) => {
            const { document } = parseRecovering(source);
            const error = await getRejection(createEvaluator().evaluate(document));
            expect(error.code).toBe("eval.invalid-syntax");
        },
    );
});

describe("Type data", () => {
    test.each([
        ['{ kind = "array"; contents = null }', { kind: "array", contents: null }],
        [
            '{ kind = "block"; keys = { b = { kind = "int"; min = null }; a = { kind = "int" } }; optional = ["b", "a"] }',
            { kind: "block", keys: { a: INT, b: INT }, optional: ["a", "b"] },
        ],
    ])("can be written by hand: %s", async (source, data) => {
        expect(await typeOf(`$data = ${source}\n$T = @type $data`)).toStrictEqual(data);
    });

    test("leaves out default entries of a hand-written block type that is spread", async () => {
        expect(
            await typeOf(`
                $data = { kind = "block"; keys = { a = { kind = "int"; max = null } }; optional = [] }
                $T = @type { ...$data }
            `),
        ).toStrictEqual({ kind: "block", keys: { a: INT } });
    });

    test.each([
        ["the kind of a declaration", '{ kind = "modifier" }'],
        ["an unknown entry", '{ kind = "int"; minimum = 1 }'],
        ["a union of something that is not a type", '{ kind = "union"; types = [1] }'],
        ["items that are not an array", '{ kind = "array"; items = 1 }'],
        ["keys that are not a block", '{ kind = "block"; keys = [] }'],
        ["an optional key that is not in keys", '{ kind = "block"; optional = ["port"] }'],
        [
            "an optional key listed twice",
            '{ kind = "block"; keys = { a = { kind = "int" } }; optional = ["a", "a"] }',
        ],
        ["a pattern without a key", '{ kind = "block"; patterns = [{ type = { kind = "any" } }] }'],
        [
            "a pattern without a type",
            '{ kind = "block"; patterns = [{ key = [{ kind = "string" }] }] }',
        ],
        [
            "a pattern with another entry",
            '{ kind = "block"; patterns = [{ key = [{ kind = "string" }]; type = { kind = "any" }; a = 1 }] }',
        ],
        [
            "a pattern key with only text",
            '{ kind = "block"; patterns = [{ key = ["a"]; type = { kind = "any" } }] }',
        ],
        [
            "a pattern key with a type that is not for strings",
            '{ kind = "block"; patterns = [{ key = [{ kind = "int" }]; type = { kind = "any" } }] }',
        ],
        [
            "empty text in a pattern key",
            '{ kind = "block"; patterns = [{ key = ["", { kind = "string" }]; type = { kind = "any" } }] }',
        ],
        [
            "two patterns with the same key",
            '{ kind = "block"; patterns = [{ key = [{ kind = "string" }]; type = { kind = "any" } }, { key = [{ kind = "string"; max = null }]; type = { kind = "int" } }] }',
        ],
    ])("is not valid with %s", async (_, data) => {
        await expect(evalSource(`$data = ${data}\n$T = @type $data`)).rejects.toMatchObject({
            code: "eval.invalid-type",
        });
    });
});

describe("@schema", () => {
    test("accepts a matching document from the spec's first example", async () => {
        const loadFile = makeLoader({
            "./types.bconf": `
                $Port = @type int : { min = 1; max = 65535 }

                $Server = @type {
                    host = @type string : { desc = "The address to listen on" }
                    port ?= $Port
                    mode ?= ("dev" | "prod")
                    labels ?= @type block :: string
                }

                $Config = @type { servers = @type array :: $Server }

                @export { $Config }
            `,
        });
        const main = '$types = @import "./types.bconf"\n@schema $types.$Config\n';

        expect(
            await evalSource(
                `${main}servers = [{ host = "localhost"; port = 8080; labels = { team = "web" } }]`,
                { loadFile },
            ),
        ).toStrictEqual({
            servers: [{ host: "localhost", port: 8080, labels: { team: "web" } }],
        });
        const error = await getRejection(
            evalSource(`${main}servers = [{ host = "a"; port = 0 }]`, { loadFile }),
        );
        expect(error.code).toBe("eval.schema-mismatch");
        expect(error.reason).toContain("servers[0].port");
    });

    test("a block used twice in an array with unique items is not a duplicate", async () => {
        await expect(
            evalSource("$b = {}\n@schema { a = @type array : { unique } }\na = [$b, $b]"),
        ).resolves.toStrictEqual({ a: [{}, {}] });
    });

    describe("The type type", () => {
        test("lets a whole file be a type", async () => {
            const loadFile = makeLoader({
                "./port.bconf": '@schema type\n\nkind = "int"\nmin = 1\nmax = 65535',
            });
            const main = '$Port = @import "./port.bconf"\n@schema { port = $Port }\n';

            await expect(evalSource(`${main}port = 8080`, { loadFile })).resolves.toStrictEqual({
                port: 8080,
            });
            await expect(evalSource(`${main}port = 0`, { loadFile })).rejects.toMatchObject({
                code: "eval.schema-mismatch",
            });
        });
    });

    describe("self", () => {
        test.each(["array :: self", "[@type self]", "(@type self | null)"])(
            "cannot be checked without a block type around it: @schema %s",
            async (type) => {
                await expect(evalSource(`@schema ${type}`)).rejects.toMatchObject({
                    code: "eval.invalid-type",
                });
            },
        );
    });

    describe("Imported files", () => {
        const loadFile = makeLoader({
            broken: '@schema { port = @type int }\nport = "x"',
            nested: '$x = @import "broken"',
        });

        test.each(['...@import "broken"', '$x = @import "broken"', '...@import "nested"'])(
            "are checked too: %s",
            async (source) => {
                await expect(evalSource(source, { loadFile })).rejects.toMatchObject({
                    code: "eval.schema-mismatch",
                    filename: "broken",
                });
            },
        );
    });
});

describe("@declare", () => {
    test("does nothing, and its arguments are not evaluated", async () => {
        await expect(
            evalSource("x = @declare modifier m : { returns = $missing }"),
        ).resolves.toStrictEqual({ x: null });
    });
});
