import { describe, expect, inject, test } from "vitest";
import bconf, { BconfError, BlockValue, FloatValue } from "./index.js";
import type { FileLoader, LoadedFile, Value } from "./eval/types.d.ts";
import type { TestCase, TestValue } from "../test/suite.ts";

const FOLDER = "file:///suite/";
const MAIN = `${FOLDER}main.bconf`;

// Both sides of a comparison use maps for blocks, so that `__proto__` is a key like any other, and
// bigints for integers.
function readExpected({ type, value }: TestValue): unknown {
    switch (type) {
        case "block":
            return new Map(Object.entries(value).map(([key, entry]) => [key, readExpected(entry)]));
        case "array":
            return value.map(readExpected);
        case "int":
            return BigInt(value);
        case "float":
            return new FloatValue(Number(value));
        default:
            return value;
    }
}

function readActual(value: Value): unknown {
    if (value instanceof BlockValue) {
        return new Map(Array.from(value, ([key, entry]) => [key, readActual(entry)]));
    }
    if (Array.isArray(value)) {
        return value.map(readActual);
    }
    return typeof value === "number" ? BigInt(value) : value;
}

function createLoader({ input, setup }: TestCase): FileLoader {
    const files = new Map([[MAIN, input]]);
    for (const [path, source] of Object.entries(setup?.files ?? {})) {
        files.set(new URL(path, FOLDER).href, source);
    }

    const load = (id: string): LoadedFile => {
        const { location, body } = setup?.remote?.[id] ?? {};
        if (location !== undefined) {
            return load(location);
        }

        const source = files.get(id) ?? body;
        if (source === undefined) {
            throw new Error(`${id} does not exist`);
        }
        return { id, source };
    };

    return (specifier, from) => load(new URL(specifier, from ?? FOLDER).href);
}

async function run(testCase: TestCase): Promise<unknown> {
    const { env = {}, checkSchemas = false } = testCase.setup ?? {};
    let output: unknown;

    // Importing the document gives its runtime values, which keep integers and floats apart.
    await bconf.parse('_ = capture(@import "main.bconf")', {
        env,
        loadFile: createLoader(testCase),
        directives: checkSchemas ? {} : { schema: (): undefined => undefined },
        modifiers: {
            capture: ([value = null]) => {
                output = readActual(value);
                return null;
            },
        },
    });

    return output;
}

for (const file of inject("suite")) {
    describe(file.name, () => {
        for (const testCase of file.cases) {
            const { name, expected } = testCase;

            test(name, async () => {
                if ("error" in expected) {
                    await expect(run(testCase), expected.error).rejects.toBeInstanceOf(BconfError);
                } else {
                    expect(await run(testCase)).toStrictEqual(readExpected(expected.output));
                }
            });
        }
    });
}
