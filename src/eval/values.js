/**
 * @import {BconfError} from "../diagnostics/errors.js"
 * @import {BlockLiteralNode} from "../parser/ast.d.ts"
 * @import {Value} from "./internal.d.ts"
 * @import {
 *   EvaluatedValue,
 *   ResolvedValue
 * } from "./types.d.ts"
 */

import { describeNode } from "../diagnostics/utils.js";
import { toInteger } from "../lexer/utils.js";

const SURROGATE_PAIRS = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

export class FloatValue {
    /** @type {number} */ value;

    /** @param {number} value */
    constructor(value) {
        this.value = value;
    }
}

export class ArrayValue {
    /** @type {Value[]} */ items;
    /** @type {boolean} */ frozen = false;

    /** @param {Value[]} [items] */
    constructor(items = []) {
        this.items = items;
    }
}

export class BlockValue {
    /** @type {Map<string, Value>} */ entries;
    /** @type {Map<string, Value> | null} */ variables;
    /** @type {boolean} */ frozen = false;
    /** @type {boolean} Has a schema, so it is never shared: a copy has no schema */ checked = false;

    /**
     * @param {Map<string, Value>} [entries]
     * @param {Map<string, Value> | null} [variables]
     */
    constructor(entries = new Map(), variables = null) {
        this.entries = entries;
        this.variables = variables;
    }
}

/**
 * Returns a version of a value that never changes, so it can be shared instead of copied. `own`
 * makes the copy if something writes to it. Copied values don't keep variables, so a container is
 * only frozen in place if nothing in it has variables. Everything in a frozen container is frozen.
 *
 * @template {Value} T
 * @param {T} value
 * @returns {T}
 */
export function freeze(value) {
    if (value instanceof ArrayValue) {
        if (value.frozen) {
            return value;
        }

        let items = value.items;

        for (let index = 0; index < items.length; index += 1) {
            const item = /** @type {Value} */ (items[index]);
            const immutable = freeze(item);
            if (immutable !== item) {
                if (items === value.items) {
                    items = items.slice();
                }
                items[index] = immutable;
            }
        }

        if (items === value.items) {
            value.frozen = true;
            return value;
        }

        return /** @type {T} */ (
            markFrozen(new ArrayValue(items === value.items ? items.slice() : items))
        );
    }

    if (value instanceof BlockValue) {
        if (value.frozen) {
            return value;
        }

        let entries = value.entries;

        for (const [name, entry] of entries) {
            const immutable = freeze(entry);
            if (immutable !== entry) {
                if (entries === value.entries) {
                    entries = new Map(entries);
                }
                entries.set(name, immutable);
            }
        }

        if (entries === value.entries && value.variables === null && !value.checked) {
            value.frozen = true;
            return value;
        }

        return /** @type {T} */ (
            markFrozen(new BlockValue(entries === value.entries ? new Map(entries) : entries))
        );
    }

    return value;
}

/**
 * Returns a container that can be written to: the value itself unless it is frozen.
 *
 * @template {ArrayValue | BlockValue} T
 * @param {T} container
 * @returns {T}
 */
export function own(container) {
    if (!container.frozen) {
        return container;
    }

    return /** @type {T} */ (
        container instanceof ArrayValue
            ? new ArrayValue(container.items.slice())
            : new BlockValue(new Map(container.entries))
    );
}

/**
 * @template {ArrayValue | BlockValue} T
 * @param {T} container
 * @returns {T}
 */
function markFrozen(container) {
    container.frozen = true;
    return container;
}

/**
 * Converts a value to the plain JavaScript value it represents.
 *
 * @param {Value} value
 * @returns {ResolvedValue}
 */
export function toPlain(value) {
    if (value instanceof FloatValue) {
        return value.value;
    }

    if (value instanceof ArrayValue) {
        return value.items.map(toPlain);
    }

    if (value instanceof BlockValue) {
        /** @type {Record<string, ResolvedValue>} */
        const result = {};

        for (const [name, entry] of value.entries) {
            const plain = toPlain(entry);

            if (name === "__proto__") {
                // Assigning it would set the prototype instead of adding a key.
                Object.defineProperty(result, name, {
                    value: plain,
                    configurable: true,
                    enumerable: true,
                    writable: true,
                });
                continue;
            }

            result[name] = plain;
        }

        return result;
    }

    return value;
}

/**
 * Converts a plain JavaScript value to a value, rejecting what does not round-trip.
 *
 * @param {unknown} value
 * @param {(actual: string) => BconfError} invalid Builds the error for a rejected value
 * @returns {Value}
 */
export function fromPlain(value, invalid) {
    return convert(value, "", new Set(), invalid);
}

/**
 * @param {unknown} value
 * @param {string} path Key path of `value`, used in error messages
 * @param {Set<object>} stack Objects on the current path, for cycle detection
 * @param {(actual: string) => BconfError} invalid
 * @returns {Value}
 */
function convert(value, path, stack, invalid) {
    if (value === null) {
        return null;
    }

    if (typeof value === "string" || typeof value === "boolean") {
        return value;
    }

    if (typeof value === "number") {
        if (!Number.isFinite(value)) {
            throw invalid(describeAt(String(value), path));
        }

        return Number.isSafeInteger(value) ? value + 0 : new FloatValue(value);
    }

    if (typeof value === "bigint") {
        const integer = toInteger(value);
        if (integer === undefined) {
            throw invalid(describeAt("a bigint that does not fit in 64 bits", path));
        }

        return integer;
    }

    if (Array.isArray(value)) {
        enter(value, path, stack, invalid);
        // Unlike `map`, `Array.from` visits holes, which are rejected like any other `undefined`.
        const items = Array.from(value, (item, index) =>
            convert(item, `${path}[${index}]`, stack, invalid),
        );
        stack.delete(value);
        return new ArrayValue(items);
    }

    if (typeof value === "object") {
        const prototype = /** @type {unknown} */ (Object.getPrototypeOf(value));
        if (prototype !== Object.prototype && prototype !== null) {
            throw invalid(describeAt(describeObject(value), path));
        }

        enter(value, path, stack, invalid);
        /** @type {Map<string, Value>} */
        const entries = new Map();

        for (const [key, item] of Object.entries(/** @type {Record<string, unknown>} */ (value))) {
            if (key.length === 0) {
                throw invalid(describeAt("an empty key", path));
            }

            entries.set(key, convert(item, path === "" ? key : `${path}.${key}`, stack, invalid));
        }

        stack.delete(value);
        return new BlockValue(entries);
    }

    throw invalid(describeAt(value === undefined ? "nothing" : `a ${typeof value}`, path));
}

/**
 * @param {object} value
 * @param {string} path
 * @param {Set<object>} stack
 * @param {(actual: string) => BconfError} invalid
 * @returns {void}
 */
function enter(value, path, stack, invalid) {
    if (stack.has(value)) {
        throw invalid(describeAt("a circular reference", path));
    }

    stack.add(value);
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
