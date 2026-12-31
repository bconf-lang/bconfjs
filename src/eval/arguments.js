/**
 * @import {
 *   Expression,
 *   Node,
 *   StringChunk,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {FunctionContext} from "./types.d.ts"
 */

// Checks and errors for the arguments of built-in functions.

import { quoteLiteral } from "../diagnostics/utils.js";
import { FloatValue, writeLiteral } from "./values.js";

/**
 * Where argument `index` is written. The place is not known if a spread comes before it or is it.
 *
 * @param {FunctionContext} ctx
 * @param {number} index
 * @returns {{ start: number } | undefined} `undefined` to report the call
 */
export function argumentAt({ node }, index) {
    const spread = node.args.findIndex(({ type }) => type === "spread");
    return spread === -1 || index < spread ? node.args[index] : undefined;
}

/**
 * @param {FunctionContext} ctx
 * @param {string} message
 * @param {{ start: number }} [at]
 * @returns {never}
 */
export function invalidArgument(ctx, message, at = ctx.node) {
    return ctx.fail(message, { code: "eval.invalid-argument", at });
}

/**
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {string} expected
 * @param {string} found
 * @returns {never}
 */
export function wrongType(ctx, index, expected, found) {
    return ctx.fail(`Expected ${expected}, found ${found}`, {
        code: "eval.type-mismatch",
        at: argumentAt(ctx, index) ?? ctx.node,
    });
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
        let count = `${min}`;
        if (max === Infinity) {
            count = `at least ${min}`;
        } else if (max !== min) {
            count = `${min} ${max === min + 1 ? "or" : "to"} ${max}`;
        }
        const noun = (max === Infinity ? min : max) === 1 ? "argument" : "arguments";
        invalidArgument(ctx, `Expected ${count} ${noun}, found ${args.length}`);
    }
}

/**
 * Describes an AST node.
 *
 * @param {WordNode | Expression} node
 * @returns {string}
 */
export function describeNode(node) {
    switch (node.type) {
        case "word":
            return node.value === null
                ? `word ${quoteLiteral(node.text)}`
                : describeNode(node.value);
        case "null":
            return writeLiteral(null);
        case "int":
        case "boolean":
            return writeLiteral(node.value);
        case "float":
            return writeLiteral(new FloatValue(node.value));
        case "string": {
            let text = "";
            for (const chunk of node.chunks) {
                if (chunk.type === "textChunk") {
                    text += chunk.text;
                } else if (chunk.type === "escapeSequenceChunk") {
                    text += chunk.value;
                } else {
                    return "`string`";
                }
            }
            return writeLiteral(text);
        }
        case "array":
        case "block":
            return `\`${node.type}\``;
        case "variable": {
            const [variable] = node.segments;
            const name = variable?.type === "variableKey" ? ` ${quoteLiteral(variable.name)}` : "";
            return `variable${name}`;
        }
        case "modifier":
        case "directive":
            return `${node.type} ${quoteLiteral(node.name)}`;
        default:
            return `a ${node.type}`;
    }
}

/**
 * Finds where a key of a block is written. One that comes from a variable or spread has no place of
 * its own.
 *
 * @param {Node | StringChunk} block
 * @param {string | number | undefined} name
 * @returns {{ start: number }}
 */
export function findEntry(block, name) {
    /** @type {{ start: number } | undefined} */
    let found;
    for (const statement of block.type === "block" ? block.body : []) {
        if (statement.type === "spread") {
            // It can replace the key, so whatever comes before it may not be used.
            found = block;
        } else if (statement.type === "keyValue") {
            const [key, ...rest] = statement.path.segments;
            const isUsed = statement.op === "=" || found === undefined;
            if (isUsed && key?.type === "identifier" && key.name === name && rest.length === 0) {
                found = statement.value ?? statement;
            }
        }
    }
    return found ?? block;
}
