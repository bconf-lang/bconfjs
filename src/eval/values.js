/**
 * @import {Mark} from "./internal.d.ts"
 * @import {
 *   ResolvedObject,
 *   ResolvedValue,
 *   Value
 * } from "./types.d.ts"
 */

import { quoteLiteral } from "../diagnostics/utils.js";
import { toInteger } from "../lexer/literals.js";

const SURROGATE_PAIRS = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

/**
 * Set on an array or block that never changes, so that it can be shared instead of copied. It tells
 * whether there is a sensitive value anywhere in it.
 */
const FROZEN = Symbol("frozen");

/** Set on an array or map that holds sensitive values or keys: a map from the key or index of each. */
const MARKS = Symbol("marks");

/**
 * A value on its way to where it is stored, or to where an error shows it. It is never in an array
 * or block.
 */
export class MarkedValue {
    /** @type {Value} */ value;
    /** @type {boolean} */ isSensitive;
    /** @type {string | null} */ shown;

    /**
     * @param {Value} value
     * @param {boolean} [sensitive]
     * @param {string | null} [shown] What a message shows, or `null` to hide all of it
     */
    constructor(value, sensitive = true, shown = null) {
        this.value = value;
        this.isSensitive = sensitive;
        this.shown = shown;
    }
}

/**
 * @template T
 * @param {T | MarkedValue} item
 * @returns {Exclude<T, MarkedValue> | Value}
 */
export function unmark(item) {
    return item instanceof MarkedValue ? item.value : /** @type {Exclude<T, MarkedValue>} */ (item);
}

/**
 * @param {unknown} item
 * @returns {item is MarkedValue}
 */
function isHidden(item) {
    return item instanceof MarkedValue && item.isSensitive;
}

/**
 * @param {object} container
 * @returns {Map<unknown, Mark> | undefined}
 */
function marksOf(container) {
    return /** @type {{ [MARKS]?: Map<unknown, Mark> }} */ (container)[MARKS];
}

/**
 * @template {object} T
 * @param {object} from
 * @param {T} to
 * @returns {T}
 */
export function copyMarks(from, to) {
    const marks = marksOf(from);
    if (marks !== undefined) {
        /** @type {{ [MARKS]?: Map<unknown, Mark> }} */ (to)[MARKS] = new Map(marks);
    }
    return to;
}

/**
 * Whether the value at a key or index is sensitive.
 *
 * @param {Value[] | Map<string, Value>} container
 * @param {string | number} key
 * @returns {boolean}
 */
export function isSensitive(container, key) {
    return marksOf(container)?.get(key)?.item !== undefined;
}

/**
 * Reads a value with its mark. Everything in a sensitive value is sensitive.
 *
 * @param {Value | MarkedValue | Map<string, Value>} outer
 * @param {string | number} key
 * @param {Value | Map<string, Value>} [container] What holds it, if that is not `outer` itself but
 *   its variables or a copy
 * @returns {Value | MarkedValue | undefined}
 */
export function readItem(outer, key, container = unmark(outer)) {
    const value = Array.isArray(container)
        ? container[/** @type {number} */ (key)]
        : /** @type {Map<unknown, Value>} */ (container).get(key);
    const marks = marksOf(/** @type {object} */ (container));
    // Most values are not sensitive, and nothing is made for those.
    if ((marks === undefined && outer === container) || value === undefined) {
        return value;
    }

    const item = marks?.get(key)?.item;
    if (item !== undefined) {
        return new MarkedValue(value, true, item.shown);
    }
    return isHidden(outer) ? new MarkedValue(value) : value;
}

/**
 * Returns a key with its mark. Every key in a sensitive value is sensitive.
 *
 * @param {Value | MarkedValue | Map<string, Value>} outer
 * @param {string} key
 * @returns {string | MarkedValue}
 */
export function readKey(outer, key) {
    return (
        marksOf(/** @type {object} */ (unmark(outer)))?.get(key)?.key ??
        (isHidden(outer) ? new MarkedValue(key) : key)
    );
}

/**
 * Joins two primitives to a text. It is sensitive if one of them is, but shows the other one.
 *
 * @param {Value | MarkedValue} left
 * @param {Value | MarkedValue} right
 * @returns {string | MarkedValue}
 */
export function join(left, right) {
    if (typeof left === "string" && typeof right === "string") {
        return left + right;
    }

    const text = `${primitiveToString(unmark(left))}${primitiveToString(unmark(right))}`;
    return isHidden(left) || isHidden(right)
        ? new MarkedValue(text, true, shownText(left) + shownText(right))
        : text;
}

/**
 * Creates an array from values with their marks.
 *
 * @param {(Value | MarkedValue)[]} items
 * @returns {Value[]}
 */
export function collect(items) {
    /** @type {Value[]} */
    const values = [];
    for (const [index, item] of items.entries()) {
        writeItem(values, index, item);
    }
    return values;
}

/**
 * Stores a value, and the marks of it and its key next to it.
 *
 * @param {Value[] | Map<string, Value>} container
 * @param {string | number | MarkedValue} keyItem
 * @param {Value | MarkedValue} item
 * @returns {void}
 */
