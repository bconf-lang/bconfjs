import { test } from "vitest";
import { Evaluator } from "../src/eval/evaluator.js";
import { Parser } from "../src/parser/parser.js";
import { cases } from "./cases.js";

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
            await new Evaluator().evaluate(document);
        }).run();
    });
}
