/** @import {Value} from "./types.d.ts" */

import { toInteger } from "../lexer/literals.js";
import { FloatValue, typeOf, unwrapFloat } from "./values.js";

const SURROGATE_PAIRS = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

/**
 * The text of a primitive value when it is embedded in a string, or `undefined` when the value is
 * not a primitive.
 *
 * @param {Value} value
 * @returns {string | undefined}
 */
export function primitiveToString(value) {
    return value === null || typeof value !== "object" || value instanceof FloatValue
        ? String(value)
        : undefined;
}

/**
 * Describes a value for an error message, with the same wording as AST nodes.
 *
 * @param {Value} value
 * @returns {string}
 */
export function describeValue(value) {
    const primitive = unwrapFloat(value);

    if (primitive === null) {
        return "null";
    }
    if (typeof primitive === "string") {
        return "a string";
    }
    if (typeof primitive === "object") {
        return Array.isArray(primitive) ? "an array" : "a block";
    }

    return `${typeOf(value)} (${String(primitive)})`;
}

/**
 * Returns what `===` can compare. A whole float becomes the integer it is equal to.
 *
 * @param {Value} value
 * @returns {Exclude<Value, import("./values.js").FloatValue>}
 */
function comparable(value) {
    const plain = unwrapFloat(value);
    return typeof plain === "number" ? (toInteger(plain) ?? plain) : plain;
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
