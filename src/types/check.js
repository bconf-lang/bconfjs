/**
 * @import {NumberValue} from "../eval/internal.d.ts"
 * @import {Value} from "../eval/types.d.ts"
 * @import {
 *   Check,
 *   FindMismatchesOpts,
 *   Mismatch
 * } from "./internal.d.ts"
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
import { InvalidType, TypeValue, toType } from "./structure.js";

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
 * @returns {Mismatch | undefined} `undefined` if it matches
 */
export function findMismatch(value, type) {
    /** @type {Mismatch[]} */
    const found = [];
    checkValue(value, type, null, { found, isFirstOnly: true, opts: {} });
    return found[0];
}

/**
 * Finds everything in a value that does not match a type.
 *
 * @param {Value} value
 * @param {BlockValue} type
 * @param {FindMismatchesOpts} [opts]
 * @returns {Mismatch[]}
 */
export function findMismatches(value, type, opts = {}) {
    /** @type {Mismatch[]} */
    const found = [];
    checkValue(value, toType(type), null, { found, isFirstOnly: false, opts });
    return found;
}

/**
 * @param {Check} check
 * @param {string} expected
 * @param {string} found
 * @param {(string | number)[]} path
 * @returns {boolean} Whether to stop
 */
function fail(check, expected, found, ...path) {
    check.found.push(mismatch(expected, found, ...path));
    return check.isFirstOnly;
}

/**
 * Adds what is wrong with a value to `check.found`.
 *
 * @param {Value} value
 * @param {TypeValue} type
 * @param {TypeValue | null} self The nearest block type around `type`
 * @param {Check} check
 * @returns {boolean} Whether to stop, because something is wrong and only the first mismatch is
 *   needed
 */
function checkValue(value, type, self, check) {
    if (check.opts.isUnknown?.(value)) {
        return false;
    }

    const { kind } = type;
    switch (kind) {
        case "literal":
            return (
                !constrainedEqual(value, type.literal) &&
                fail(check, quoteLiteral(primitiveToString(type.literal)), showValue(value))
            );
        case "union":
            return checkUnion(value, type, self, check);
        case "self":
            // Only a block type can give `self` a meaning, and types without one are not checked.
            return self !== null && checkValue(value, self, null, check);
        case "array":
            return Array.isArray(value)
                ? checkArray(value, type, self, check)
                : failKind(value, kind, check);
        case "block":
            return value instanceof BlockValue
                ? checkBlock(value, type, check)
                : failKind(value, kind, check);
        case "type":
            return value instanceof BlockValue
                ? checkTypeData(value, check)
                : failKind(value, kind, check);
        case "word":
        case "void":
            return fail(check, "nothing", showValue(value));
        default:
            return checkSimple(value, type, check);
    }
}

/**
 * Checks a value inside another one.
 *
 * @param {string | number} key Key or index of the value
 * @param {Value} value
 * @param {TypeValue} type
 * @param {TypeValue | null} self
 * @param {Check} check
 * @returns {boolean}
 */
function checkInside(key, value, type, self, check) {
    const { found } = check;
    const { length } = found;
    const isDone = checkValue(value, type, self, check);
    for (let index = length; index < found.length; index += 1) {
        found[index]?.path.unshift(key);
    }
    return isDone;
}

/**
 * @param {Value} value
 * @param {string} kind
 * @param {Check} check
 * @returns {boolean}
 */
