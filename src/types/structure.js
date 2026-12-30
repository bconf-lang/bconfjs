/**
 * @import {NumberValue} from "../eval/internal.d.ts"
 * @import {Value} from "../eval/types.d.ts"
 * @import {
 *   Entry,
 *   Mismatch,
 *   Shape
 * } from "./internal.d.ts"
 */

// A type is a block of plain data. This file has the entries of every kind of type, and turns
// blocks into types by checking them and leaving out the defaults.

import {
    BlockValue,
    FloatValue,
    comparable,
    compareCodePoints,
    freeze,
    primitiveToString,
    unwrapFloat,
    writeValue,
} from "../eval/values.js";
import { findMismatch, isOfKind, writeAllowed } from "./check.js";

/** Thrown for data that is not a valid type. */
export class InvalidType extends Error {
    /** @type {Mismatch} */ mismatch;

    /**
     * @param {Mismatch["kind"]} kind
     * @param {string} expected
     * @param {string} found
     * @param {(string | number)[]} path
     */
    constructor(kind, expected, found, ...path) {
        super("Invalid type");
        this.mismatch = { kind, path, expected, found };
    }
}

/**
 * Calls `read`, and adds `key` to the path of the error if the value is not valid.
 *
 * @template T
 * @param {(value: Value) => T} read
 * @param {Value} value
 * @param {string | number} key Key or index of the value
 * @returns {T}
 */
function readAt(read, value, key) {
    try {
        return read(value);
    } catch (error) {
        if (error instanceof InvalidType) {
            error.mismatch.path.unshift(key);
        }
        throw error;
    }
}

/**
 * @param {string} expected
 * @param {(value: Value) => boolean} isValid
 * @returns {Entry["read"]}
 */
function expectValue(expected, isValid) {
    return (value) => {
        if (!isValid(value)) {
            throw new InvalidType("value", expected, writeValue(value));
        }
        return value;
    };
}

/**
 * @template {Value} T
 * @param {string} expected
 * @param {(item: Value) => T} read Reads each item
 * @returns {(value: Value) => T[]}
 */
function listOf(expected, read) {
    return (value) => {
        if (!Array.isArray(value)) {
            throw new InvalidType("value", expected, writeValue(value));
        }
        return value.map((item, index) => readAt(read, item, index));
    };
}

/**
 * @param {Value} value
 * @returns {Value}
 */
function readPrimitive(value) {
    if (primitiveToString(value) === undefined) {
        throw new InvalidType("value", "a primitive", writeValue(value));
    }
    return value;
}

/**
 * @param {Value} value
 * @returns {BlockValue}
 */
function readKeys(value) {
    if (!(value instanceof BlockValue)) {
        throw new InvalidType("value", "a block of types", writeValue(value));
    }

    // Only data written by hand has types that change here, so most of the time nothing is copied.
    let keys = value;
    for (const [name, data] of value) {
        const type = readAt(toType, data, name);
        if (type !== data) {
            keys = keys === value ? new BlockValue(value) : keys;
            keys.set(name, type);
        }
    }
    return keys;
}

const readNames = listOf("an array of strings", expectValue("`string`", isString));

/**
 * @param {Value} value
 * @returns {Value[]}
 */
function readOptional(value) {
    const names = /** @type {string[]} */ (readNames(value));
    const seen = new Set();
    for (const [index, name] of names.entries()) {
        if (seen.has(name)) {
            throw new InvalidType("duplicate", "nothing", writeValue(name), index);
        }
        seen.add(name);
    }
    names.sort(compareCodePoints);
    return names;
}

const readParts = listOf("an array of texts and types", (part) =>
    typeof part === "string" ? part : toType(part),
);

/**
 * Reads the parts of a pattern key.
 *
 * @param {Value} value
 * @returns {Value[]}
 */
function readPatternKey(value) {
    const parts = readParts(value);
    for (const [index, part] of parts.entries()) {
        if (part instanceof TypeValue) {
            if (!onlyMatchesStrings(part)) {
                const expected = "a type that only matches strings";
                throw new InvalidType("value", expected, writeAllowed(part), index);
            }
        } else if (part === "" || typeof parts[index - 1] === "string") {
            const found = part === "" ? "empty text" : "more text";
            throw new InvalidType("value", "a type, or text after one", found, index);
        }
    }

    if (!parts.some((part) => part instanceof TypeValue)) {
        throw new InvalidType("value", "a type in the key", "none");
    }
    return parts;
}

