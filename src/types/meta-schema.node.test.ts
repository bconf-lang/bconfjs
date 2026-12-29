import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { evalSource, makeLoader } from "../../test/helpers.ts";

// A copy of the spec's meta-schema.
const loadFile = makeLoader({
    meta: await readFile(new URL("../../test/meta-schema.bconf", import.meta.url), "utf8"),
});

describe("The meta-schema", () => {
    test("evaluates to nothing but its exports", async () => {
        await expect(evalSource('...@import "meta"', { loadFile })).resolves.toStrictEqual({});
    });

    test("matches the data of its own types", async () => {
        await expect(
            evalSource(
                `
                    $meta = @import "meta"
                    @schema { type = $meta.$Type; declaration = $meta.$Type }
                    type = $meta.$Type
                    declaration = $meta.$Declaration
                `,
                { loadFile },
            ),
        ).resolves.toBeDefined();
    });

    test.each([
        [
            "the spec's directive",
            '{ kind = "directive"; name = "deny"; returns = { kind = "void" }; contents = { kind = "word" } }',
        ],
        [
            "a modifier with parameters",
            '{ kind = "modifier"; name = "m"; desc = "d"; params = [{ name = "a"; type = { kind = "int" }; optional }] }',
        ],
        ["a discardable directive", '{ kind = "directive"; name = "d"; discardable }'],
    ])("accepts %s written as data", async (_, data) => {
        await expect(
            evalSource(`$meta = @import "meta"\n@schema { d = $meta.$Declaration }\nd = ${data}`, {
                loadFile,
            }),
        ).resolves.toBeDefined();
    });

    test.each([
        ["Type", '{ kind = "integer" }'],
        ["Type", '{ kind = "int"; minimum = 1 }'],
        ["Declaration", '{ kind = "modifier" }'],
        ["Declaration", '{ kind = "modifier"; name = "m"; discardable }'],
    ])("rejects, as $%s, %s", async (type, data) => {
        await expect(
            evalSource(`$meta = @import "meta"\n@schema { d = $meta.$${type} }\nd = ${data}`, {
                loadFile,
            }),
        ).rejects.toMatchObject({ code: "eval.schema-mismatch" });
    });
});
