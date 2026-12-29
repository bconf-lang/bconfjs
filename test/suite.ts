/** Reads the shared bconf test suites. The README.md in each one describes their format. */
import { readdirSync, readFileSync } from "node:fs";

/** A value with its type. Numbers are strings, so that JSON does not round them. */
export type TestValue =
    | { type: "block"; value: Record<string, TestValue> }
    | { type: "array"; value: TestValue[] }
    | { type: "string" | "int" | "float"; value: string }
    | { type: "boolean"; value: boolean }
    | { type: "null"; value: null };

export type TestCase = {
    name: string;
    input: string;
    setup?: {
        checkSchemas?: boolean;
        env?: Record<string, string>;
        files?: Record<string, string>;
        remote?: Record<string, { status: number; body?: string; location?: string }>;
    };
    expected: { output: TestValue } | { error: string };
};

/** The cases in one file, such as `v0.7.1/spec/numbers`. */
export type TestFile = { name: string; cases: TestCase[] };

declare module "vitest" {
    export interface ProvidedContext {
        suite: TestFile[];
    }
}

/** @returns {TestFile[]} The files of every version in `test/suite/` */
export function readSuite(): TestFile[] {
    const folder = new URL("./suite/", import.meta.url);
    return readdirSync(folder, { recursive: true, encoding: "utf8" })
        .map((path) => path.replaceAll("\\", "/"))
        .filter((path) => path.endsWith(".json"))
        .map((path) => ({
            name: path.slice(0, -".json".length),
            cases: JSON.parse(readFileSync(new URL(path, folder), "utf8")) as TestCase[],
        }));
}
