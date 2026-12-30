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
    MarkedValue,
    codePointLength,
    comparable,
    constrainedEqual,
    hasMarks,
    isSensitive,
    primitiveToString,
    readItem,
    typeOf,
    unwrapFloat,
    writeValue,
} from "../eval/values.js";
import { InvalidType, TypeValue, toType } from "./structure.js";

/** How many of the allowed types or values a message names. */
const MAX_NAMES = 10;

/**
 * @param {Mismatch} mismatch
 * @returns {string}
 */
export function describeMismatch({ kind, path, expected, found }) {
    // A duplicate is in an array, so the index of the item is left out.
    const text = (kind === "duplicate" ? path.slice(0, -1) : path)
        .map((part, index) =>
            typeof part === "number" ? `[${part}]` : index === 0 ? part : `.${part}`,
        )
        .join("");
    const place = text && quoteLiteral(text);

    switch (kind) {
        case "missing":
            return `Missing key ${place}${expected && ` of type ${expected}`}`;
        case "unknown":
            return `Unknown key ${place}`;
        case "duplicate":
            return `Duplicate item ${found}${place && ` in ${place}`}`;
        default:
            return `Expected ${expected}${place && ` for ${place}`}, found ${found}`;
    }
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
    checkValue(value, type, null, {
        found,
        isFirstOnly: true,
        opts: {},
        hasMarks: hasMarks(value),
        marked: undefined,
    });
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
 * @param {Mismatch["kind"]} kind
 * @param {string} expected
 * @param {string} found
 * @param {(string | number)[]} path
 * @returns {boolean} Whether to stop
 */
function fail(check, kind, expected, found, ...path) {
    check.found.push({ kind, path, expected, found });
    return check.isFirstOnly;
}

/**
 * @param {Value} value
 * @param {TypeValue} type A type that the value is not of
 * @param {Check} check
 * @returns {boolean}
 */
function failType(value, type, check) {
    return check.isBranch || fail(check, "value", writeAllowed(type), writeFound(value, check));
}

/**
 * @param {Value} value
 * @param {Check} check
 * @returns {string}
 */
function writeFound(value, { marked = value }) {
    return writeValue(marked);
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
            return !constrainedEqual(value, type.literal) && failType(value, type, check);
        case "union":
            return checkUnion(value, type, self, check);
        case "self":
            // Only a block type can give `self` a meaning, and types without one are not checked.
            return self !== null && checkValue(value, self, null, check);
        case "array":
            return Array.isArray(value)
                ? checkArray(value, type, self, check)
                : failType(value, type, check);
        case "block":
            return value instanceof BlockValue
                ? checkBlock(value, type, check)
                : failType(value, type, check);
        case "type":
            return value instanceof BlockValue
                ? checkTypeData(value, check)
                : failType(value, type, check);
        case "word":
        case "void":
            return failType(value, type, check);
        default:
            return checkSimple(value, type, check);
    }
}

/**
 * Checks a value inside another one.
 *
 * @param {Value[] | BlockValue} container
 * @param {string | number} key Key or index of the value
 * @param {Value} value
 * @param {TypeValue} type
 * @param {TypeValue | null} self
 * @param {Check} check
 * @returns {boolean}
 */
function checkInside(container, key, value, type, self, check) {
    const { found, marked } = check;
    const isMarked = check.hasMarks === true && isSensitive(container, key);
    if (isMarked || marked !== undefined) {
        check.marked = isMarked ? readItem(container, key) : new MarkedValue(value);
    }
    const { length } = found;
    const isDone = checkValue(value, type, self, check);
    if (check.marked !== marked) {
        check.marked = marked;
    }
    for (let index = length; index < found.length; index += 1) {
        found[index]?.path.unshift(key);
    }
    return isDone;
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
        return failType(value, type, check);
    }

    if (allowed !== null && !allowed.has(comparable(value))) {
        // The values are read from the type, because the set has whole floats as integers.
        const expected = /** @type {Value[]} */ (type.get("values"));
        return (
            check.isBranch || fail(check, "value", writeAllowed(expected), writeFound(value, check))
        );
    }

    if (isWithinLimits(value, type)) {
        return false;
    }
    const { min, max } = type;
    if (typeof value === "string") {
        const expected = describeCount(min, max, "character");
        return fail(check, "value", expected, `${codePointLength(value)}`);
    }

    const low = min === null ? null : primitiveToString(min);
    const high = max === null ? null : primitiveToString(max);
    let expected = `a number from ${low} to ${high}`;
    if (low === null) {
        expected = `a number of at most ${high}`;
    } else if (high === null) {
        expected = `a number of at least ${low}`;
    } else if (low === high) {
        expected = writeValue(min);
    }
    return fail(check, "value", expected, writeFound(value, check));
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
        const attempt = { ...check, found: [], isFirstOnly: true, isBranch: true };
        if (alternatives.some((branch) => !checkValue(value, branch, self, attempt))) {
            return false;
        }
    }

    if (check.isBranch) {
        return true;
    }

    // Naming the types would not help if the value is of the kind of one of them.
    const expected = hasKindOf(type, value)
        ? "a value that matches one of the types"
        : writeAllowed(type);
    return fail(check, "value", expected, writeFound(value, check));
}

