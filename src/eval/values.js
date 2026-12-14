/**
 * @import {BlockLiteralNode} from "../ast/index.d.ts"
 * @import {BconfError} from "../diagnostics/errors.js"
 * @import {Value} from "./internal.d.ts"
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
import { quoteLiteral } from "../diagnostics/utils.js";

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
    /** @type {boolean} */ filling = false;

    /** @param {Value[]} [items] */
    constructor(items = []) {
        this.items = items;
    }

    /**
     * Sets an item, and adds `null` for any missing ones before it. A negative index counts from
     * the end, and can add items to the start.
     *
     * @param {number} index
     * @param {Value} value
     */
    set(index, value) {
        const { items } = this;
        const slot = index < 0 ? items.length + index : index;

        if (slot < 0) {
            /** @type {Value[]} */
            const padding = Array.from({ length: -slot }, () => null);
            padding[0] = value;
            this.items = padding.concat(items);
            return;
        }

        while (items.length < slot) {
            items.push(null);
        }
        items[slot] = value;
    }
}

export class BlockValue {
    /** @type {Map<string, Value>} */ entries;
    /** @type {Map<string, Value> | null} */ variables;
    /** @type {boolean} */ frozen = false;
    /** @type {boolean} */ filling = false;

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
 * only frozen in place if nothing in it has variables. One that is still being filled in is copied
 * too. Everything in a frozen container is frozen.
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

        if (items === value.items && !value.filling) {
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

        if (entries === value.entries && value.variables === null && !value.filling) {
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

        return Number.isSafeInteger(value) && !Object.is(value, -0) ? value : new FloatValue(value);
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

    throw invalid(describeAt(describeRaw(value), path));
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
 * Converts a value to an AST literal node. Every node starts at `start`, since evaluated values
 * carry no positions.
 *
 * @param {Value} value
 * @param {number} start
 * @returns {EvaluatedValue}
 */
export function toNode(value, start) {
    if (value instanceof FloatValue) {
        return createFloatLiteralNode(value.value, start);
    }

    if (value instanceof ArrayValue) {
        return createArrayLiteralNode(
            value.items.map((item) => toNode(item, start)),
            start,
        );
    }

    if (value instanceof BlockValue) {
        /** @type {BlockLiteralNode["body"]} */
        const body = [];

        for (const [name, entry] of value.entries) {
            body.push(
                createKeyValueNode(
                    createKeyPathNode([createIdentifierNode(name, start)], start),
                    "=",
                    toNode(entry, start),
                    start,
                ),
            );
        }

        return createBlockLiteralNode(body, start);
    }

    if (typeof value === "string") {
        return createStringLiteralNode([createTextChunk(value, start)], false, start);
    }

    if (typeof value === "boolean") {
        return createBooleanLiteralNode(value, start);
    }

    if (typeof value === "number") {
        return createIntLiteralNode(value, start);
    }

    return createNullLiteralNode(start);
}

/**
 * The text of a primitive value when it is embedded in a string, or `undefined` when the value is
 * not a primitive.
 *
 * @param {Value} value
 * @returns {string | undefined}
 */
export function primitiveToString(value) {
    if (typeof value === "string") {
        return value;
    }

    if (typeof value === "boolean") {
        return value ? "true" : "false";
    }

    if (value === null) {
        return "null";
    }

    if (typeof value === "number") {
        // `String` switches to exponent form at 1e21.
        return Math.abs(value) >= 1e21 ? BigInt(value).toString() : String(value);
    }

    if (value instanceof FloatValue) {
        if (Object.is(value.value, -0)) {
            return "-0.0";
        }

        const text = String(value.value);
        if (text.includes(".") || /[eE]/.test(text)) {
            return text;
        }

        return `${text}.0`;
    }

    return undefined;
}

/**
 * Describes a value for an error message, with the same wording as plain AST nodes.
 *
 * @param {Value} value
 * @returns {string}
 */
export function describeValue(value) {
    if (value === null) {
        return "null";
    }

    if (typeof value === "string") {
        return "a string";
    }

    if (typeof value === "boolean") {
        return `boolean (${String(value)})`;
    }

    if (typeof value === "number") {
        return `int (${String(value)})`;
    }

    if (value instanceof FloatValue) {
        return `float (${String(value.value)})`;
    }

    if (value instanceof ArrayValue) {
        return "an array";
    }

    if (value instanceof BlockValue) {
        return "a block";
    }

    return `a value of type ${quoteLiteral(typeof value)}`;
}
