/**
 * @import {NumberValue} from "../eval/internal.d.ts"
 * @import {Value} from "../eval/types.d.ts"
 * @import {Mismatch} from "./internal.d.ts"
 * @import {TypeValue} from "./structure.js"
 */

// Compares values with types.

import { quoteLiteral } from "../diagnostics/utils.js";
import {
    BlockValue,
    codePointLength,
    comparable,
    constrainedEqual,
    primitiveToString,
    showValue,
    typeOf,
    unwrapFloat,
} from "../eval/values.js";
import { InvalidType, toType } from "./structure.js";

/** How the values of each kind are named in messages. */
const KIND_NAMES = new Map([
    ["string", "a string"],
    ["number", "a number"],
    ["int", "an integer"],
    ["float", "a float"],
    ["boolean", "a boolean"],
    ["array", "an array"],
    ["block", "a block"],
    ["type", "a type"],
]);

/** How many of the allowed values a message names. */
const MAX_NAMES = 10;

/**
 * @param {string} expected
 * @param {string} found
 * @param {(string | number)[]} path
 * @returns {Mismatch}
 */
export function mismatch(expected, found, ...path) {
    return { path, expected, found };
}

/**
 * @param {Mismatch} mismatch
 * @returns {string}
 */
export function describeMismatch({ path, expected, found }) {
    const text = path
        .map((part, index) =>
            typeof part === "number" ? `[${part}]` : index === 0 ? part : `.${part}`,
        )
        .join("");
    return `Expected ${expected}${text && ` at ${quoteLiteral(text)}`} but found ${found}`;
}

/**
 * Explains why a value does not match a type.
 *
 * @param {Value} value
 * @param {TypeValue} type
 * @param {TypeValue | null} self The nearest block type around `type`
 * @returns {Mismatch | undefined} `undefined` if it matches
 */
export function findMismatch(value, type, self) {
    const { kind } = type;
    switch (kind) {
        case "literal":
            return constrainedEqual(value, type.literal)
                ? undefined
                : mismatch(quoteLiteral(primitiveToString(type.literal)), showValue(value));
        case "union":
            return findUnionMismatch(value, type, self);
        case "self":
            // Only a block type can give `self` a meaning, and types without one are not checked.
            return self === null ? undefined : findMismatch(value, self, null);
        case "array":
            return Array.isArray(value)
                ? findItemMismatch(value, type, self)
                : wrongKind(kind, value);
        case "block":
            return value instanceof BlockValue
                ? findKeyMismatch(value, type)
                : wrongKind(kind, value);
        case "type":
            return value instanceof BlockValue ? findTypeMismatch(value) : wrongKind(kind, value);
        case "word":
        case "void":
            return mismatch("nothing", showValue(value));
        default:
            return findSimpleMismatch(value, type);
    }
}

/**
 * @param {string} kind
 * @param {Value} value
 * @returns {Mismatch}
 */
function wrongKind(kind, value) {
    return mismatch(KIND_NAMES.get(kind) ?? kind, showValue(value));
}

/**
 * @param {Mismatch | undefined} found
 * @param {string | number} key Key or index of the value it was found in
 * @returns {Mismatch | undefined}
 */
function within(found, key) {
    found?.path.unshift(key);
    return found;
}

/**
 * @param {Value} value
 * @param {string} kind
 * @returns {boolean}
 */
export function isOfKind(value, kind) {
    const actual = typeOf(value);
    return (
        actual === kind ||
        kind === "any" ||
        (kind === "number" && (actual === "int" || actual === "float"))
    );
}

/**
 * Whether a primitive is within the `min` and `max` of its type. They limit the length of a string.
 *
 * @param {Value} value A value of the kind of the type
 * @param {TypeValue} type
 * @returns {boolean}
 */
export function isWithinLimits(value, type) {
    const { min, max } = type;
    if (min === null && max === null) {
        return true;
    }

    const measured =
        typeof value === "string"
            ? codePointLength(value)
            : unwrapFloat(/** @type {NumberValue} */ (value));
    return (
        (min === null || measured >= unwrapFloat(min)) &&
        (max === null || measured <= unwrapFloat(max))
    );
}

/**
 * @param {Value} value
 * @param {TypeValue} type A type of primitives, or `any`
 * @returns {Mismatch | undefined}
 */
function findSimpleMismatch(value, type) {
    const { kind, allowed, min, max } = type;
    if (!isOfKind(value, kind)) {
        return wrongKind(kind, value);
    }

    if (allowed !== null && !allowed.has(comparable(value))) {
        return mismatch(showValues(allowed), showValue(value));
    }

    if (isWithinLimits(value, type)) {
        return undefined;
    }
    return typeof value === "string"
        ? mismatch(
              `a string with ${describeRange(min, max)} characters`,
              `${codePointLength(value)} characters`,
          )
        : mismatch(`a number of ${describeRange(min, max)}`, showValue(value));
}

/**
 * @param {Value} value
 * @param {TypeValue} type
 * @param {TypeValue | null} self
 * @returns {Mismatch | undefined}
 */
function findUnionMismatch(value, type, self) {
    if (type.allowed?.has(comparable(value))) {
        return undefined;
    }
    for (const branch of type.alternatives) {
        if (findMismatch(value, branch, self) === undefined) {
            return undefined;
        }
    }

    const expected =
        type.alternatives.length === 0
            ? showValues(type.allowed)
            : "a value that matches one of the types";
    return mismatch(expected, showValue(value));
}

/**
 * Names the first values of a list. A type can be checked against many values that it does not
 * match, so this cannot take long.
 *
 * @param {Set<Value> | null} values
 * @returns {string}
 */