export function writeItem(container, keyItem, item) {
    const key = unmark(keyItem);
    const value = unmark(item);
    if (Array.isArray(container)) {
        container[/** @type {number} */ (key)] = value;
    } else {
        container.set(/** @type {string} */ (key), value);
    }

    if (isHidden(item) || isHidden(keyItem)) {
        const holder = /** @type {{ [MARKS]?: Map<unknown, Mark> }} */ (container);
        holder[MARKS] ??= new Map();
        holder[MARKS].set(key, {
            item: isHidden(item) ? item : undefined,
            key: isHidden(keyItem) ? keyItem : undefined,
        });
    } else {
        marksOf(container)?.delete(key);
    }
}

/**
 * Whether an array or map holds a sensitive value itself.
 *
 * @param {object} container
 * @returns {boolean}
 */
export function hasOwnMarks(container) {
    return (marksOf(container)?.size ?? 0) > 0;
}

/**
 * Whether there is a sensitive value anywhere in a value.
 *
 * @param {Value | Map<string, Value>} value
 * @returns {boolean}
 */
export function hasMarks(value) {
    // Most values are primitives, so `typeof` comes first.
    if (typeof value !== "object" || !(Array.isArray(value) || value instanceof Map)) {
        return false;
    }

    const { [FROZEN]: frozen } = /** @type {{ [FROZEN]?: string }} */ (value);
    if (frozen) {
        return frozen === "sensitive";
    }

    if (hasOwnMarks(value)) {
        return true;
    }
    if (Array.isArray(value)) {
        return value.some(hasMarks);
    }
    for (const item of value.values()) {
        if (hasMarks(item)) {
            return true;
        }
    }
    return value instanceof BlockValue && value.variables !== null && hasMarks(value.variables);
}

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
    /** @type {false | "plain" | "sensitive"} */ [FROZEN] = false;
    /** @type {Map<unknown, Mark> | undefined} */ [MARKS] = undefined;

    /**
     * @param {Iterable<readonly [string, Value]> | null} [entries]
     * @param {Map<string, Value> | null} [variables]
     */
    constructor(entries = null, variables = null) {
        super(entries);
        this.variables = variables;
        if (entries instanceof BlockValue) {
            copyMarks(entries, this);
        }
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
 * Whether a value is an array or block that never changes, which only the evaluator makes.
 *
 * @param {object} container
 * @returns {boolean}
 */
export function isFrozen(container) {
    return Boolean(/** @type {{ [FROZEN]?: string }} */ (container)[FROZEN]);
}

/**
 * @template {Value[] | BlockValue} T
 * @param {T} container
 * @returns {T}
 */
function markFrozen(container) {
    /** @type {{ [FROZEN]?: string }} */ (container)[FROZEN] = hasMarks(container)
        ? "sensitive"
        : "plain";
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
        return markFrozen(isSame ? value : copyMarks(value, items));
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
 * @param {Value | MarkedValue} item
 * @returns {Value | MarkedValue}
 */
export function freezeItem(item) {
    return item instanceof MarkedValue
        ? new MarkedValue(freeze(item.value), item.isSensitive, item.shown)
        : freeze(item);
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

    return Array.isArray(container)
        ? copyMarks(container, container.slice())
        : new BlockValue(container);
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

    if (value instanceof MarkedValue) {
        return value.value;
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
 * Like `fromPlain`, but keeps the mark of the value itself.
 *
 * @param {unknown} value
 * @param {string} [path]
 * @param {Set<object>} [parents]
 * @returns {Value | MarkedValue}
 */
export function convertItem(value, path, parents) {
    return value instanceof MarkedValue ? value : fromPlain(value, path, parents);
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
            writeItem(
                items,
                index,
                convertItem(readItem(value, index), `${path}[${index}]`, parents),
            );
        }
        return items;
    }

    /**
     * @param {Iterable<[string, unknown]>} entries
     * @param {Map<string, Value>} target
     */
    const convertEntries = (entries, target) => {
        for (const [key, plain] of entries) {
            const entry = entries === target ? readItem(target, key) : plain;
            if (key === "") {
                throw unsupported(path, "an empty key");
            }
            const entryPath = path === "" ? key : `${path}.${key}`;
            const keyItem = entries === target ? readKey(target, key) : key;
            writeItem(target, keyItem, convertItem(entry, entryPath, parents));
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
 * What a message shows of a sensitive text: up to three of the first characters, and never more
 * than a quarter of them.
 *
 * @param {string} text
 * @returns {string}
 */
function hideText(text) {
    const chars = Array.from(text);
    return chars.fill("*", Math.min(3, Math.floor(chars.length / 4))).join("");
}

/**
 * The text of a primitive, as a message shows it.
 *
 * @param {Value | MarkedValue | undefined} item
 * @returns {string}
 */
export function shownText(item) {
    const text = primitiveToString(unmark(item) ?? null) ?? "";
    return isHidden(item) ? (item.shown ?? hideText(text)) : text;
}

/**
 * Writes a value for an error message: a primitive as bconf writes it, or the type of a container.
 * A long string is cut off.
 *
 * @param {Value | MarkedValue | undefined} item
 * @returns {string}
 */
export function writeValue(item) {
    const value = unmark(item) ?? null;
    if (Array.isArray(value) || value instanceof BlockValue) {
        return `\`${typeOf(value)}\``;
    }

    const full = shownText(item);
    if (typeof value !== "string") {
        return quoteLiteral(full);
    }

    // Matches code points, so that a surrogate pair is not split.
    const [start = ""] = /^.{0,200}/su.exec(full) ?? [];
    const text = start === full ? full : `${start}…`;
    return quoteLiteral(JSON.stringify(text).replaceAll("${", "\\${"));
}

export { writeValue as writeLiteral };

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