function failKind(value, kind, check) {
    return fail(check, KIND_NAMES.get(kind) ?? kind, showValue(value));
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
 * @param {Check} check
 * @returns {boolean}
 */
function checkSimple(value, type, check) {
    const { kind, allowed } = type;
    if (!isOfKind(value, kind)) {
        return failKind(value, kind, check);
    }

    if (allowed !== null && !allowed.has(comparable(value))) {
        return fail(check, showValues(allowed), showValue(value));
    }

    if (isWithinLimits(value, type)) {
        return false;
    }
    const { min, max } = type;
    return typeof value === "string"
        ? fail(
              check,
              `a string with ${describeRange(min, max)} characters`,
              `${codePointLength(value)} characters`,
          )
        : fail(check, `a number of ${describeRange(min, max)}`, showValue(value));
}

/**
 * @param {Value} value
 * @param {TypeValue} type
 * @param {TypeValue | null} self
 * @param {Check} check
 * @returns {boolean}
 */
function checkUnion(value, type, self, check) {
    if (type.allowed?.has(comparable(value))) {
        return false;
    }

    const { alternatives } = type;
    if (alternatives.length > 0) {
        const attempt = { ...check, found: [], isFirstOnly: true };
        if (alternatives.some((branch) => !checkValue(value, branch, self, attempt))) {
            return false;
        }
    }

    const expected =
        alternatives.length === 0
            ? showValues(type.allowed)
            : "a value that matches one of the types";
    return fail(check, expected, showValue(value));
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
 * @param {Check} check
 * @returns {boolean}
 */
function checkTypeData(value, check) {
    if (!isKnown(value, check.opts)) {
        return false;
    }

    try {
        toType(value);
        return false;
    } catch (error) {
        if (!(error instanceof InvalidType)) {
            throw error;
        }
        const { path, expected, found } = error.mismatch;
        return fail(check, expected, found, ...path);
    }
}

/**
 * Whether everything in a value is known.
 *
 * @param {Value} value
 * @param {FindMismatchesOpts} opts
 * @returns {boolean}
 */
function isKnown(value, opts) {
    const { isUnknown, isPartial } = opts;
    if ((isUnknown === undefined && isPartial === undefined) || value instanceof TypeValue) {
        return true;
    }
    if (isUnknown?.(value)) {
        return false;
    }
    if (!Array.isArray(value) && !(value instanceof BlockValue)) {
        return true;
    }
    return !isPartial?.(value) && Array.from(value.values()).every((item) => isKnown(item, opts));
}

/**
 * @param {Value[]} array
 * @param {TypeValue} type
 * @param {TypeValue | null} self
 * @param {Check} check
 * @returns {boolean}
 */
function checkArray(array, type, self, check) {
    const { items, contents } = type;
    const { isUnknown, isPartial } = check.opts;
    const isWhole = !isPartial?.(array);
    const min = type.min !== null && unwrapFloat(type.min) > items.length ? type.min : items.length;
    const max = contents === null ? items.length : type.max;
    const { length } = array;
    if (
        ((isWhole && length < unwrapFloat(min)) || (max !== null && length > unwrapFloat(max))) &&
        fail(check, `an array with ${describeRange(min, max)} items`, `${length} items`)
    ) {
        return true;
    }

    for (const [index, item] of array.entries()) {
        // An item can be further along than it seems if others are missing.
        const listed = items[index];
        const itemType = listed === undefined ? contents : isWhole ? listed : null;
        if (itemType !== null && checkInside(index, item, itemType, self, check)) {
            return true;
        }
    }

    if (type.get("unique") === true) {
        const seen = new Set();
        for (const [index, item] of array.entries()) {
            const key = comparable(item);
            // Arrays and blocks are never equal, not even the same one used twice.
            if ((key !== null && typeof key === "object") || isUnknown?.(item)) {
                continue;
            }
            if (
                seen.has(key) &&
                fail(check, "a value that is not in the array yet", showValue(item), index)
            ) {
                return true;
            }
            seen.add(key);
        }
    }
    return false;
}

/**
 * @param {BlockValue} block
 * @param {TypeValue} type
 * @param {Check} check
 * @returns {boolean}
 */
function checkBlock(block, type, check) {
    const { listed, min, max } = type;
    const isWhole = !check.opts.isPartial?.(block);
    if (isWhole) {
        for (const name of type.required) {
            if (!block.has(name) && fail(check, "a value", "nothing", name)) {
                return true;
            }
        }
    }

    const { size } = block;
    if (
        ((isWhole && min !== null && size < unwrapFloat(min)) ||
            (max !== null && size > unwrapFloat(max))) &&
        fail(check, `a block with ${describeRange(min, max)} keys`, `${size} keys`)
    ) {
        return true;
    }

    const isStrict = type.get("strict") === true;
    for (const [name, value] of block) {
        // Most keys are listed, so they do not go through `findKeyTypes`, which makes an array.
        const listedType = listed.get(name);
        if (listedType !== undefined) {
            if (checkInside(name, value, listedType, type, check)) {
                return true;
            }
            continue;
        }

        const keyTypes = findKeyTypes(type, name);
        for (const keyType of keyTypes) {
            if (checkInside(name, value, keyType, type, check)) {
                return true;
            }
        }
        if (
            isStrict &&
            keyTypes.length === 0 &&
            fail(check, "nothing", "a key that the type does not describe", name)
        ) {
            return true;
        }
    }
    return false;
}

/**
 * Finds the types that a block type has for the value of a key. It has to match all of them.
 *
 * @param {BlockValue} type
 * @param {string} name
 * @returns {TypeValue[]} Empty if the type does not describe the key
 */
export function findKeyTypes(type, name) {
    const { listed, patterns, contents } = toType(type);
    const listedType = listed.get(name);
    if (listedType !== undefined) {
        return [listedType];
    }

    /** @type {TypeValue[] | undefined} */
    let matching;
    for (const pattern of patterns) {
        const parts = /** @type {(string | TypeValue)[]} */ (pattern.get("key"));
        if (matchesPattern(name, parts)) {
            const patternType = /** @type {TypeValue} */ (pattern.get("type"));
            matching = matching === undefined ? [patternType] : [...matching, patternType];
        }
    }
    return matching ?? (contents === null ? [] : [contents]);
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
    /** @type {Set<number> | undefined} Combinations of part and position already tried */
    let failed;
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
        if (failed?.has(attempt)) {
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
        failed ??= new Set();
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
