/**
 * @import {FunctionContext} from "../eval/types.d.ts"
 * @import {BlockValue} from "../eval/values.js"
 * @import {
 *   Expression,
 *   WordNode
 * } from "../parser/ast.d.ts"
 */

import { quoteLiteral } from "../diagnostics/utils.js";
import { describeValue } from "../eval/values.js";
import { checkBlock } from "./check.js";
import { blockDetail, blocksDetail, checkPosition, invalidType, kindOf, valuesOf } from "./data.js";
import { describeArgument, readType } from "./read.js";

/** The `@type` and `@schema` directives, for the `directives` option. */
export const typeDirectives = { type: typeDirective, schema: schemaDirective };

/**
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function typeDirective(args, ctx) {
    const { type, rest } = await readType(args, ctx);
    const [extra] = rest;
    if (extra !== undefined) {
        ctx.fail(
            `@type: expected a type and an optional layout but found ${describeArgument(extra)} after them`,
            { code: "eval.invalid-argument", at: extra },
        );
    }
    return type;
}

/**
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<undefined>}
 */
async function schemaDirective(args, ctx) {
    const { type, rest } = await readType(args, ctx);
    const strict = await readStrict(rest, ctx);
    const [at] = args;
    checkPosition(type, "value", ctx, at);
    if (hasUnboundSelf(type)) {
        invalidType(ctx, "Expected `self` inside a block type but found it outside one", at);
    }

    ctx.after((block) => checkBlock(block, type, strict, ctx));
    return undefined;
}

/**
 * @param {(WordNode | Expression)[]} args Arguments after the type
 * @param {FunctionContext} ctx
 * @returns {Promise<boolean>}
 */
async function readStrict([options, extra], ctx) {
    if (options === undefined) {
        return false;
    }

    if (options.type !== "block" || extra !== undefined) {
        const at = extra ?? options;
        return ctx.fail(
            `@schema: expected a block of options after the type but found ${describeArgument(at)}`,
            { code: "eval.invalid-argument", at },
        );
    }

    const { strict = false, ...unknown } = Object.fromEntries(
        /** @type {BlockValue} */ (await ctx.resolve(options)),
    );
    const [name] = Object.keys(unknown);
    return name === undefined && typeof strict === "boolean"
        ? strict
        : ctx.fail(
              name === undefined
                  ? `@schema: expected \`strict\` to be a boolean but found ${describeValue(strict)}`
                  : `@schema: expected the option \`strict\` but found ${quoteLiteral(name)}`,
              { code: "eval.invalid-argument", at: options },
          );
}

/**
 * @param {BlockValue} type
 * @returns {boolean} Whether it has a `self` with no block type around it
 */
function hasUnboundSelf(type) {
    switch (kindOf(type)) {
        case "self":
            return true;
        case "any":
            return /** @type {BlockValue[]} */ (valuesOf(type) ?? []).some(hasUnboundSelf);
        case "array":
            return [...blocksDetail(type, "items"), blockDetail(type, "rest")].some(hasUnboundSelf);
        default:
            return false;
    }
}
