import { test } from "vitest";
import { Evaluator } from "../src/eval/evaluator.js";
import { Parser } from "../src/parser/parser.js";
import { typeCases } from "./types.cases.js";

const SIZE = 1000;

for (const { name, checked, source } of typeCases) {
    const { document } = new Parser(source(SIZE)).parse();

    test(`evaluate: ${name}`, async ({ bench }) => {
        await bench(`evaluate: ${name}`, async () => {
            await new Evaluator().evaluate(document);
        }).run();
    });

    if (checked) {
        test(`evaluate and check: ${name}`, async ({ bench }) => {
            await bench(`evaluate and check: ${name}`, async () => {
                await new Evaluator({ checkSchemas: true }).evaluate(document);
            }).run();
        });
    }
}
