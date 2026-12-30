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
    return value instanceof FloatValue
        ? value.value
        : /** @type {Exclude<Value, FloatValue>} */ (value);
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
 * @param {Value} value
 * @returns {Value}
 */
export function freeze(value) {
    if (Array.isArray(value) && !isFrozen(value)) {
        const items = value.map(freeze);
        const isSame = items.every((item, index) => item === value[index]);
        return markFrozen(isSame ? value : items);
    }

    if (value instanceof BlockValue && !isFrozen(value)) {
        // Most blocks don't change, so a copy is only made for one that does.
        let block = value.variables === null ? value : new BlockValue(value);
        for (const [name, entry] of value) {
            const frozen = freeze(entry);
            if (frozen !== entry) {
                block = block === value ? new BlockValue(value) : block;
                block.set(name, frozen);
            }
        }
        return markFrozen(block);
    }

    return value;
}

/**
 * Returns a container that can be written to: the value itself unless it is frozen.
 *
 * @param {Value[] | BlockValue} container
 * @returns {Value[] | BlockValue}
 */
export function own(container) {
    if (!isFrozen(container)) {
        return container;
    }

    return Array.isArray(container) ? container.slice() : new BlockValue(container);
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

    return value instanceof FloatValue || value instanceof BlockValue
        ? value.toPlain()
        : /** @type {Exclude<ResolvedValue, object>} */ (value);
}

/**
 * Converts plain JavaScript to a value. Throws a `TypeError` for what has no equivalent. Arrays and
 * plain objects are copied. A block is used as it is, so that it keeps its variables, but its
 * entries are converted too.
 *
 * @param {unknown} value
 * @param {string} [path] Key path of `value`, used in error messages
 * @param {Set<object>} [parents] What `value` is in, to detect cycles
 * @returns {Value}
 */
export function fromPlain(value, path = "", parents) {
    switch (typeof value) {
        case "string":
        case "boolean":
            return value;
        case "number":
            if (!Number.isFinite(value)) {
                throw unsupported(path, String(value));
            }
            return Number.isSafeInteger(value) ? value + 0 : new FloatValue(value);
        case "bigint": {
            const integer = toInteger(value);
            if (integer === undefined) {
                throw unsupported(path, "a bigint that does not fit in 64 bits");
            }
            return integer;
        }
        case "object":
            break;
        default:
            throw unsupported(path, value === undefined ? "nothing" : `a ${typeof value}`);
    }

    if (value === null) {
        return null;
    }

    if (value instanceof FloatValue) {
        if (!Number.isFinite(value.value)) {
            throw unsupported(path, String(value.value));
        }
        return value;
    }

    // What is frozen came from the evaluator, so it is valid already.
    if ((Array.isArray(value) || value instanceof BlockValue) && isFrozen(value)) {
        return value;
    }

    const seen = parents ?? new Set();
    if (seen.has(value)) {
        throw unsupported(path, "a circular reference");
    }

    seen.add(value);
    const container = convertContainer(value, path, seen);
    seen.delete(value);
    return container;
}

/**
 * @param {object} value
 * @param {string} path
 * @param {Set<object>} parents
 * @returns {Value[] | BlockValue}
 */
function convertContainer(value, path, parents) {
    if (Array.isArray(value)) {
        /** @type {Value[]} */
        const items = [];
        // Unlike `map`, this visits holes, which are rejected like any other `undefined`.
        for (let index = 0; index < value.length; index += 1) {
            items.push(fromPlain(value[index], `${path}[${index}]`, parents));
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
                throw unsupported(path, "an empty key");
            }
            const entryPath = path === "" ? key : `${path}.${key}`;
            target.set(key, fromPlain(entry, entryPath, parents));
        }
    };

    if (value instanceof BlockValue) {
        convertEntries(value, value);
        if (value.variables !== null) {
            convertEntries(value.variables, value.variables);
        }
        return value;
    }

    /** @type {{ constructor?: Function } | null} */
    const prototype = Reflect.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) {
        const name = prototype.constructor?.name;
        throw unsupported(path, `an instance of ${name ? quoteLiteral(name) : "a class"}`);
    }

    const block = new BlockValue();
    convertEntries(Object.entries(value), block);
    return block;
}

/**
 * @param {string} path
 * @param {string} found
 * @returns {TypeError}
 */
function unsupported(path, found) {
    return new TypeError(`Expected a value${path && ` for ${quoteLiteral(path)}`}, found ${found}`);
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
 * Writes a value for an error message: a primitive as bconf writes it, or the type of a container.
 * A long string is cut off.
 *
 * @param {Value} value
 * @returns {string}
 */
export function writeValue(value) {
    if (Array.isArray(value) || value instanceof BlockValue) {
        return `\`${typeOf(value)}\``;
    }

    if (typeof value !== "string") {
        return quoteLiteral(value);
    }

    // Matches code points, so that a surrogate pair is not split.
    const [start = ""] = /^.{0,200}/su.exec(value) ?? [];
    const text = start === value ? value : `${start}…`;
    return quoteLiteral(JSON.stringify(text).replaceAll("${", "\\${"));
}

/**
 * Describes a value for an error message.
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
 * Returns what `===` and `Set` can compare. A whole float becomes the integer it is equal to.
 *
 * @param {Value} value
 * @returns {Exclude<Value, import("./values.js").FloatValue>}
 */
export function comparable(value) {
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
