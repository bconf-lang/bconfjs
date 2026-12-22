import { test } from "vitest";
import { Parser } from "../src/tooling.js";
import { cases } from "./cases.js";
import { createEvaluator } from "../test/helpers.ts";

const SIZE = 1000;

for (const { name, source } of cases) {
    const text = source(SIZE);
    const { document } = new Parser(text).parse();

    test(`parse: ${name}`, async ({ bench }) => {
        await bench(`parse: ${name}`, () => {
            new Parser(text).parse();
        }).run();
    });

    test(`evaluate: ${name}`, async ({ bench }) => {
        await bench(`evaluate: ${name}`, async () => {
            await createEvaluator().evaluate(document);
        }).run();
    });
}
