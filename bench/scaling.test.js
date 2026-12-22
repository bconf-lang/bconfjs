/** @import {DocumentNode} from "../src/parser/ast.d.ts" */

import { describe, expect, test } from "vitest";
import { Parser } from "../src/tooling.js";
import { typeDirectives } from "../src/types/index.js";
import { cases } from "./cases.js";
import { typeCases } from "./types.cases.js";
import { createEvaluator } from "../test/helpers.ts";

const SMALL = 1000;
const GROWTH = 8;

/**
 * Linear work takes about `GROWTH` times as long and quadratic work about `GROWTH ** 2`, so the
 * limit sits between the two.
 */
const LIMIT = GROWTH * 3;

/**
 * @param {string} source
 * @returns {DocumentNode}
 */
const parse = (source) => new Parser(source).parse().document;

/**
 * @param {DocumentNode} document
 * @returns {Promise<unknown>}
 */
const evaluate = (document) => createEvaluator().evaluate(document);

/**
 * Runs `run` until it takes less than `target` milliseconds. A busy machine only ever makes a run
 * slower, so one run under the target is enough to show that the work fits in it.
 *
 * @param {() => unknown} run
 * @param {number} attempts
 * @param {number} target
 * @returns {Promise<number>} Fastest run, in milliseconds
 */
async function fastest(run, attempts, target) {
    let best = Number.POSITIVE_INFINITY;

    for (let i = 0; i < attempts && best >= target; i++) {
        const start = performance.now();
        // oxlint-disable-next-line no-await-in-loop -- runs must not overlap
        await run();
        best = Math.min(best, performance.now() - start);
    }

    return best;
}

/**
 * @param {() => unknown} small
 * @param {() => unknown} large The same work as `small` on `GROWTH` times the input
 * @returns {Promise<number>} How many times longer `large` takes
 */
async function slowdown(small, large) {
    // Browsers round the clock to 0.1 ms, so a fast run can measure as 0.
    const base = Math.max(await fastest(small, 10, 0), 0.1);

    return (await fastest(large, 20, base * LIMIT)) / base;
}

describe("scaling", () => {
    test.each(cases)("$name parse and evaluate in linear time", async ({ source }) => {
        const small = source(SMALL);
        const large = source(SMALL * GROWTH);
        const smallDocument = parse(small);
        const largeDocument = parse(large);

        const parseSlowdown = await slowdown(
            () => parse(small),
            () => parse(large),
        );
        const evaluateSlowdown = await slowdown(
            () => evaluate(smallDocument),
            () => evaluate(largeDocument),
        );

        expect(parseSlowdown, `parse slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
        expect(evaluateSlowdown, `evaluate slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
    });

    test.each(typeCases)("$name evaluates and checks in linear time", async ({ source }) => {
        const small = parse(source(SMALL));
        const large = parse(source(SMALL * GROWTH));
        const ratio = await slowdown(
            () => createEvaluator({ directives: typeDirectives }).evaluate(small),
            () => createEvaluator({ directives: typeDirectives }).evaluate(large),
        );

        expect(ratio, `evaluate slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
    });

    test("trimming text with many spaces in it is linear", async () => {
        const small = parse(`a = trim("x${" ".repeat(SMALL)}x")`);
        const large = parse(`a = trim("x${" ".repeat(SMALL * GROWTH)}x")`);
        const ratio = await slowdown(
            () => evaluate(small),
            () => evaluate(large),
        );

        expect(ratio, `trim slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
    });

    /** @type {{ name: string; source: (size: number) => string }[]} */
    const broken = [
        { name: "many errors on one line", source: (size) => "]; ".repeat(size) },
        { name: "many unclosed brackets", source: (size) => `x = [\n${"a[\n".repeat(size)}` },
        {
            name: "many mismatched brackets",
            source: (size) => `x = ${"[".repeat(size)}${")".repeat(size)}`,
        },
    ];

    test.each(broken)("recovering from $name is linear", async ({ source }) => {
        const small = source(SMALL);
        const large = source(SMALL * GROWTH);
        const ratio = await slowdown(
            () => new Parser(small, { recover: true }).parse(),
            () => new Parser(large, { recover: true }).parse(),
        );

        expect(ratio, `recover slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
    });
});
