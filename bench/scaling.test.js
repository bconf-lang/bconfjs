import { describe, expect, test } from "vitest";
import bconf from "../src/index.js";
import { Parser } from "../src/parser/parser.js";
import { cases } from "./cases.js";

const SMALL = 1000;
const GROWTH = 8;

/**
 * Linear work takes about `GROWTH` times as long and quadratic work about `GROWTH ** 2`, so the
 * limit sits between the two.
 */
const LIMIT = GROWTH * 3;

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
        const smallDocument = bconf.parse(small);
        const largeDocument = bconf.parse(large);

        const parse = await slowdown(
            () => bconf.parse(small),
            () => bconf.parse(large),
        );
        const evaluate = await slowdown(
            () => bconf.evaluate(smallDocument),
            () => bconf.evaluate(largeDocument),
        );

        expect(parse, `parse slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
        expect(evaluate, `evaluate slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
    });

    test("trimming text with many spaces in it is linear", async () => {
        const small = bconf.parse(`a = trim("x${" ".repeat(SMALL)}x")`);
        const large = bconf.parse(`a = trim("x${" ".repeat(SMALL * GROWTH)}x")`);
        const ratio = await slowdown(
            () => bconf.evaluate(small),
            () => bconf.evaluate(large),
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
