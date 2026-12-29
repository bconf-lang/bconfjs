import { describe, expect, test } from "vitest";
import {
    createEvaluator,
    evalSource,
    getRejection,
    makeLoader,
    parseRecovering,
} from "../../test/helpers.ts";

const STRING = { kind: "string" };
const INT = { kind: "int" };
const NUMBER = { kind: "number" };
const literal = (value: unknown): object => ({ kind: "literal", value });

// Evaluates a document and returns the value of `$T` from it.
async function typeOf(source: string): Promise<unknown> {
    const result = (await evalSource(`${source}\nout = $T`)) as { out: unknown };
    return result.out;
}

// Checks that a document fails its schema, and that the reason names the path of the bad value.
async function expectMismatch(source: string, path?: string): Promise<void> {
    const error = await getRejection(evalSource(source));
    expect(error.code).toBe("eval.schema-mismatch");
    if (path !== undefined) {
        expect(error.reason).toContain(path);
    }
}

describe("@type", () => {
    describe("Arguments", () => {
        test.each([
            ["there is no type", "$T = @type"],
            ["the colon before the details is missing", "$T = @type int { min = 1 }"],
            ["a single colon is followed by contents", "$T = @type array : string"],
            ["nothing follows the colon", "$T = @type int :"],
            ["nothing follows the double colon", "$T = @type array ::"],
            ["nothing follows the second colon", "$T = @type array : { min = 1 } :"],
            ["the double colon has no whitespace after it", "$T = @type array ::string"],
            ["there is an argument too many", "$T = @type int : { min = 1 } {}"],
        ])("fails when %s", async (_, source) => {
            await expect(evalSource(source)).rejects.toMatchObject({
                code: "eval.invalid-argument",
            });
        });
    });

    describe("Ways to write a type", () => {
        test.each([
            ["any", { kind: "any" }],
            ["string", STRING],
            ["number", NUMBER],
            ["int", INT],
            ["float", { kind: "float" }],
            ["boolean", { kind: "boolean" }],
            ["array", { kind: "array" }],
            ["block", { kind: "block" }],
            ["type", { kind: "type" }],
            ["self", { kind: "self" }],
            ["word", { kind: "word" }],
            ["void", { kind: "void" }],
        ])("the name %s gives a type with only its kind", async (name, data) => {
            expect(await typeOf(`$T = @type ${name}`)).toStrictEqual(data);
        });

        test.each([
            ['"dev"', "dev"],
            ["8080", 8080],
            ["1.5", 1.5],
            ["1.0", 1],
            ["true", true],
            ["null", null],
        ])("the primitive %s is a literal type", async (source, value) => {
            expect(await typeOf(`$T = @type ${source}`)).toStrictEqual(literal(value));
        });

        test.each([
            [
                "a resolver is a union",
                '@type ("dev" | "prod")',
                { kind: "union", types: [literal("dev"), literal("prod")] },
            ],
            [
                "a leading pipe changes nothing",
                "@type (| @type int | null)",
                { kind: "union", types: [INT, literal(null)] },
            ],
            ["a resolver with one branch is that branch", '@type ("dev")', literal("dev")],
            [
                "a union inside a union is kept",
                '@type (("a" | "b") | "c")',
                {
                    kind: "union",
                    types: [{ kind: "union", types: [literal("a"), literal("b")] }, literal("c")],
                },
            ],
            [
                "an array lists the type of each item and has no contents",
                "@type [@type int, @type int]",
                { kind: "array", items: [INT, INT], contents: null },
            ],
            ["an empty array has contents = null", "@type []", { kind: "array", contents: null }],
            [
                "a block lists the type of each key",
                "@type { host = @type string }",
                { kind: "block", keys: { host: STRING } },
            ],
            ["an empty block lists no keys", "@type {}", { kind: "block" }],
            [
                "a key of a written block is never read as an entry of a type",
                '@type { kind = "int" }',
                { kind: "block", keys: { kind: literal("int") } },
            ],
            ["a modifier is evaluated", '@type lower("DEV")', literal("dev")],
        ])("%s", async (_, source, data) => {
            expect(await typeOf(`$T = ${source}`)).toStrictEqual(data);
        });

        test.each([
            ["a primitive is a literal type", '"dev"', literal("dev")],
            ["a block is the type it holds", '{ kind = "int"; min = 1 }', { ...INT, min: 1 }],
            [
                "an array is a type for each of its items",
                '["a", [1], { kind = "int" }]',
                {
                    kind: "array",
                    items: [
                        literal("a"),
                        { kind: "array", items: [literal(1)], contents: null },
                        INT,
                    ],
                    contents: null,
                },
            ],
            ["a resolver that is not written as a type is resolved", '("a" | "b")', literal("a")],
        ])("in a variable, %s", async (_, value, data) => {
            expect(await typeOf(`$value = ${value}\n$T = @type $value`)).toStrictEqual(data);
        });

        test.each([
            ["a name that is not built in", "@type integer"],
            ["a malformed number, which has no value", "@type 007"],
            ["a block in a variable that is not a type", "$v = { a = 1 }\n$T = @type $v"],
            [
                "an array in a variable with an item that is not a type",
                "$v = [{ a = 1 }]\n$T = @type $v",
            ],
            [
                "a block inside a type that lacks its own @type",
                "$owner = { name = @type string }\n$T = @type { owner = $owner }",
            ],
            ["a branch with a condition", '@type (true => "dev" | "prod")'],
            ["a single branch with a condition", '@type (true => "dev")'],
        ])("rejects %s", async (_, source) => {
            const document = source.includes("$T =") ? source : `$T = ${source}`;
            await expect(evalSource(document)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });

        test("nests types to any depth, as in the spec", async () => {
            expect(
                await typeOf(`
                    $Name = @type string : { min = 1 }
                    $version = 2

                    $T = @type {
                        name = $Name
                        version = $version  // Only \`2\` matches
                        mode = ("dev" | "prod")
                        size = [@type int, @type int]
                        owner = {
                            name = $Name;
                            email ?= @type string
                        }
                    }
                `),
            ).toStrictEqual({
                kind: "block",
                keys: {
                    name: { ...STRING, min: 1 },
                    version: literal(2),
                    mode: { kind: "union", types: [literal("dev"), literal("prod")] },
                    size: { kind: "array", items: [INT, INT], contents: null },
                    owner: {
                        kind: "block",
                        keys: { name: { ...STRING, min: 1 }, email: STRING },
                        optional: ["email"],
                    },
                },
            });
        });

        test("copies the types inside it", async () => {
            expect(
                await typeOf("$Name = @type string\n$T = @type { a = $Name }\n$Name.min = 1"),
            ).toStrictEqual({ kind: "block", keys: { a: STRING } });
        });
    });

    describe("Details", () => {
        test("keeps the details that every type has", async () => {
            expect(
                await typeOf(`
                    $T = @type int : { desc = "A port"; default = 80; examples = [80, 443]; deprecated }
                `),
            ).toStrictEqual({
                ...INT,
                desc: "A port",
                default: 80,
                examples: [80, 443],
                deprecated: true,
            });
        });

        test.each([
            [
                "int",
                "{ min = -1; max = 1; values = [0] }",
                { ...INT, min: -1, max: 1, values: [0] },
            ],
            ["number", "{ min = 0.5; max = 2 }", { ...NUMBER, min: 0.5, max: 2 }],
            ["float", "{ min = -1.5; max = -1.5 }", { kind: "float", min: -1.5, max: -1.5 }],
            [
                "string",
                '{ min = 1; max = 3; values = ["a"] }',
                { ...STRING, min: 1, max: 3, values: ["a"] },
            ],
            ["any", '{ values = ["dev", 1, null] }', { kind: "any", values: ["dev", 1, null] }],
            ["boolean", "{ values = [true] }", { kind: "boolean", values: [true] }],
            [
                "array",
                "{ min = 0; max = 3; unique }",
                { kind: "array", min: 0, max: 3, unique: true },
            ],
            [
                "block",
                "{ min = 1; max = 2; strict }",
                { kind: "block", min: 1, max: 2, strict: true },
            ],
        ])("keeps the details of %s", async (name, details, data) => {
            expect(await typeOf(`$T = @type ${name} : ${details}`)).toStrictEqual(data);
        });

        test.each([
            ["int", "{ desc = null; examples = []; deprecated = false }"],
            ["int", "{ min = null; max = null; values = null }"],
            ["array", "{ unique = false }"],
            ["block", "{ strict = false }"],
        ])("leaves out the details of %s that equal their default: %s", async (name, details) => {
            expect(await typeOf(`$T = @type ${name} : ${details}`)).toStrictEqual({ kind: name });
        });

        test("keeps default = null, since null is a value like any other", async () => {
            expect(await typeOf("$T = @type any : { default = null }")).toStrictEqual({
                kind: "any",
                default: null,
            });
        });

        test.each([
            ["a variable", "$d = { min = 1 }\n$T = @type int : $d"],
            ["a spread", "$d = { min = 1 }\n$T = @type int : { ...$d }"],
            ["a resolver", "$T = @type int : (true => { min = 1 } | {})"],
            ["a modifier", 'd = { min = 1 }\n$T = @type int : ref("d")'],
            ["variables inside", "$T = @type int : { $low = 0; min = max($low, 1) }"],
        ])("can be written with %s", async (_, source) => {
            expect(await typeOf(source)).toStrictEqual({ ...INT, min: 1 });
        });

        test("accepts the spec's example", async () => {
            expect(
                await typeOf(`
                    $limits = { min = 1; max = 65535 }
                    $T = @type int : { ...$limits; default = 8080; desc = "The port to listen on" }
                `),
            ).toStrictEqual({
                ...INT,
                min: 1,
                max: 65535,
                default: 8080,
                desc: "The port to listen on",
            });
        });

        test.each([
            ["any", "min = 1"],
            ["string", "strict = true"],
            ["number", "unique = true"],
            ["int", "minimum = 1"],
            ["float", "strict = true"],
            ["boolean", "min = 1"],
            ["array", "values = [1]"],
            ["block", "unique = true"],
            ["type", "values = null"],
            ["self", "min = 1"],
            ["word", "values = null"],
            ["void", "max = 1"],
            ["8080", "min = 1"],
            ['("a" | "b")', 'values = ["a"]'],
            ["int", 'kind = "int"'],
        ])("rejects a detail that %s does not have: %s", async (type, detail) => {
            await expect(evalSource(`$T = @type ${type} : { ${detail} }`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });

        test.each([
            ["details that are not a block", "int : 5"],
            ["a desc that is not a string", "int : { desc = 1 }"],
            ["examples that are not an array", "int : { examples = 1 }"],
            ["deprecated that is not a boolean", 'int : { deprecated = "yes" }'],
            ["unique that is not a boolean", "array : { unique = 1 }"],
            ["strict that is not a boolean", "block : { strict = null }"],
            ["a min that is not a number", 'int : { min = "1" }'],
            ["a max that is not a number", "string : { max = true }"],
            ["a min greater than max, for a number", "number : { min = 2; max = 1.5 }"],
            ["a min greater than max, for a length", "string : { min = 2; max = 1 }"],
            ["a string length that is a float", "string : { min = 1.0 }"],
            ["a string length that is negative", "string : { min = -1 }"],
            ["an array length that is negative", "array : { max = -1 }"],
            ["a number of keys that is a float", "block : { max = 1.5 }"],
            ["values that are not an array", "int : { values = 1 }"],
            ["a value that is not a primitive", "any : { values = [[1]] }"],
            ["a value of the wrong kind", 'int : { values = [1, "a"] }'],
            ["a float among the values of int", "int : { values = [1.0] }"],
            ["an int among the values of float", "float : { values = [1] }"],
            ["a value below min", "int : { min = 5; values = [1] }"],
            ["a value shorter than min", 'string : { min = 2; values = ["a", "eu"] }'],
        ])("rejects %s", async (_, type) => {
            await expect(evalSource(`$T = @type ${type}`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Defaults and examples", () => {
        test.each([
            ["the type", 'int : { default = "a" }'],
            ["a limit", "int : { min = 1; default = 0 }"],
            ["the allowed values", 'string : { values = ["a"]; default = "b" }'],
            ["a float default for int", "int : { default = 1.0 }"],
            ["null where it is not allowed", "string : { default = null }"],
            ["one of the examples", "int : { min = 1; examples = [1, 0] }"],
            ["the contents", "array : { default = [1] } : string"],
            ["the keys of a block", "{ a = @type int } : { default = {} }"],
            ["a union", '("dev" | "prod") : { default = "test" }'],
            ["word, which no value matches", 'word : { default = "a" }'],
            ["void, which no value matches", "void : { default = null }"],
            [
                "a self that has a block type around it",
                "{ next ?= @type self } : { default = { next = 1 } }",
            ],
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
        test.each([
            ["array :: string", { kind: "array", contents: STRING }],
            ["block :: string", { kind: "block", contents: STRING }],
            [
                "array :: array :: int",
                { kind: "array", contents: { kind: "array", contents: INT } },
            ],
            ['["run"] :: string', { kind: "array", items: [literal("run")], contents: STRING }],
            [
                '{ accept = "json" } :: string',
                { kind: "block", keys: { accept: literal("json") }, contents: STRING },
            ],
            [
                "array : { max = 3 } : string : { min = 1 }",
                { kind: "array", max: 3, contents: { ...STRING, min: 1 } },
            ],
            ["array :: any", { kind: "array" }],
            ["[] :: any", { kind: "array" }],
            ["block :: any", { kind: "block", contents: { kind: "any" } }],
        ])("@type %s", async (source, data) => {
            expect(await typeOf(`$T = @type ${source}`)).toStrictEqual(data);
        });

        test.each([
            "any",
            "string",
            "number",
            "int",
            "float",
            "boolean",
            "type",
            "self",
            "word",
            "void",
            '"a"',
            '("a" | "b")',
            "(@type array | @type block)",
        ])("%s cannot have contents", async (type) => {
            await expect(evalSource(`$T = @type ${type} :: int`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Building on a type", () => {
        const tags = '$Tags = @type array : { min = 1; desc = "Tags" } : string';
        const data = { kind: "array", min: 1, desc: "Tags", contents: STRING };

        test.each([
            ["replaces the given details", "@type $Tags : { max = 5 }", { ...data, max: 5 }],
            [
                "removes a detail that is set to its default",
                "@type $Tags : { min = null }",
                { kind: "array", desc: "Tags", contents: STRING },
            ],
            ["replaces the contents", "@type $Tags :: int", { ...data, contents: INT }],
            [
                "can use the contents it had",
                "@type $Tags :: $Tags.contents : { min = 5 }",
                { ...data, contents: { ...STRING, min: 5 } },
            ],
        ])("%s", async (_, source, expected) => {
            expect(await typeOf(`${tags}\n$T = ${source}`)).toStrictEqual(expected);
        });

        test("does not change the type it starts from", async () => {
            expect(
                await typeOf(`
                    $T = @type int : { min = 1 }
                    $Other = @type $T : { min = 2 }
                `),
            ).toStrictEqual({ ...INT, min: 1 });
        });

        test("keeps the listed items when the contents are replaced", async () => {
            expect(
                await typeOf('$C = @type ["run"] :: string\n$T = @type $C :: int'),
            ).toStrictEqual({ kind: "array", items: [literal("run")], contents: INT });
        });

        test("works from any expression that resolves to a type", async () => {
            expect(
                await typeOf(`
                    $Server = @type { port ?= @type int : { min = 1 } }
                    $T = @type $Server.keys.port : { max = 1024 }
                `),
            ).toStrictEqual({ ...INT, min: 1, max: 1024 });
        });

        test("replaces a default with null, since a default cannot be removed", async () => {
            expect(
                await typeOf(
                    "$A = @type any : { default = 1 }\n$T = @type $A : { default = null }",
                ),
            ).toStrictEqual({ kind: "any", default: null });
        });

        test.each([
            ["a kept min", `${tags}\n$T = @type $Tags : { max = 0 }`],
            ["a kept default", "$A = @type int : { default = 1 }\n$T = @type $A : { min = 2 }"],
            [
                "the number of required keys",
                "$A = @type { a = @type int }\n$T = @type $A : { max = 0 }",
            ],
        ])("applies the rules to the result, including %s", async (_, source) => {
            await expect(evalSource(source)).rejects.toMatchObject({ code: "eval.invalid-type" });
        });
    });

    describe("Array types", () => {
        test("can spread a type with more items than a function can take arguments", async () => {
            const source = `$a = [${"1,".repeat(200_000)}]\n$T = @type [...$a]\nlast = $T.items[-1]`;
            expect(await evalSource(source)).toStrictEqual({ last: literal(1) });
        });

        const point = "$Point = @type [@type number, @type number]";

        test.each([
            [
                "a spread adds the listed items",
                "@type [@type string, ...$Point]",
                { kind: "array", items: [STRING, NUMBER, NUMBER], contents: null },
            ],
            [
                "items can follow a spread of a type without contents",
                "@type [...$Point, @type string]",
                { kind: "array", items: [NUMBER, NUMBER, STRING], contents: null },
            ],
            [
                "a spread adds the contents",
                "@type [@type string, ...@type array :: int]",
                { kind: "array", items: [STRING], contents: INT },
            ],
            [
                "contents after the array replace those of a spread",
                "@type [...@type array :: int] :: string",
                { kind: "array", contents: STRING },
            ],
            [
                "a min above the listed items is fine with contents",
                "@type [@type int] : { min = 2 } : int",
                { kind: "array", items: [INT], min: 2, contents: INT },
            ],
        ])("%s", async (_, source, data) => {
            expect(await typeOf(`${point}\n$T = ${source}`)).toStrictEqual(data);
        });

        test.each([
            ["an item after a spread with contents", "[...@type array :: int, @type int]"],
            ["an item after a spread with the contents any", "[...@type array, @type int]"],
            [
                "a spread after a spread with contents",
                "[...@type array :: int, ...@type [@type int]]",
            ],
            ["a spread of a string type", "[...@type string]"],
            ["a spread of a block type", "[...@type block]"],
            ["a max below the listed items", "[@type int, @type int] : { max = 1 }"],
            ["a min above the listed items without contents", "[@type int] : { min = 2 }"],
        ])("rejects %s", async (_, type) => {
            await expect(evalSource(`$T = @type ${type}`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Block types", () => {
        test("lists required and optional keys, with the optional ones sorted by code point", async () => {
            expect(
                await typeOf(
                    '$T = @type { b ?= 1; "\u{1F600}" ?= 1; "\u{E000}" ?= 1; a ?= 1; "c" = 1 }',
                ),
            ).toMatchObject({ optional: ["a", "b", "\u{E000}", "\u{1F600}"] });
        });

        test("assigns variables, which are not part of the type", async () => {
            expect(
                await typeOf(`
                    $T = @type {
                        // A comment and empty statements are allowed too.
                        ;;
                        $Text = @type string
                        $Text ?= @type int
                        a = $Text
                    }
                `),
            ).toStrictEqual({ kind: "block", keys: { a: STRING } });
        });

        test("scopes the variables to the block", async () => {
            await expect(
                evalSource("$T = @type { $Text = @type string; a = $Text }\nb = $Text"),
            ).rejects.toMatchObject({ code: "eval.undefined-variable" });
        });

        test.each([
            ["the last one is required", "{ a ?= 1; a = 2 }", { a: literal(2) }, undefined],
            ["the last one is optional", "{ a = 1; a ?= 2 }", { a: literal(2) }, ["a"]],
            ["a spread replaces a key", "{ a ?= 1; ...{ a = 2 } }", { a: literal(2) }, undefined],
            [
                "a key replaces a spread one",
                "{ ...{ a ?= 1 }; a = 2 }",
                { a: literal(2) },
                undefined,
            ],
            ["a spread keeps keys optional", "{ ...{ a ?= 1 } }", { a: literal(1) }, ["a"]],
        ])("when a key is listed twice, %s", async (_, source, keys, optional) => {
            expect(await typeOf(`$T = @type ${source}`)).toStrictEqual(
                optional === undefined
                    ? { kind: "block", keys }
                    : { kind: "block", keys, optional },
            );
        });

        test.each([
            [
                "takes the contents of a spread, but not its details",
                '{ ...@type block : { strict; min = 1; desc = "d" } : string }',
                { kind: "block", contents: STRING },
            ],
            [
                "takes the contents of the last spread",
                "{ ...@type block :: string; ...@type block :: int; ...@type block }",
                { kind: "block", contents: INT },
            ],
            [
                "replaces the contents of a spread with the ones given after it",
                "{ ...@type block :: string } :: int",
                { kind: "block", contents: INT },
            ],
        ])("%s", async (_, source, data) => {
            expect(await typeOf(`$T = @type ${source}`)).toStrictEqual(data);
        });

        test("can build on the keys of another, as in the spec", async () => {
            const text = { ...STRING, min: 1 };
            expect(
                await typeOf(`
                    $Server = @type {
                        $Text = @type string : { min = 1 }
                        host = $Text
                        port ?= @type int
                        tls ?= { cert = $Text; key = $Text }
                    }

                    $T = @type {
                        ...$Server
                        name = @type string
                        port = @type $Server.keys.port : { min = 1 }  // Now required
                    }
                `),
            ).toStrictEqual({
                kind: "block",
                keys: {
                    host: text,
                    port: { ...INT, min: 1 },
                    tls: { kind: "block", keys: { cert: text, key: text } },
                    name: STRING,
                },
                optional: ["tls"],
            });
        });

        test.each([
            ["a key without a type", "{ debug }"],
            ["a dotted key", "{ a.b = @type int }"],
            ["a key with an array index", "{ a[0] = @type int }"],
            ["a directive as a statement", "{ @export {} }"],
            ["a spread of the keys of a type", "{ ...$Server.keys }"],
            ["a spread of a type that is not a block type", "{ ...@type string }"],
            [
                "a spread of a union of block types",
                "{ ...@type (@type block | { a = @type int }) }",
            ],
            ["more required keys than max", "{ a = 1; b = 2 } : { max = 1 }"],
        ])("rejects %s", async (_, type) => {
            await expect(
                evalSource(`$Server = @type { host = @type string }\n$T = @type ${type}`),
            ).rejects.toMatchObject({ code: "eval.invalid-type" });
        });
    });

    describe("Pattern keys", () => {
        test("are stored with their texts and types, as in the spec", async () => {
            expect(
                await typeOf(`
                    $prefix = "x"
                    $Region = @type ("eu" | "us")

                    $T = @type {
                        "\${$prefix}-\${@type string}" = @type string
                        "\${$Region}-port" = @type int
                    }
                `),
            ).toStrictEqual({
                kind: "block",
                patterns: [
                    { key: ["x-", STRING], type: STRING },
                    {
                        key: [{ kind: "union", types: [literal("eu"), literal("us")] }, "-port"],
                        type: INT,
                    },
                ],
            });
        });

        test.each([
            [
                "merges adjacent text",
                '"a${"b"}c${1}${1.0}${null}-${@type string}d"',
                ["abc11.0null-", STRING, "d"],
            ],
            ["leaves out empty text", '"${""}${@type string}"', [STRING]],
            [
                "accepts a literal string type",
                '"${@type "a"}-${@type string : { max = 1 }}"',
                [literal("a"), "-", { ...STRING, max: 1 }],
            ],
        ])("%s", async (_, key, parts) => {
            expect(await typeOf(`$T = @type { ${key} = @type int }`)).toStrictEqual({
                kind: "block",
                patterns: [{ key: parts, type: INT }],
            });
        });

        test.each([
            ['"a-${"b"}"', "a-b"],
            ['"${("eu" | "us")}-port"', "eu-port"],
        ])("%s only has primitives, so it is the plain key %s", async (key, name) => {
            expect(await typeOf(`$T = @type { ${key} ?= @type int }`)).toStrictEqual({
                kind: "block",
                keys: { [name]: INT },
                optional: [name],
            });
        });

        test("replace the same pattern, which keeps its position", async () => {
            expect(
                await typeOf(`
                    $A = @type { "x-\${@type string}" = 1; "y-\${@type string}" = 2 }
                    $T = @type {
                        ...$A
                        "x-\${@type string}" = 3
                        "x-\${@type string : { max = 1 }}" = 4
                    }
                `),
            ).toStrictEqual({
                kind: "block",
                patterns: [
                    { key: ["x-", STRING], type: literal(3) },
                    { key: ["y-", STRING], type: literal(2) },
                    { key: ["x-", { ...STRING, max: 1 }], type: literal(4) },
                ],
            });
        });

        test.each([
            ["an int", '"x-${@type int}"'],
            ["any", '"x-${@type any}"'],
            ["self", '"x-${@type self}"'],
            ["a literal that is not a string", '"x-${@type 1}"'],
            ["a union with a branch that is not a string", '"x-${@type (@type string | null)}"'],
            ["a block that is not a type", '"x-${$block}"'],
        ])("rejects %s in a key", async (_, key) => {
            await expect(
                evalSource(`$block = { a = 1 }\n$T = @type { ${key} = @type int }`),
            ).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });

        test("rejects ?=", async () => {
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
        [
            "the union example",
            '@type ("dev" | @type string : { min = 5 })',
            { kind: "union", types: [literal("dev"), { kind: "string", min: 5 }] },
        ],
        [
            "the array example",
            '@type ["run"] :: boolean',
            { kind: "array", items: [literal("run")], contents: { kind: "boolean" } },
        ],
        [
            "the block example",
            '@type { host = @type string; port ?= @type int; "x-${@type string}" = null } : { strict }',
            {
                kind: "block",
                keys: { host: STRING, port: INT },
                optional: ["port"],
                patterns: [{ key: ["x-", STRING], type: literal(null) }],
                strict: true,
            },
        ],
    ])("matches %s of the spec", async (_, source, data) => {
        expect(await typeOf(`$T = ${source}`)).toStrictEqual(data);
    });

    test.each([
        ['{ kind = "any"; values = null; desc = null }', { kind: "any" }],
        ['{ kind = "boolean"; examples = []; deprecated = false }', { kind: "boolean" }],
        ['{ kind = "number"; min = null; max = null; values = null }', NUMBER],
        ['{ kind = "float" }', { kind: "float" }],
        ['{ kind = "string"; default = "a" }', { ...STRING, default: "a" }],
        ['{ kind = "array"; items = []; unique = false; min = null }', { kind: "array" }],
        ['{ kind = "array"; contents = { kind = "any"; desc = null } }', { kind: "array" }],
        ['{ kind = "array"; contents = null }', { kind: "array", contents: null }],
        [
            '{ kind = "block"; keys = {}; optional = []; patterns = []; contents = null; strict = false }',
            { kind: "block" },
        ],
        [
            '{ kind = "block"; keys = { b = { kind = "int"; min = null }; a = { kind = "int" } }; optional = ["b", "a"] }',
            { kind: "block", keys: { a: INT, b: INT }, optional: ["a", "b"] },
        ],
        ['{ kind = "literal"; value = null }', literal(null)],
        [
            '{ kind = "union"; types = [{ kind = "int"; max = null }] }',
            { kind: "union", types: [INT] },
        ],
        ['{ kind = "type" }', { kind: "type" }],
        ['{ kind = "self" }', { kind: "self" }],
        ['{ kind = "word" }', { kind: "word" }],
        ['{ kind = "void" }', { kind: "void" }],
    ])("can be written by hand: %s", async (source, data) => {
        expect(await typeOf(`$data = ${source}\n$T = @type $data`)).toStrictEqual(data);
    });

    test.each([
        ["inside a written type", "$T = @type { a = $data }", { kind: "block", keys: { a: INT } }],
        ["as a spread", "$T = @type { ...{ a = $data } }", { kind: "block", keys: { a: INT } }],
    ])("leaves out default entries of hand-written data %s", async (_, source, expected) => {
        expect(
            await typeOf(`$data = { kind = "int"; min = null; deprecated = false }\n${source}`),
        ).toStrictEqual(expected);
    });

    test("leaves out default entries of a hand-written block type that is spread", async () => {
        expect(
            await typeOf(`
                $data = { kind = "block"; keys = { a = { kind = "int"; max = null } }; optional = [] }
                $T = @type { ...$data }
            `),
        ).toStrictEqual({ kind: "block", keys: { a: INT } });
    });

    test("has no entry for a default, unless a spread adds one", async () => {
        const source = "$Port = @type int : { min = 1; max = null }";
        expect(
            await evalSource(
                `${source}\n$limits = { max = 65535; ...$Port }\nhighest = $limits.max`,
            ),
        ).toStrictEqual({ highest: 65535 });
        await expect(evalSource(`${source}\nhighest = $Port.max`)).rejects.toMatchObject({
            code: "eval.undefined-key",
        });
    });

    test.each([
        ["no kind", "{ min = 1 }"],
        ["an unknown kind", '{ kind = "integer" }'],
        ["the kind of a declaration", '{ kind = "modifier" }'],
        ["a kind that is not a string", "{ kind = 1 }"],
        ["an unknown entry", '{ kind = "int"; minimum = 1 }'],
        ["a literal without a value", '{ kind = "literal" }'],
        ["a literal whose value is not a primitive", '{ kind = "literal"; value = [] }'],
        ["a union without types", '{ kind = "union" }'],
        ["a union of something that is not a type", '{ kind = "union"; types = [1] }'],
        ["a min greater than max", '{ kind = "int"; min = 2; max = 1 }'],
        ["a value that does not match", '{ kind = "int"; values = ["a"] }'],
        ["a default that does not match", '{ kind = "int"; default = "a" }'],
        ["items that are not an array", '{ kind = "array"; items = 1 }'],
        ["an invalid type inside", '{ kind = "array"; contents = { kind = "integer" } }'],
        ["more items than max", '{ kind = "array"; items = [{ kind = "int" }]; max = 0 }'],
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
            "text directly after text in a pattern key",
            '{ kind = "block"; patterns = [{ key = ["a", "b", { kind = "string" }]; type = { kind = "any" } }] }',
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
    const server = "$Server = @type { host = @type string; port ?= @type int }";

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

    test.each([
        ["the colon before the details is missing", "@schema block { strict }"],
        ["there is no type", "@schema"],
    ])("fails when %s", async (_, source) => {
        await expect(evalSource(source)).rejects.toMatchObject({ code: "eval.invalid-argument" });
    });

    test("is null when used as a value", async () => {
        expect(await evalSource("x = @schema { b = @type int }\nb = 1")).toStrictEqual({
            x: null,
            b: 1,
        });
    });

    test("never adds a default to the output", async () => {
        expect(
            await evalSource(
                "@schema { a ?= @type int : { default = 1; deprecated }; b = @type int : { deprecated } }\nb = 2",
            ),
        ).toStrictEqual({ b: 2 });
    });

    test.each([
        [
            "any, with a list of values",
            '$modes = ["dev", 1, null]\n$Mode = @type any : { values = $modes }\n@schema { mode = $Mode; extra ?= @type any }',
            ["mode = 1\nextra = { a = [] }", "mode = null", "mode = 1.0"],
            ["mode = 2"],
        ],
        [
            "number",
            "@schema { a = @type number : { min = 0; max = 1 } }",
            ["a = 0.5", "a = 0", "a = 1.0"],
            ["a = 2", "a = -0.5", 'a = "0"'],
        ],
        [
            "int",
            "@schema { a = @type int : { min = 1; max = 65535 } }",
            ["a = 1", "a = 65535"],
            ["a = 1.0", "a = 0", "a = 65536"],
        ],
        ["float", "@schema { a = @type float }", ["a = 1.0"], ["a = 1", "a = null"]],
        ["boolean", "@schema { a = @type boolean }", ["a", "a = false"], ['a = "true"']],
        [
            "string, counting code points",
            "@schema { a = @type string : { min = 1; max = 2 } }",
            ['a = "\u{1F600}\u{1F600}"'],
            ['a = ""', 'a = "abc"', "a = 1"],
        ],
        [
            "array",
            "@schema { a = @type array : { min = 1; max = 2 } }",
            ['a = [1, "b"]'],
            ["a = []", "a = [1, 2, 3]", "a = {}"],
        ],
        [
            "array with unique items",
            "@schema { a = @type array : { unique } }",
            ["a = [1, 2]", "a = [{}, {}, [], []]", 'a = [1, "1"]'],
            ["a = [1, 1]", "a = [1, 1.0]", "a = [null, null]"],
        ],
        [
            "array that lists its items",
            "@schema { a = [@type number, @type number] }",
            ["a = [1, 2.5]"],
            ["a = [1]", "a = [1, 2, 3]"],
        ],
        [
            "block, counting keys",
            "@schema { a = @type block : { min = 1; max = 2 } }",
            ["a = { b = 1; c = 2 }"],
            ["a = {}", "a = { b = 1; c = 2; d = 3 }", "a = []"],
        ],
        ["a literal", "@schema { a = 1 }", ["a = 1", "a = 1.0"], ["a = 2", 'a = "1"']],
        ["an optional literal", "@schema { a ?= 8080 }", ["", "a = 8080"], ["a = 80", "a = null"]],
        [
            "a union",
            "@schema { a = @type (@type number : { min = 0 } | null) }",
            ["a = null", "a = 0"],
            ["a = -1", 'a = "a"'],
        ],
        [
            "word, which no value matches",
            "@schema { a ?= @type word }",
            [""],
            ['a = "a"', "a = null"],
        ],
        [
            "void, which no value matches",
            "@schema { a ?= @type void }",
            [""],
            ['a = "a"', "a = null"],
        ],
    ])("checks %s", async (_, schema, valid, invalid) => {
        for (const body of valid) {
            // oxlint-disable-next-line no-await-in-loop -- reports the first document that fails
            await expect(evalSource(`${schema}\n${body}`)).resolves.toBeDefined();
        }
        for (const body of invalid) {
            // oxlint-disable-next-line no-await-in-loop -- reports the first document that fails
            await expectMismatch(`${schema}\n${body}`, "a");
        }
    });

    test.each([
        ["a missing key", "@schema { host = @type string }", "host"],
        ["null for an optional key", "@schema { a ?= @type int }\na = null", "a"],
        [
            "an item of the wrong type",
            '@schema { tags = @type array :: string }\ntags = ["a", 1]',
            "tags[1]",
        ],
        [
            "a key of the wrong type in an array",
            '@schema { servers = @type array :: { port = @type int } }\nservers = [{ port = "1" }]',
            "servers[0].port",
        ],
        [
            "a key that the contents do not match",
            '@schema { a = "x" } :: int\na = "x"\nb = "y"',
            "b",
        ],
        ["a root that does not match", "@schema int", undefined],
    ])("reports %s", async (_, source, path) => {
        await expectMismatch(source, path);
    });

    test("checks the spec's array example", async () => {
        const schema = `
            $Point = @type [@type number, @type number]
            $Ids = @type array : { unique } : int
            @schema { at = $Point; ids = $Ids }
        `;
        expect(await evalSource(`${schema}\nat = [1, 2.5]\nids = [1, 2]`)).toStrictEqual({
            at: [1, 2.5],
            ids: [1, 2],
        });
        await expectMismatch(`${schema}\nat = [1, 2, 3]\nids = []`, "at");
    });

    test("checks the spec's union example", async () => {
        const schema = `
            $Mode = @type ("dev" | "prod") : { default = "dev" }
            $Timeout = @type (@type number : { min = 0 } | null)
            $Address = @type (
                | { kind = "tcp"; port = @type int }
                | { kind = "unix"; path = @type string }
            )
            @schema { mode ?= ($Mode | "staging"); timeout = $Timeout; address = $Address }
        `;
        expect(
            await evalSource(
                `${schema}\nmode = "staging"\ntimeout = null\naddress = { kind = "unix"; path = "/run/app.sock" }`,
            ),
        ).toStrictEqual({
            mode: "staging",
            timeout: null,
            address: { kind: "unix", path: "/run/app.sock" },
        });
        await expectMismatch(
            `${schema}\ntimeout = null\naddress = { kind = "tcp"; port = "80" }`,
            "address",
        );
    });

    test("checks the spec's literal example", async () => {
        const schema = `
            $Version = @type 2 : { desc = "The version of the format" }

            @schema {
                version = $Version
                kind = "server"
                parent = null
                port ?= 8080  // Can be left out, but can only be 8080
            }

            version = 2
            kind = "server"
            parent = null
        `;
        await expect(evalSource(schema)).resolves.toStrictEqual({
            version: 2,
            kind: "server",
            parent: null,
        });
        await expectMismatch(`${schema}\nport = 80`, "port");
    });

    test("checks the spec's strict example", async () => {
        const schema = `
            ${server}

            @schema { server = $Server; debug ?= @type boolean } : { strict }

            server = {
                host = "localhost"
                port = 8080
            }
        `;
        await expect(evalSource(schema)).resolves.toStrictEqual({
            server: { host: "localhost", port: 8080 },
        });
        await expectMismatch(`${schema}\nserver.port = "8080"`, "server.port");
        await expectMismatch(`${schema}\nsever = { host = "localhost" }`, "sever");
    });

    test("takes contents after the details", async () => {
        const schema = "@schema block : { max = 1 } : int";
        await expect(evalSource(`${schema}\na = 1`)).resolves.toStrictEqual({ a: 1 });
        await expectMismatch(`${schema}\na = "1"`, "a");
    });

    describe("Block types", () => {
        test("accept keys they do not describe, unless strict", async () => {
            await expect(
                evalSource("@schema { a = @type int } : { strict = false }\na = 1\nb = 2"),
            ).resolves.toStrictEqual({ a: 1, b: 2 });
        });

        test("describe keys by name, by pattern and by contents when strict", async () => {
            await expect(
                evalSource(
                    '@schema { a = 1; "b${@type string}" = 2 } : { strict } : 3\na = 1\nbb = 2\nc = 3',
                ),
            ).resolves.toStrictEqual({ a: 1, bb: 2, c: 3 });
        });

        test("do not pass strict on to the blocks inside them", async () => {
            await expect(
                evalSource("@schema { a = { b = 1 } } : { strict }\na = { b = 1; c = 2 }"),
            ).resolves.toStrictEqual({ a: { b: 1, c: 2 } });
        });

        test("check a strict type built on another", async () => {
            const schema = `
                ${server}
                $Strict = @type $Server : { strict }
                @schema { server = $Strict }
                server = { host = "localhost" }
            `;
            await expect(evalSource(schema)).resolves.toBeDefined();
            await expectMismatch(`${schema}\nserver.prot = 8080`, "server.prot");
        });
    });

    describe("Pattern keys", () => {
        const headers = `
            $Region = @type ("eu" | "us")
            $Id = @type string : { min = 1; max = 3 }
            @schema {
                "x-\${@type string}" = @type string
                "\${$Region}-\${$Id}" = @type int
                "\${@type string}-\${@type ("y" | "z")}-end" = @type boolean
            }
        `;

        test.each([
            ["text and a type", 'x-trace = "abc"', "x-trace = 1", "x-trace"],
            ["an empty part", 'x- = "a"', "x- = 1", "x-"],
            ["a union part", "us-ab = 1", 'us-ab = "a"', "us-ab"],
            [
                "parts that contain the text between them",
                "a-z-y-end = true",
                "a-z-y-end = 1",
                "a-z-y-end",
            ],
        ])("match keys with %s", async (_, valid, invalid, path) => {
            await expect(evalSource(`${headers}\n${valid}`)).resolves.toBeDefined();
            await expectMismatch(`${headers}\n${invalid}`, path);
        });

        test("do not match a key whose parts do not allow it", async () => {
            await expect(
                evalSource(`${headers}\neu- = "a"\neu-abcd = "a"\nap-ab = "a"`),
            ).resolves.toBeDefined();
        });

        test("never require a key", async () => {
            await expect(evalSource('@schema { "x-${@type string}" = 1 }')).resolves.toStrictEqual(
                {},
            );
        });

        test("check a key that matches several of them against each", async () => {
            const schema = `
                @schema {
                    "a\${@type string}" = @type int
                    "\${@type string}b" = @type int : { min = 5 }
                }
            `;
            await expect(evalSource(`${schema}\nab = 5`)).resolves.toBeDefined();
            await expectMismatch(`${schema}\nab = 1`, "ab");
        });

        test("do not apply to a key listed by name", async () => {
            await expect(
                evalSource('@schema { "x-${@type string}" = 1; x-name = "a" }\nx-name = "a"'),
            ).resolves.toStrictEqual({ "x-name": "a" });
        });

        test("check the spec's example", async () => {
            const schema = `
                $prefix = "x"
                $Region = @type ("eu" | "us")
                $Headers = @type {
                    "\${$prefix}-\${@type string}" = @type string
                    "\${$Region}-port" = @type int
                }
                @schema $Headers
                x-trace = "abc"
                eu-port = 1
            `;
            await expect(evalSource(schema)).resolves.toStrictEqual({
                "x-trace": "abc",
                "eu-port": 1,
            });
            await expectMismatch(`${schema}\nx-count = 1`, "x-count");
        });
    });

    describe("The type type", () => {
        const schema = `
            @schema { field = { name = @type string; type = @type type } }
            field = { name = "port"; type = { kind = "int"; min = 1 } }
        `;

        test("accepts data and the result of @type", async () => {
            await expect(
                evalSource(`${schema}\nfield.type = @type array :: string`),
            ).resolves.toStrictEqual({
                field: { name: "port", type: { kind: "array", contents: STRING } },
            });
        });

        test.each(['{ kind = "integer" }', '{ kind = "int"; min = 2; max = 1 }', "{}", '"int"'])(
            "rejects %s",
            async (value) => {
                await expectMismatch(`${schema}\nfield.type = ${value}`, "field.type");
            },
        );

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

        test("accepts a hand-written type used through a variable", async () => {
            await expect(
                evalSource(
                    '$Port = { kind = "int"; min = 1 }\n@schema { port = $Port }\nport = 8080',
                ),
            ).resolves.toStrictEqual({ port: 8080 });
        });
    });

    describe("self", () => {
        const node = "$Node = @type { value = @type int; children ?= @type array :: self }";

        test("matches the nearest block type, at every level", async () => {
            const schema = `${node}\n@schema { node = $Node }`;
            await expect(
                evalSource(`${schema}\nnode = { value = 1; children = [{ value = 2 }] }`),
            ).resolves.toBeDefined();
            await expectMismatch(
                `${schema}\nnode = { value = 1; children = [{ value = 2; children = [{ value = "x" }] }] }`,
                "node.children[0].children[0].value",
            );
        });

        test("means the new type when spread into another block type", async () => {
            const schema = `
                ${node}
                $NamedNode = @type { ...$Node; name = @type string }
                @schema { node = $NamedNode }
            `;
            await expect(
                evalSource(
                    `${schema}\nnode = { value = 1; name = "a"; children = [{ value = 2; name = "b" }] }`,
                ),
            ).resolves.toBeDefined();
            await expectMismatch(
                `${schema}\nnode = { value = 1; name = "a"; children = [{ value = 2 }] }`,
                "node.children[0].name",
            );
        });

        test("means the new type when built on", async () => {
            await expectMismatch(
                `${node}\n@schema $Node : { strict }\nvalue = 1\nchildren = [{ value = 2; extra = 1 }]`,
                "children[0].extra",
            );
        });

        test("still means its own block type inside another type", async () => {
            await expect(
                evalSource(
                    `${node}\n@schema { root = $Node; id = @type int }\nid = 1\nroot = { value = 1; children = [{ value = 2 }] }`,
                ),
            ).resolves.toBeDefined();
        });

        test("means the innermost of nested block types", async () => {
            const schema = "@schema { a = @type int; b = { c ?= @type self } }\na = 1";
            await expect(evalSource(`${schema}\nb = { c = {} }`)).resolves.toBeDefined();
            await expectMismatch(`${schema}\nb = { c = { c = 1 } }`, "b.c.c");
        });

        test.each([
            "self",
            "array :: self",
            "[@type self]",
            "(@type self | null)",
            "[@type array :: self]",
        ])("cannot be checked without a block type around it: @schema %s", async (type) => {
            await expect(evalSource(`@schema ${type}`)).rejects.toMatchObject({
                code: "eval.invalid-type",
            });
        });
    });

    describe("Checking", () => {
        test("includes changes made after the @schema", async () => {
            await expectMismatch(
                'server = { @schema { port ?= @type int } }\nserver.port = "8080"',
                "port",
            );
        });

        test("does not depend on where in the block it is written", async () => {
            await expectMismatch('a = "1"\n@schema { a = @type int }', "a");
        });

        test("uses the variables as they are where it is written", async () => {
            await expect(
                evalSource("$T = @type int\n@schema { a = $T }\n$T = @type string\na = 1"),
            ).resolves.toStrictEqual({ a: 1 });
        });

        test("needs the variables it uses to be declared already", async () => {
            await expect(evalSource("@schema $Later\n$Later = @type block")).rejects.toMatchObject({
                code: "eval.undefined-variable",
            });
        });

        test("only looks at the values of a block, not its variables", async () => {
            await expect(
                evalSource('@schema block : { strict } : int\n$b = "x"\na = 1'),
            ).resolves.toStrictEqual({ a: 1 });
        });

        test("requires a block with several schemas to match all of them", async () => {
            await expectMismatch(
                "@schema { a = @type int }\n@schema { b = @type int }\na = 1",
                "b",
            );
        });

        test("checks each schema of a block by itself", async () => {
            await expectMismatch(
                "@schema { a = @type int } : { strict }\n@schema { b = @type int }\na = 1\nb = 2",
                "b",
            );
        });

        test("skips a resolver branch that is never reached", async () => {
            await expect(
                evalSource("server = (false => { @schema { a = @type int } } | { b = 1 })"),
            ).resolves.toStrictEqual({ server: { b: 1 } });
        });

        test("does not give a copy the schema", async () => {
            await expect(
                evalSource(
                    '$s = { @schema { port = @type int }; port = 1 }\ncopy = $s\ncopy.port = "x"\nother = { ...$s; port = "y" }',
                ),
            ).resolves.toStrictEqual({ copy: { port: "x" }, other: { port: "y" } });
        });

        test("does not check a block that replaces the checked one", async () => {
            await expect(
                evalSource(
                    `${server}\nserver = { @schema $Server; host = "localhost" }\nserver = { host = 1 }`,
                ),
            ).resolves.toStrictEqual({ server: { host: 1 } });
        });

        test("still checks a block that was replaced", async () => {
            await expectMismatch('a = { @schema { x = @type int }; x = "s" }\na = { x = 1 }', "x");
        });
    });

    describe("Imported files", () => {
        const loadFile = makeLoader({
            "./base.bconf": "@schema { port = @type int }\nport = 8080",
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

        test("do not give their schema to the block they return", async () => {
            const main = '$base = @import "./base.bconf"\n...$base\nport = "8080"';
            await expect(evalSource(main, { loadFile })).resolves.toStrictEqual({ port: "8080" });
            await expect(
                evalSource(`@schema { port = @type int }\n${main}`, { loadFile }),
            ).rejects.toMatchObject({ code: "eval.schema-mismatch" });
        });
    });
});

describe("@declare", () => {
    test("does nothing, and its arguments are not evaluated", async () => {
        await expect(
            evalSource("x = @declare modifier m : { returns = $missing }"),
        ).resolves.toStrictEqual({ x: null });
    });

    test("does not create what it declares", async () => {
        await expect(evalSource("@declare modifier m\na = m()")).rejects.toMatchObject({
            code: "eval.unknown-modifier",
        });
    });
});