function showValues(values) {
    const names = [];
    for (const value of values ?? []) {
        if (names.length === MAX_NAMES) {
            names.push("...");
            break;
        }
        names.push(quoteLiteral(primitiveToString(value)));
    }
    return names.length === 1 ? names.join("") : `one of ${names.join(", ")}`;
}

/**
 * @param {BlockValue} value
 * @returns {Mismatch | undefined}
 */
function findTypeMismatch(value) {
    try {
        toType(value);
        return undefined;
    } catch (error) {
        if (error instanceof InvalidType) {
            return error.mismatch;
        }
        throw error;
    }
}

/**
 * @param {Value[]} array
 * @param {TypeValue} type
 * @param {TypeValue | null} self
 * @returns {Mismatch | undefined}
 */
function findItemMismatch(array, type, self) {
    const { items, contents } = type;
    const min = type.min !== null && unwrapFloat(type.min) > items.length ? type.min : items.length;
    const max = contents === null ? items.length : type.max;
    const { length } = array;
    if (length < unwrapFloat(min) || (max !== null && length > unwrapFloat(max))) {
        return mismatch(`an array with ${describeRange(min, max)} items`, `${length} items`);
    }

    for (const [index, item] of array.entries()) {
        const itemType = items[index] ?? contents;
        const found = itemType === null ? undefined : findMismatch(item, itemType, self);
        if (found !== undefined) {
            return within(found, index);
        }
    }

    if (type.get("unique") === true) {
        const seen = new Set();
        for (const [index, item] of array.entries()) {
            const key = comparable(item);
            // Arrays and blocks are never equal, not even the same one used twice.
            if (key !== null && typeof key === "object") {
                continue;
            }
            if (seen.has(key)) {
                return mismatch("a value that is not in the array yet", showValue(item), index);
            }
            seen.add(key);
        }
    }
    return undefined;
}

/**
 * @param {BlockValue} block
 * @param {TypeValue} type
 * @returns {Mismatch | undefined}
 */
function findKeyMismatch(block, type) {
    const { listed, patterns, contents, min, max } = type;
    for (const name of type.required) {
        if (!block.has(name)) {
            return mismatch("a value", "nothing", name);
        }
    }

    const { size } = block;
    if ((min !== null && size < unwrapFloat(min)) || (max !== null && size > unwrapFloat(max))) {
        return mismatch(`a block with ${describeRange(min, max)} keys`, `${size} keys`);
    }

    const isStrict = type.get("strict") === true;
    for (const [name, value] of block) {
        const keyType = listed.get(name);
        if (keyType !== undefined) {
            const found = findMismatch(value, keyType, type);
            if (found !== undefined) {
                return within(found, name);
            }
            continue;
        }

        let isDescribed = false;
        for (const pattern of patterns) {
            const parts = /** @type {(string | TypeValue)[]} */ (pattern.get("key"));
            if (matchesPattern(name, parts)) {
                isDescribed = true;
                const patternType = /** @type {TypeValue} */ (pattern.get("type"));
                const found = findMismatch(value, patternType, type);
                if (found !== undefined) {
                    return within(found, name);
                }
            }
        }

        if (!isDescribed && contents !== null) {
            const found = findMismatch(value, contents, type);
            if (found !== undefined) {
                return within(found, name);
            }
        } else if (!isDescribed && isStrict) {
            return mismatch("nothing", "a key that the type does not describe", name);
        }
    }
    return undefined;
}

/**
 * Whether a key matches a pattern, by trying every way to split it between the parts.
 *
 * @param {string} name
 * @param {(string | TypeValue)[]} parts
 * @returns {boolean}
 */
function matchesPattern(name, parts) {
    const chars = Array.from(name);
    /** @type {Set<number>} Combinations of part and position already tried */
    const failed = new Set();
    /**
     * @param {number} index Part to match next
     * @param {number} position Character it starts at
     * @returns {boolean}
     */
    const matchFrom = (index, position) => {
        const part = parts[index];
        if (part === undefined) {
            return position === chars.length;
        }

        if (typeof part === "string") {
            const text = Array.from(part);
            return (
                text.every((char, offset) => chars[position + offset] === char) &&
                matchFrom(index + 1, position + text.length)
            );
        }

        const attempt = index * (chars.length + 1) + position;
        if (failed.has(attempt)) {
            return false;
        }

        // The last part has to match everything that is left.
        const isLast = index === parts.length - 1;
        for (let end = isLast ? chars.length : position; end <= chars.length; end += 1) {
            if (
                matchesText(chars.slice(position, end).join(""), part) &&
                matchFrom(index + 1, end)
            ) {
                return true;
            }
        }
        failed.add(attempt);
        return false;
    };

    return matchFrom(0, 0);
}

/**
 * @param {string} text
 * @param {TypeValue} type A type that only matches strings
 * @returns {boolean}
 */
function matchesText(text, type) {
    switch (type.kind) {
        case "literal":
            return text === type.literal;
        case "union":
            return type.branches.some((branch) => matchesText(text, branch));
        default:
            return (type.allowed === null || type.allowed.has(text)) && isWithinLimits(text, type);
    }
}

/**
 * @param {NumberValue | null} min
 * @param {NumberValue | null} max
 * @returns {string}
 */
function describeRange(min, max) {
    const low = min === null ? "" : primitiveToString(min);
    const high = max === null ? "" : primitiveToString(max);
    if (min === null) {
        return `at most ${high}`;
    }
    if (max === null) {
        return `at least ${low}`;
    }
    return low === high ? `exactly ${low}` : `${low} to ${high}`;
}
