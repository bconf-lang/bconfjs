import { test } from "vitest";
import { Evaluator } from "../src/eval/evaluator.js";
import { Parser } from "../src/parser/parser.js";
import { typeDirectives } from "../src/types/index.js";
import { typeCases } from "./types.cases.js";

const SIZE = 1000;

for (const { name, source } of typeCases) {
    const { document } = new Parser(source(SIZE)).parse();

    test(`evaluate with types: ${name}`, async ({ bench }) => {
        await bench(`evaluate with types: ${name}`, async () => {
            await new Evaluator({ directives: typeDirectives }).evaluate(document);
        }).run();
    });
}
