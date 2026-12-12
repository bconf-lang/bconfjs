import { test } from "vitest";
import bconf from "../src/index.js";
import { cases } from "./cases.js";

const SIZE = 1000;

for (const { name, source } of cases) {
    const text = source(SIZE);
    const document = bconf.parse(text);

    test(`parse: ${name}`, async ({ bench }) => {
        await bench(`parse: ${name}`, () => {
            bconf.parse(text);
        }).run();
    });

    test(`evaluate: ${name}`, async ({ bench }) => {
        await bench(`evaluate: ${name}`, async () => {
            await bconf.evaluate(document);
        }).run();
    });
}