/**
 * Whether a union has a branch, other than a literal, that takes values of the kind of this one.
 *
 * @param {TypeValue} type A union
 * @param {Value} value
 * @returns {boolean}
 */
function hasKindOf(type, value) {
    return type.alternatives.some((branch) => {
        switch (branch.kind) {
            case "union":
                return hasKindOf(branch, value);
            case "type":
            case "self":
                return value instanceof BlockValue;
            default:
                return isOfKind(value, branch.kind);
        }
    });
}

/**
 * @param {TypeValue | Value[]} allowed
 * @yields {string} The name of each type or value, as bconf writes it
 * @returns {Generator<string>}
 */
function* namesOf(allowed) {
    if (!(allowed instanceof TypeValue)) {
        for (const value of allowed) {
            yield writeValue(value);
        }
    } else if (allowed.kind === "union") {
        for (const branch of allowed.branches) {
            yield* namesOf(branch);
        }
    } else {
        yield allowed.kind === "literal" ? writeValue(allowed.literal) : quoteLiteral(allowed.kind);
    }
}

/**
 * Writes a type, or the values that are allowed, such as `"a" | int`. Only the first names are
 * written. A type can be checked against many values that it does not match, so this cannot take
 * long, however long the list is.
 *
 * @param {TypeValue | Value[]} allowed
 * @returns {string}
 */
export function writeAllowed(allowed) {
    /** @type {Set<string>} */
    const names = new Set();
    let count = 0;
    for (const name of namesOf(allowed)) {
        if (count === MAX_NAMES) {
            names.add("`...`");
            break;
        }
        names.add(name);
        count += 1;
    }
    if (count === 0) {
        return "nothing";
    }
    return `\`${Array.from(names, (name) => name.slice(1, -1)).join(" | ")}\``;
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
        check.found.push(error.mismatch);
        return check.isFirstOnly;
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
        fail(check, "value", describeCount(min, max, "item"), `${length}`)
    ) {
        return true;
    }

    for (const [index, item] of array.entries()) {
        // An item can be further along than it seems if others are missing.
        const listed = items[index];
        const itemType = listed === undefined ? contents : isWhole ? listed : null;
        if (itemType !== null && checkInside(array, index, item, itemType, self, check)) {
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
                fail(
                    check,
                    "duplicate",
                    "nothing",
                    writeValue(readItem(array, index) ?? item),
                    index,
                )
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
            // Every required key is listed, so it has a type.
            const required = block.has(name) ? undefined : listed.get(name);
            if (
                required &&
                (check.isBranch || fail(check, "missing", writeAllowed(required), "nothing", name))
            ) {
                return true;
            }
        }
    }

    const { size } = block;
    if (
        ((isWhole && min !== null && size < unwrapFloat(min)) ||
            (max !== null && size > unwrapFloat(max))) &&
        fail(check, "value", describeCount(min, max, "key"), `${size}`)
    ) {
        return true;
    }

    const isStrict = type.get("strict") === true;
    for (const [name, value] of block) {
        // Most keys are listed, so they do not go through `findKeyTypes`, which makes an array.
        const listedType = listed.get(name);
        if (listedType !== undefined) {
            if (checkInside(block, name, value, listedType, type, check)) {
                return true;
            }
            continue;
        }

        const keyTypes = findKeyTypes(type, name);
        for (const keyType of keyTypes) {
            if (checkInside(block, name, value, keyType, type, check)) {
                return true;
            }
        }
        if (
            isStrict &&
            keyTypes.length === 0 &&
            fail(check, "unknown", "nothing", writeValue(value), name)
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
 * Writes the limits of a length, such as `1 to 3 items`.
 *
 * @param {NumberValue | null} min
 * @param {NumberValue | null} max
 * @param {string} noun What is counted
 * @returns {string}
 */
function describeCount(min, max, noun) {
    const low = min === null ? "0" : primitiveToString(min);
    if (max === null) {
        return `at least ${low} ${noun}${low === "1" ? "" : "s"}`;
    }

    const high = primitiveToString(max);
    const count = `${high} ${noun}${high === "1" ? "" : "s"}`;
    if (low === high) {
        return count;
    }
    return low === "0" ? `at most ${count}` : `${low} to ${count}`;
}
