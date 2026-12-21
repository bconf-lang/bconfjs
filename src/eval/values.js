/**
 * @import {
 *   ResolvedObject,
 *   ResolvedValue,
 *   Value
 * } from "./types.d.ts"
 */

import { quoteLiteral } from "../diagnostics/utils.js";
import { toInteger } from "../lexer/literals.js";

const SURROGATE_PAIRS = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

/** Set on an array or block that never changes, so that it can be shared instead of copied. */
const FROZEN = Symbol("frozen");

/** A float. Numbers and bigints are integers, so that `5.0` and `5` stay different. */
export class FloatValue {
    /** @type {number} */ value;

    /** @param {number} value */
    constructor(value) {
        // Adding 0 removes the sign of zero.
        this.value = value + 0;
    }

    /** @returns {number} */
    toPlain() {
        return this.value;
    }

    /** @returns {number} The number that operators such as `*` and `<` use */
    valueOf() {
        return this.value;
    }

    /**
     * Writes the float in decimal form, like bconf does. `String` uses an exponent for very large
     * and very small numbers.
     *
     * @returns {string}
     */
    toString() {
        const text = String(this.value);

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
}

/**
 * The entries of a block, and the variables it declares.
 *
 * @augments {Map<string, Value>}
 */
export class BlockValue extends Map {
    /** @type {Map<string, Value> | null} */ variables;
    /** @type {boolean} */ [FROZEN] = false;

    /**
     * @param {Iterable<readonly [string, Value]> | null} [entries]
     * @param {Map<string, Value> | null} [variables]
     */
    constructor(entries = null, variables = null) {
        super(entries);
        this.variables = variables;
    }

    /** @returns {ResolvedObject} The entries as an object, without the variables */
    toPlain() {
        /** @type {ResolvedObject} */
        const result = {};

        for (const [name, entry] of this) {
            const plain = toPlain(entry);

            if (name === "__proto__") {
                // Assigning it would set the prototype instead of adding a key.
                Object.defineProperty(result, name, {
                    value: plain,
                    configurable: true,
                    enumerable: true,
                    writable: true,
                });
            } else {
                result[name] = plain;
            }
        }

        return result;
    }