/**
 * @param {TypeValue} type
 * @returns {boolean}
 */
export function onlyMatchesStrings(type) {
    return (
        type.kind === "string" ||
        (type.kind === "literal" && typeof type.literal === "string") ||
        (type.kind === "union" && type.branches.every(onlyMatchesStrings))
    );
}

/**
 * @param {Value} value
 * @returns {value is string}
 */
function isString(value) {
    return typeof value === "string";
}

/** @type {Entry} */
const TYPE = { read: toType, isRequired: true };
/** @type {Entry} */
const TYPES = { read: listOf("an array of types", toType) };
/** @type {Entry} */
const BOOLEAN = {
    read: expectValue("`boolean`", (value) => typeof value === "boolean"),
    default: false,
    isDetail: true,
};
/** @type {Entry} */
const TEXT = {
    read: expectValue("`string | null`", (value) => value === null || isString(value)),
    default: null,
    isDetail: true,
};
/** @type {Entry} */
const NUMBER = {
    read: expectValue("`number | null`", (value) => value === null || isOfKind(value, "number")),
    default: null,
    isDetail: true,
};
/** @type {Entry} */
const LENGTH = {
    read: expectValue(
        "`int : { min = 0 } | null`",
        (value) => value === null || (isOfKind(value, "int") && Number(value) >= 0),
    ),
    default: null,
    isDetail: true,
};

const readValues = listOf("an array of primitives or `null`", readPrimitive);
/** @type {Entry} */
const VALUES = {
    read: (value) => (value === null ? null : readValues(value)),
    default: null,
    isDetail: true,
};
/** @type {Entry} */
const CONTENTS = { read: (value) => (value === null ? null : toType(value)), default: null };

/** @type {Shape} */
const PATTERN = new Map([
    ["key", { read: readPatternKey, isRequired: true }],
    ["type", TYPE],
]);
/** @type {Entry} */
const PATTERNS = {
    read: listOf("an array of pattern keys", (value) => {
        if (!(value instanceof BlockValue)) {
            throw new InvalidType("value", "`block`", writeValue(value));
        }
        return new BlockValue(readEntries(value, PATTERN));
    }),
    default: [],
};

/**
 * @param {Record<string, Entry>} [entries]
 * @returns {Shape} The entries of a kind of type, with the ones that every type has
 */
function shapeWith(entries = {}) {
    return new Map(
        Object.entries({
            kind: { read: (value) => value, isRequired: true },
            ...entries,
            desc: TEXT,
            default: { read: freeze, isDetail: true },
            examples: {
                read: listOf("`array`", freeze),
                default: [],
                isDetail: true,
            },
            deprecated: BOOLEAN,
        }),
    );
}

/** @type {ReadonlyMap<string, Shape>} The entries that each kind of type has */
export const SHAPES = new Map([
    ["any", shapeWith({ values: VALUES })],
    ["boolean", shapeWith({ values: VALUES })],
    ["string", shapeWith({ min: LENGTH, max: LENGTH, values: VALUES })],
    ["number", shapeWith({ min: NUMBER, max: NUMBER, values: VALUES })],
    ["int", shapeWith({ min: NUMBER, max: NUMBER, values: VALUES })],
    ["float", shapeWith({ min: NUMBER, max: NUMBER, values: VALUES })],
    [
        "array",
        shapeWith({
            items: { ...TYPES, default: [] },
            contents: { ...CONTENTS, default: new BlockValue([["kind", "any"]]) },
            min: LENGTH,
            max: LENGTH,
            unique: BOOLEAN,
        }),
    ],
    [
        "block",
        shapeWith({
            keys: { read: readKeys, default: new BlockValue() },
            optional: { read: readOptional, default: [] },
            patterns: PATTERNS,
            contents: CONTENTS,
            min: LENGTH,
            max: LENGTH,
            strict: BOOLEAN,
        }),
    ],
    ["literal", shapeWith({ value: { read: readPrimitive, isRequired: true } })],
    ["union", shapeWith({ types: { ...TYPES, isRequired: true } })],
    ["type", shapeWith()],
    ["self", shapeWith()],
    ["word", shapeWith()],
    ["void", shapeWith()],
]);

