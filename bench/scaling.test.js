import { describe, expect, test } from "vitest";
import bconf from "../src/index.js";
import { Evaluator } from "../src/eval/index.js";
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
            () => new Parser(small, { recover: true }).parseDocument(),
            () => new Parser(large, { recover: true }).parseDocument(),
        );

        expect(ratio, `recover slowdown for ${GROWTH}x the input`).toBeLessThan(LIMIT);
    });
});

describe("imports", () => {
    const LAYERS = 25;

    test("evaluates each file once when layers share imports", async () => {
        /** @type {Map<string, string>} */
        const files = new Map();

        for (let layer = 0; layer < LAYERS; layer++) {
            const next =
                layer + 1 === LAYERS
                    ? ""
                    : `@import "/${layer + 1}left"\n@import "/${layer + 1}right"\n`;

            for (const side of ["left", "right"]) {
                files.set(`/${layer}${side}`, `${next}value${layer}${side} = once()`);
            }
        }

        let loads = 0;
        let evaluations = 0;
        const evaluator = new Evaluator({
            loadFile: (specifier) => {
                loads += 1;

                // Re-evaluating a shared file grows exponentially, so stop before it hangs.
                if (loads > LAYERS * 4) {
                    throw new Error("The loader was called more than a linear number of times");
                }

                const source = files.get(specifier);

                if (source === undefined) {
                    throw new Error(`Missing test file ${specifier}`);
                }

                return { id: specifier, source };
            },
            modifiers: {
                once: () => {
                    evaluations += 1;
                    return true;
                },
            },
        });

        const result = await evaluator.load("/0left");

        expect(Object.keys(result)).toHaveLength(LAYERS * 2 - 1);
        expect(evaluations).toBe(LAYERS * 2 - 1);
        expect(loads).toBeLessThanOrEqual(LAYERS * 4);
    });
});