    /** @returns {ResolvedObject} What `JSON.stringify` writes, which would be no entries for a `Map` */
    toJSON() {
        return this.toPlain();
    }
}

/**
 * Takes a float out of its wrapper, so that numbers can be compared.
 *
 * @param {Value} value
 * @returns {Exclude<Value, FloatValue>}
 */
export function unwrapFloat(value) {
    return value instanceof FloatValue ? value.value : value;
}

/**
 * Names the kind of a value.
 *
 * @param {Value} value
 * @returns {"string" | "int" | "float" | "boolean" | "null" | "array" | "block"}
 */
export function typeOf(value) {
    if (value === null) {
        return "null";
    }

    if (value instanceof FloatValue) {
        return "float";
    }

    if (Array.isArray(value)) {
        return "array";
    }

    if (value instanceof BlockValue) {
        return "block";
    }

    switch (typeof value) {
        case "string":
            return "string";
        case "boolean":
            return "boolean";
        case "number":
        case "bigint":
            return "int";
        default:
            throw new TypeError(`Unsupported value: ${typeof value}`);
    }
}

/**
 * @param {Value[] | BlockValue} container
 * @returns {boolean}
 */
function isFrozen(container) {
    return /** @type {{ [FROZEN]?: boolean }} */ (container)[FROZEN] === true;
}

/**
 * @template {Value[] | BlockValue} T
 * @param {T} container
 * @returns {T}
 */
function markFrozen(container) {
    /** @type {{ [FROZEN]?: boolean }} */ (container)[FROZEN] = true;
    return container;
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
    if (Array.isArray(value)) {
        if (isFrozen(value)) {
            return value;
        }

        /** @type {Value[]} */
        const source = value;
        let items = source;
        for (const [index, item] of source.entries()) {
            const frozen = freeze(item);
            if (frozen !== item) {
                items = items === source ? source.slice() : items;
                items[index] = frozen;
            }
        }

        return /** @type {T} */ (markFrozen(items));
    }

    if (value instanceof BlockValue) {
        if (isFrozen(value)) {
            return value;
        }

        /** @type {BlockValue} */
        const source = value;
        let block = source.variables === null ? source : new BlockValue(source);
        for (const [name, entry] of source) {
            const frozen = freeze(entry);
            if (frozen !== entry) {
                block = block === source ? new BlockValue(source) : block;
                block.set(name, frozen);
            }
        }

        return /** @type {T} */ (markFrozen(block));
    }

    return value;
}

/**
 * Returns a container that can be written to: the value itself unless it is frozen.
 *
 * @template {Value[] | BlockValue} T
 * @param {T} container
 * @returns {T}
 */
export function own(container) {
    if (!isFrozen(container)) {
        return container;
    }

    return /** @type {T} */ (
        Array.isArray(container) ? container.slice() : new BlockValue(container)
    );
}

/**
 * Converts a value to the plain JavaScript value it represents.
 *
 * @param {Value} value
 * @returns {ResolvedValue}
 */
export function toPlain(value) {
    if (Array.isArray(value)) {
        return value.map(toPlain);
    }

    return value instanceof FloatValue || value instanceof BlockValue ? value.toPlain() : value;
}

/**
 * Converts a plain JavaScript value to a value. Throws a `TypeError` for what has no equivalent.
 *
 * @param {unknown} value
 * @returns {Value}
 */
export function fromPlain(value) {
    return toValue(value, (found) => new TypeError(`Expected a plain value but found ${found}`));
}

/**
 * Converts what a function returned to a value. Arrays and plain objects are copied. A block is
 * used as it is, so that it keeps its variables, but its entries are converted too.
 *
 * @param {unknown} value
 * @param {(found: string) => Error} invalid Builds the error for a rejected value
 * @param {string} [path] Key path of `value`, used in error messages
 * @param {Set<object>} [parents] What `value` is in, to detect cycles
 * @returns {Value}
 */
export function toValue(value, invalid, path = "", parents) {
    switch (typeof value) {
        case "string":
        case "boolean":
            return value;
        case "number":
            if (!Number.isFinite(value)) {
                throw invalid(at(path, String(value)));
            }
            return Number.isSafeInteger(value) ? value + 0 : new FloatValue(value);
        case "bigint": {
            const integer = toInteger(value);
            if (integer === undefined) {
                throw invalid(at(path, "a bigint that does not fit in 64 bits"));
            }
            return integer;
        }
        case "object":
            break;
        default:
            throw invalid(at(path, value === undefined ? "nothing" : `a ${typeof value}`));
    }

    if (value === null) {
        return null;
    }

    if (value instanceof FloatValue) {
        if (!Number.isFinite(value.value)) {
            throw invalid(at(path, String(value.value)));
        }
        return value;
    }

    // What is frozen came from the evaluator, so it is valid already.
    if ((Array.isArray(value) || value instanceof BlockValue) && isFrozen(value)) {
        return value;
    }

    const seen = parents ?? new Set();
    if (seen.has(value)) {
        throw invalid(at(path, "a circular reference"));
    }

    seen.add(value);
    const container = convertContainer(value, invalid, path, seen);
    seen.delete(value);
    return container;
}

/**
 * @param {object} value
 * @param {(found: string) => Error} invalid
 * @param {string} path
 * @param {Set<object>} parents
 * @returns {Value[] | BlockValue}
 */
function convertContainer(value, invalid, path, parents) {
    if (Array.isArray(value)) {
        /** @type {Value[]} */
        const items = [];
        // Unlike `map`, this visits holes, which are rejected like any other `undefined`.
        for (let index = 0; index < value.length; index += 1) {
            items.push(toValue(value[index], invalid, `${path}[${index}]`, parents));
        }
        return items;
    }

    /**
     * @param {Iterable<[string, unknown]>} entries
     * @param {Map<string, Value>} target
     */
    const convertEntries = (entries, target) => {
        for (const [key, entry] of entries) {
            if (key === "") {
                throw invalid(at(path, "an empty key"));
            }
            const entryPath = path === "" ? key : `${path}.${key}`;
            target.set(key, toValue(entry, invalid, entryPath, parents));
        }
    };

    if (value instanceof BlockValue) {
        convertEntries(value, value);
        if (value.variables !== null) {
            convertEntries(value.variables, value.variables);
        }
        return value;
    }

    const prototype = /** @type {unknown} */ (Object.getPrototypeOf(value));
    if (prototype !== Object.prototype && prototype !== null) {
        throw invalid(at(path, describeObject(value)));
    }

    const block = new BlockValue();
    convertEntries(Object.entries(value), block);
    return block;
}

/**
 * @param {string} path
 * @param {string} found
 * @returns {string}
 */
function at(path, found) {
    return path === "" ? found : `${found} at \`${path}\``;
}

/**
 * @param {object} value
 * @returns {string}
 */
function describeObject(value) {
    const name = /** @type {{ constructor?: { name?: unknown } }} */ (value).constructor?.name;

    return typeof name !== "string" || name === "" || name === "Object"
        ? "an object with a custom prototype"
        : `a ${name}`;
}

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
 * Describes a value like `describeValue`, but with the text of a string.
 *
 * @param {Value} value
 * @returns {string}
 */
export function showValue(value) {
    return typeof value === "string" ? `string ${quoteLiteral(value)}` : describeValue(value);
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
