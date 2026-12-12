/**
 * @import {BlockLiteralNode} from "../ast/index.d.ts"
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {
 *   EvaluatedValue,
 *   ResolvedValue
 * } from "./types.d.ts"
 */

import {
    createArrayLiteralNode,
    createBlockLiteralNode,
    createBooleanLiteralNode,
    createFloatLiteralNode,
    createIdentifierNode,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    createNullLiteralNode,
    createStringLiteralNode,
    createTextChunk,
} from "../ast/builders.js";
import { BconfError } from "../diagnostics/errors.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { keyComponentName, stringValue } from "./utils.js";

/**
 * Only reachable with nodes built by hand, such as the result of a custom directive.
 *
 * @param {{ type?: string; loc?: SourceLocation }} node
 * @returns {BconfError}
 */
export function unsupportedNode(node) {
    return new BconfError(
        "eval.invalid-node",
        { detail: `unsupported type ${quoteLiteral(node.type)}` },
        { loc: node.loc },
    );
}

/**
 * Converts an evaluated node to the plain JavaScript value it represents.
 *
 * @param {EvaluatedValue} value
 * @returns {ResolvedValue}
 */
export function toResolvedValue(value) {
    switch (value.type) {
        case "string":
            return stringValue(value);
        case "int":
        case "float":
            return value.value;
        case "boolean":
            return value.value;
        case "null":
            return null;
        case "array":
            return /** @type {EvaluatedValue[]} */ (value.values).map(toResolvedValue);
        case "block": {
            /** @type {Record<string, ResolvedValue>} */
            const result = {};

            for (const statement of value.body) {
                if (statement.type !== "keyValue") {
                    continue;
                }

                const segment = statement.path.segments[0];
                if (segment === undefined || segment.type === "indexKey") {
                    continue;
                }

                result[keyComponentName(segment)] = toResolvedValue(
                    /** @type {EvaluatedValue} */ (statement.value),
                );
            }

            return result;
        }
        default:
            throw unsupportedNode(value);
    }
}

/**
 * @typedef {object} ConversionOptions
 * @property {"modifier" | "directive"} kind Kind of function that produced the value.
 * @property {string} name Name used in the error message.
 * @property {(block: BlockLiteralNode) => void} [onBlock] Called for every block node created, so
 *   the evaluator can mark it as already evaluated.
 */

/**
 * Converts a plain JavaScript value to an evaluated node located at `loc`. The inverse of
 * `toResolvedValue`.
 *
 * @param {ResolvedValue} value
 * @param {SourceLocation} loc
 * @param {ConversionOptions} options
 * @returns {EvaluatedValue}
 */
export function toEvaluatedValue(value, loc, options) {
    return convert(value, loc, "", new Set(), options);
}

/**
 * @param {ResolvedValue} value
 * @param {SourceLocation} loc
 * @param {string} path Key path of `value`, used in error messages
 * @param {Set<object>} stack Objects on the current path, for cycle detection
 * @param {ConversionOptions} options
 * @returns {EvaluatedValue}
 */
function convert(value, loc, path, stack, options) {
    if (value === null) {
        return createNullLiteralNode(loc);
    }

    if (typeof value === "string") {
        return createStringLiteralNode([createTextChunk(value, loc)], false, loc);
    }

    if (typeof value === "boolean") {
        return createBooleanLiteralNode(value, loc);
    }

    if (typeof value === "number") {
        if (!Number.isFinite(value)) {
            throw invalidResult(options, describeAt(String(value), path), loc);
        }

        return Number.isSafeInteger(value) && !Object.is(value, -0)
            ? createIntLiteralNode(value, loc)
            : createFloatLiteralNode(value, loc);
    }

    if (Array.isArray(value)) {
        enter(value, path, stack, options, loc);
        // Unlike `map`, `Array.from` visits holes, which are rejected like any other `undefined`.
        const values = Array.from(value, (item, index) =>
            convert(item, loc, `${path}[${index}]`, stack, options),
        );
        stack.delete(value);
        return createArrayLiteralNode(values, loc);
    }

    if (typeof value === "object") {
        const prototype = /** @type {unknown} */ (Object.getPrototypeOf(value));
        if (prototype !== Object.prototype && prototype !== null) {
            throw invalidResult(options, describeAt(describeObject(value), path), loc);
        }

        enter(value, path, stack, options, loc);
        const block = createBlockLiteralNode([], loc);
        options.onBlock?.(block);

        const entries = Object.entries(/** @type {Record<string, ResolvedValue>} */ (value));

        for (const [key, item] of entries) {
            if (key.length === 0) {
                throw invalidResult(options, describeAt("an empty key", path), loc);
            }

            const keyNode = createIdentifierNode(key, loc);
            block.body.push(
                createKeyValueNode(
                    createKeyPathNode([keyNode], loc),
                    "=",
                    convert(item, loc, path === "" ? key : `${path}.${key}`, stack, options),
                    loc,
                ),
            );
        }

        stack.delete(value);
        return block;
    }

    throw invalidResult(options, describeAt(describeRaw(value), path), loc);
}

/**
 * @param {object} value
 * @param {string} path
 * @param {Set<object>} stack
 * @param {ConversionOptions} options
 * @param {SourceLocation} loc
 * @returns {void}
 */
function enter(value, path, stack, options, loc) {
    if (stack.has(value)) {
        throw invalidResult(options, describeAt("a circular reference", path), loc);
    }

    stack.add(value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function describeRaw(value) {
    switch (typeof value) {
        case "undefined":
            return "nothing";
        case "function":
            return "a function";
        case "symbol":
            return "a symbol";
        case "bigint":
            return "a bigint";
        default:
            return `a value of type ${quoteLiteral(typeof value)}`;
    }
}

/**
 * @param {object} value
 * @returns {string}
 */
function describeObject(value) {
    const constructor = /** @type {{ constructor?: { name?: unknown } }} */ (value).constructor;
    const name = constructor?.name;

    if (typeof name !== "string" || name === "" || name === "Object") {
        return "an object with a custom prototype";
    }

    return `a ${name}`;
}

/**
 * @param {string} description
 * @param {string} path
 * @returns {string}
 */
function describeAt(description, path) {
    return path === "" ? description : `${description} at \`${path}\``;
}

/**
 * @param {ConversionOptions} options
 * @param {string} actual
 * @param {SourceLocation} loc
 * @returns {BconfError}
 */
function invalidResult(options, actual, loc) {
    return new BconfError(
        "eval.invalid-result",
        {
            kind: options.kind,
            name: options.name,
            expected: "a plain value",
            actual,
        },
        { loc },
    );
}
