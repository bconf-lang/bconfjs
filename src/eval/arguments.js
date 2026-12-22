/** @import {FunctionContext} from "./types.d.ts" */

// Checks and errors for the arguments of built-in functions.

/** How the types of arguments are named in messages. */
export const TYPE_NAMES = {
    any: "a value",
    string: "a string",
    number: "a number",
    boolean: "a boolean",
    block: "a block",
    list: "a string or array",
};

/**
 * @param {FunctionContext} ctx
 * @returns {string} The function as it is written in error messages
 */
function nameOf({ node }) {
    return node.type === "modifier" ? `${node.name}()` : node.name;
}

/**
 * @param {FunctionContext} ctx
 * @param {string} detail
 * @param {{ start: number }} [at]
 * @returns {never}
 */
export function invalidArgument(ctx, detail, at = ctx.node) {
    return ctx.fail(`${nameOf(ctx)}: ${detail}`, { code: "eval.invalid-argument", at });
}

/**
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {string} expected
 * @param {string} actual
 * @returns {never}
 */
export function wrongType(ctx, index, expected, actual) {
    return ctx.fail(
        `${nameOf(ctx)} argument ${index + 1} must be ${expected} but found ${actual}`,
        { code: "eval.type-mismatch" },
    );
}

/**
 * @param {FunctionContext} ctx
 * @param {unknown[]} args
 * @param {number} min
 * @param {number} [max]
 * @returns {void}
 */
export function expectCount(ctx, args, min, max = min) {
    if (args.length < min || args.length > max) {
        const range = max === Infinity ? `at least ${min}` : `${min}-${max}`;
        ctx.fail(
            `${nameOf(ctx)} expects ${min === max ? min : range} argument(s) but received ${args.length}`,
            { code: "eval.invalid-argument" },
        );
    }
}
