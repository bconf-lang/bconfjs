/**
 * @import {BconfError} from "../diagnostics/errors.js"
 * @import {
 *   ResolvedValue,
 *   Value
 * } from "./types.d.ts"
 */

import { toInteger } from "../lexer/literals.js";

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

    if (value instanceof ArrayValue) {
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
 * Whether a value is a runtime value rather than an AST node or a document.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValue(value) {
    return (
        value === null ||
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "bigint" ||
        typeof value === "boolean" ||
        value instanceof FloatValue ||
        value instanceof ArrayValue ||
        value instanceof BlockValue
    );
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
            const item = items[index];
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
 * @returns {Value}
 */
export function fromPlain(value) {
    return convert(
        value,
        "",
        null,
        (actual) => new TypeError(`Expected a plain value but found ${actual}`),
        false,
    );
}

/**
 * Converts the result of a custom function to a value. Runtime values pass through, and plain
 * JavaScript values are converted like `fromPlain`. An unfrozen container is validated, since it
 * may have been built by the caller; a frozen one already came from the evaluator.
 *
 * @param {unknown} value
 * @param {(actual: string) => BconfError} invalid Builds the error for a rejected value
 * @returns {Value}
 */
export function toValue(value, invalid) {
    return convert(value, "", null, invalid, true);
}

/**
 * @param {unknown} value
 * @param {string} path Key path of `value`, used in error messages
 * @param {Set<object> | null} stack Objects on the current path, for cycle detection
 * @param {(actual: string) => Error} invalid
 * @param {boolean} runtime Whether to accept runtime values
 * @returns {Value}
 */
function convert(value, path, stack, invalid, runtime) {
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

    if (runtime) {
        if (value instanceof FloatValue) {
            if (typeof value.value !== "number" || !Number.isFinite(value.value)) {
                throw invalid(describeAt(String(value.value), path));
            }

            return value;
        }

        if (value instanceof ArrayValue) {
            if (value.frozen) {
                return value;
            }

            const seen = stack ?? new Set();
            enter(value, path, seen, invalid);
            for (let index = 0; index < value.items.length; index += 1) {
                const item = value.items[index];
                const converted = convert(item, `${path}[${index}]`, seen, invalid, true);
                if (converted !== item) {
                    value.items[index] = converted;
                }
            }
            seen.delete(value);
            return value;
        }

        if (value instanceof BlockValue) {
            if (value.frozen) {
                return value;
            }

            const seen = stack ?? new Set();
            enter(value, path, seen, invalid);
            convertEntries(value.entries, path, seen, invalid);
            if (value.variables !== null) {
                convertEntries(value.variables, path, seen, invalid);
            }
            seen.delete(value);
            return value;
        }
    }

    if (Array.isArray(value)) {
        const seen = stack ?? new Set();
        enter(value, path, seen, invalid);
        // Unlike `map`, `Array.from` visits holes, which are rejected like any other `undefined`.
        const items = Array.from(value, (item, index) =>
            convert(item, `${path}[${index}]`, seen, invalid, runtime),
        );
        seen.delete(value);
        return new ArrayValue(items);
    }

    if (typeof value === "object") {
        const prototype = /** @type {unknown} */ (Object.getPrototypeOf(value));
        if (prototype !== Object.prototype && prototype !== null) {
            throw invalid(describeAt(describeObject(value), path));
        }

        const seen = stack ?? new Set();
        enter(value, path, seen, invalid);
        /** @type {Map<string, Value>} */
        const entries = new Map();

        for (const [key, item] of Object.entries(/** @type {Record<string, unknown>} */ (value))) {
            if (key.length === 0) {
                throw invalid(describeAt("an empty key", path));
            }

            entries.set(
                key,
                convert(item, path === "" ? key : `${path}.${key}`, seen, invalid, runtime),
            );
        }

        seen.delete(value);
        return new BlockValue(entries);
    }

    throw invalid(describeAt(value === undefined ? "nothing" : `a ${typeof value}`, path));
}

/**
 * @param {Map<string, Value>} entries
 * @param {string} path
 * @param {Set<object>} stack
 * @param {(actual: string) => Error} invalid
 * @returns {void}
 */
function convertEntries(entries, path, stack, invalid) {
    for (const [key, entry] of entries) {
        if (key.length === 0) {
            throw invalid(describeAt("an empty key", path));
        }

        const converted = convert(
            entry,
            path === "" ? key : `${path}.${key}`,
            stack,
            invalid,
            true,
        );
        if (converted !== entry) {
            entries.set(key, converted);
        }
    }
}

/**
 * @param {object} value
 * @param {string} path
 * @param {Set<object>} stack
 * @param {(actual: string) => Error} invalid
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
