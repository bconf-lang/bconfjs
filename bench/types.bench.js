import { test } from "vitest";
import { Parser } from "../src/tooling.js";
import { typeDirectives } from "../src/types/index.js";
import { typeCases } from "./types.cases.js";
import { createEvaluator } from "../test/helpers.ts";

const SIZE = 1000;

for (const { name, source } of typeCases) {
    const { document } = new Parser(source(SIZE)).parse();

    test(`evaluate with types: ${name}`, async ({ bench }) => {
        await bench(`evaluate with types: ${name}`, async () => {
            await createEvaluator({ directives: typeDirectives }).evaluate(document);
        }).run();
    });
}