/** @type {ReadonlyMap<string, TypeValue>} */
const NO_KEYS = new Map();
/** @type {never[]} */
const NONE = [];

/**
 * A valid type. It is frozen, so it stays valid; a copy of it is a normal block. The getters have
 * the entries with their defaults.
 */
export class TypeValue extends BlockValue {
    /** Whether it has a `self` with no block type around it. */
    hasOpenSelf = false;
    /** @type {string[]} The keys that a block must have. */
    required = [];
    /**
     * The entry `values`, or the literals in a union, in a form that can be looked up.
     *
     * @type {Set<Value> | null}
     */
    allowed = null;
    /** @type {TypeValue[]} The branches of a union that are not literals. */
    alternatives = NONE;

    get kind() {
        return /** @type {string} */ (this.get("kind"));
    }

    get min() {
        return /** @type {NumberValue | null} */ (this.get("min") ?? null);
    }

    get max() {
        return /** @type {NumberValue | null} */ (this.get("max") ?? null);
    }

    get items() {
        return /** @type {TypeValue[]} */ (this.get("items") ?? NONE);
    }

    /** @returns {TypeValue | null} */
    get contents() {
        const contents = /** @type {TypeValue | null | undefined} */ (this.get("contents"));
        return contents === undefined && this.kind === "array" ? ANY : (contents ?? null);
    }

    /** @returns {ReadonlyMap<string, TypeValue>} The entry `keys` */
    get listed() {
        return /** @type {Map<string, TypeValue>} */ (this.get("keys") ?? NO_KEYS);
    }

    get optional() {
        return /** @type {string[]} */ (this.get("optional") ?? NONE);
    }

    get patterns() {
        return /** @type {BlockValue[]} */ (this.get("patterns") ?? NONE);
    }

    /** @returns {Value} The entry `value` */
    get literal() {
        return this.get("value") ?? null;
    }

    /** @returns {TypeValue[]} The entry `types` */
    get branches() {
        return /** @type {TypeValue[]} */ (this.get("types") ?? NONE);
    }
}

const ANY = toType(new BlockValue([["kind", "any"]]));

/** @type {ReadonlyMap<string, TypeValue>} The types that can be written by name */
export const BUILTIN_TYPES = new Map(
    Array.from(SHAPES)
        .filter(([, entries]) => !entries.has("value") && !entries.has("types"))
        .map(([kind]) => [kind, toType(new BlockValue([["kind", kind]]))]),
);

/**
 * Turns a value into a valid type, or throws `InvalidType`.
 *
 * @param {Value} value
 * @returns {TypeValue}
 */
export function toType(value) {
    if (value instanceof TypeValue) {
        return value;
    }
    if (!(value instanceof BlockValue)) {
        throw new InvalidType("value", "a type", writeValue(value));
    }

    const kind = value.get("kind");
    const shape = typeof kind === "string" ? SHAPES.get(kind) : undefined;
    if (typeof kind !== "string" || shape === undefined) {
        throw kind === undefined
            ? new InvalidType("missing", "", "nothing", "kind")
            : new InvalidType("value", "a kind of type", writeValue(kind), "kind");
    }

    const type = new TypeValue(readEntries(value, shape));
    checkLimits(type);
    checkContents(type);

    if (!type.hasOpenSelf) {
        checkExample(type, type.get("default"), "default");
        const examples = /** @type {Value[]} */ (type.get("examples") ?? NONE);
        for (const [index, example] of examples.entries()) {
            checkExample(type, example, "examples", index);
        }
    }
    return freeze(type);
}

/**
 * Reads the entries of a block, without the ones that are equal to their default.
 *
 * @param {BlockValue} block
 * @param {Shape} shape
 * @returns {[string, Value][]}
 */
function readEntries(block, shape) {
    /** @type {[string, Value][]} */
    const result = [];
    for (const [name, value] of block) {
        const entry = shape.get(name);
        if (entry === undefined) {
            throw new InvalidType("unknown", "nothing", writeValue(value), name);
        }

        const kept = readAt(entry.read, value, name);
        if (entry.default === undefined || !isSame(kept, entry.default)) {
            result.push([name, kept]);
        }
    }

    for (const [name, { isRequired }] of shape) {
        if (isRequired && !block.has(name)) {
            throw new InvalidType("missing", "", "nothing", name);
        }
    }
    return result;
}

