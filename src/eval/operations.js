/**
 * @import {BlockLiteralNode} from "../parser/ast.d.ts"
 * @import {
 *   EvaluatedValue,
 *   Value
 * } from "./types.d.ts"
 */

import { describeNode } from "../diagnostics/utils.js";
import { toInteger } from "../lexer/literals.js";
import { ArrayValue, BlockValue, FloatValue } from "./values.js";

const SURROGATE_PAIRS = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

/**
 * Converts a value to an AST literal node. Every node starts at `start`, since evaluated values
 * carry no positions.
 *
 * @param {Value} value
 * @param {number} start
 * @returns {EvaluatedValue}
 */
export function toNode(value, start) {
    if (value instanceof FloatValue) {
        return { type: "float", value: value.value, start };
    }

    if (value instanceof ArrayValue) {
        return { type: "array", values: value.items.map((item) => toNode(item, start)), start };
    }

    if (value instanceof BlockValue) {
        /** @type {BlockLiteralNode["body"]} */
        const body = [];

        for (const [name, entry] of value.entries) {
            body.push({
                type: "keyValue",
                path: { type: "keyPath", segments: [{ type: "identifier", name, start }], start },
                op: "=",
                value: toNode(entry, start),
                start,
            });
        }

        return { type: "block", body, start };
    }

    if (typeof value === "string") {
        return {
            type: "string",
            chunks: [{ type: "textChunk", text: value, start }],
            isMulti: false,
            isRaw: false,
            start,
        };
    }

    if (typeof value === "boolean") {
        return { type: "boolean", value, start };
    }

    if (typeof value === "number" || typeof value === "bigint") {
        return { type: "int", value, start };
    }

    return { type: "null", start };
}

/**
 * The text of a primitive value when it is embedded in a string, or `undefined` when the value is
 * not a primitive.
 *
 * @param {Value} value
 * @returns {string | undefined}
 */
export function primitiveToString(value) {
    if (value instanceof FloatValue) {
        return floatToString(value.value);
    }

    return value === null || typeof value !== "object" ? String(value) : undefined;
}

/**
 * Writes a float in decimal form. `String` uses an exponent for very large and very small ones.
 *
 * @param {number} value
 * @returns {string}
 */
function floatToString(value) {
    const text = String(value);

    if (!text.includes("e")) {
        return text.includes(".") ? text : `${text}.0`;
    }

    const [, sign = "", whole = "", fraction = "", exponent] =
        /^(-?)(\d)(?:\.(\d+))?e(.+)$/.exec(text) ?? [];
    const shift = Number(exponent);

    return shift > 0
        ? `${sign}${whole}${fraction.padEnd(shift, "0")}.0`
        : `${sign}0.${"0".repeat(-shift - 1)}${whole}${fraction}`;
}

/**
 * Describes a value for an error message, with the same wording as AST nodes.
 *
 * @param {Value} value
 * @returns {string}
 */
export function describeValue(value) {
    if (value instanceof ArrayValue) {
        return "an array";
    }

    if (value instanceof BlockValue) {
        return "a block";
    }

    return describeNode(toNode(value, 0));
}

/**
 * Returns what `===` can compare. A whole float becomes the integer it is equal to.
 *
 * @param {Value} value
 * @returns {Exclude<Value, FloatValue>}
 */
function comparable(value) {
    return value instanceof FloatValue ? (toInteger(value.value) ?? value.value) : value;
}

/**
 * Whether two values are equal in the way `eq()` compares them.
 *
 * @param {Value} left
 * @param {Value} right
 * @returns {boolean}
 */
export function constrainedEqual(left, right) {
    const value = comparable(left);

    // Arrays and blocks are never equal, not even to themselves.
    return value === comparable(right) && (value === null || typeof value !== "object");
}

/**
 * The number of code points in a string.
 *
 * @param {string} text
 * @returns {number}
 */
export function codePointLength(text) {
    // Strings count UTF-16 code units, and a code point above U+FFFF has two.
    return text.length - (text.match(SURROGATE_PAIRS)?.length ?? 0);
}

/**
 * Orders strings by their Unicode code points. `<` compares UTF-16 code units, which puts
 * characters above U+FFFF before U+E000-U+FFFF.
 *
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
export function compareCodePoints(left, right) {
    const length = Math.min(left.length, right.length);

    for (let index = 0; index < length; index += 1) {
        const difference = (left.codePointAt(index) ?? 0) - (right.codePointAt(index) ?? 0);

        if (difference !== 0) {
            return difference;
        }
    }

    return left.length - right.length;
}