/**
 * Whether two values are the same in every part, whatever the order of their keys. An int is never
 * the same as a float.
 *
 * @param {Value} left
 * @param {Value} right
 * @returns {boolean}
 */
function isSame(left, right) {
    if (left === right) {
        return true;
    }
    if (left instanceof FloatValue) {
        return right instanceof FloatValue && left.value === right.value;
    }
    if (Array.isArray(left)) {
        return (
            Array.isArray(right) &&
            left.length === right.length &&
            left.every((item, index) => isSame(item, right[index] ?? null))
        );
    }
    if (left instanceof BlockValue) {
        if (!(right instanceof BlockValue) || left.size !== right.size) {
            return false;
        }
        for (const [name, entry] of left) {
            const other = right.get(name);
            if (other === undefined || !isSame(entry, other)) {
                return false;
            }
        }
        return true;
    }
    return false;
}

/**
 * Checks `min`, `max` and `values`.
 *
 * @param {TypeValue} type
 * @returns {void}
 */
function checkLimits(type) {
    const { min, max } = type;
    if (min !== null && max !== null && unwrapFloat(min) > unwrapFloat(max)) {
        const expected = `at most \`max\` (${primitiveToString(max)})`;
        throw new InvalidType("value", expected, writeValue(min), "min");
    }

    const values = /** @type {Value[] | null} */ (type.get("values") ?? null);
    if (values === null) {
        return;
    }

    for (const [index, value] of values.entries()) {
        checkExample(type, value, "values", index);
    }
    type.allowed = new Set(values.map(comparable));
}

/**
 * Checks what a type says about the items or keys in a value.
 *
 * @param {TypeValue} type
 * @returns {void}
 */
function checkContents(type) {
    const { min, max } = type;
    switch (type.kind) {
        case "self":
            type.hasOpenSelf = true;
            break;
        case "union":
            type.allowed = new Set();
            type.alternatives = [];
            for (const branch of type.branches) {
                if (branch.kind === "literal") {
                    type.allowed.add(comparable(branch.literal));
                } else {
                    type.alternatives.push(branch);
                    type.hasOpenSelf ||= branch.hasOpenSelf;
                }
            }
            break;
        case "array": {
            const { items, contents } = type;
            type.hasOpenSelf =
                items.some((item) => item.hasOpenSelf) || contents?.hasOpenSelf === true;
            const count = `the number of items (${items.length})`;
            if (max !== null && unwrapFloat(max) < items.length) {
                throw new InvalidType("value", `at least ${count}`, writeValue(max), "max");
            }
            if (min !== null && contents === null && unwrapFloat(min) > items.length) {
                throw new InvalidType("value", `at most ${count}`, writeValue(min), "min");
            }
            break;
        }
        case "block": {
            const { listed, patterns } = type;
            const optional = new Set(type.optional);
            for (const name of optional) {
                if (!listed.has(name)) {
                    throw new InvalidType("value", "a listed key", writeValue(name), "optional");
                }
            }

            type.required = Array.from(listed.keys()).filter((name) => !optional.has(name));
            const { length } = type.required;
            if (max !== null && unwrapFloat(max) < length) {
                const expected = `at least the number of required keys (${length})`;
                throw new InvalidType("value", expected, writeValue(max), "max");
            }

            for (const [index, pattern] of patterns.entries()) {
                if (findPattern(patterns, pattern.get("key") ?? null) !== index) {
                    const found = writeValue(pattern);
                    throw new InvalidType("duplicate", "nothing", found, "patterns", index);
                }
            }
            break;
        }
        default:
    }
}

/**
 * @param {BlockValue[]} patterns
 * @param {Value} key
 * @returns {number} The index of the pattern with the same key, or -1
 */
export function findPattern(patterns, key) {
    return patterns.findIndex((pattern) => isSame(pattern.get("key") ?? null, key));
}

/**
 * Checks a `default`, an example or one of the `values`.
 *
 * @param {TypeValue} type
 * @param {Value | undefined} value
 * @param {(string | number)[]} path
 * @returns {void}
 */
function checkExample(type, value, ...path) {
    const found = value === undefined ? undefined : findMismatch(value, type);
    if (found !== undefined) {
        const { kind, expected } = found;
        throw new InvalidType(kind, expected, found.found, ...path, ...found.path);
    }
}
