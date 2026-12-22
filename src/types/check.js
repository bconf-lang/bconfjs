/**
 * @import {
 *   FunctionContext,
 *   Value
 * } from "../eval/index.d.ts"
 * @import {NumberValue} from "../eval/internal.d.ts"
 * @import {Mismatch} from "./internal.d.ts"
 */

// Checks values against types.

import { quoteLiteral } from "../diagnostics/utils.js";
import {
    BlockValue,
    codePointLength,
    constrainedEqual,
    primitiveToString,
    showValue,
    unwrapFloat,
} from "../eval/values.js";
import {
    blockDetail,
    blocksDetail,
    describeKind,
    isOfKind,
    isWithinLimits,
    kindOf,
    limitsOf,
    optionalKeys,
    valuesOf,
} from "./data.js";

/**
 * Fails if a block does not match a type.
 *
 * @param {BlockValue} block
 * @param {BlockValue} type
 * @param {boolean} strict Whether blocks can only have the keys their type describes
 * @param {FunctionContext} ctx
 * @returns {void}
 */
export function checkBlock(block, type, strict, ctx) {
    const problem = findMismatch(block, type, null, strict);
    if (problem === undefined) {
        return;
    }

    const { path, expected, found } = problem;
    const text = path
        .map((part, index) =>
            typeof part === "number" ? `[${part}]` : index === 0 ? part : `.${part}`,
        )
        .join("");
    const place = path.length === 0 ? "" : ` at ${quoteLiteral(text)}`;
    ctx.fail(`Expected ${expected}${place} but found ${found}`, { code: "eval.schema-mismatch" });
}

/**
 * @param {Value} value
 * @param {BlockValue} type
 * @param {BlockValue | null} self The nearest block type around `type`
 * @param {boolean} strict
 * @returns {Mismatch | undefined}
 */
function findMismatch(value, type, self, strict) {
    const kind = kindOf(type);
    switch (kind) {
        case "any": {
            const types = /** @type {BlockValue[] | null} */ (valuesOf(type));
            return types === null ||
                types.some((item) => findMismatch(value, item, self, strict) === undefined)
                ? undefined
                : mismatch("a value that matches one of the types", showValue(value));
        }
        case "self":
            return self === null ? undefined : findMismatch(value, self, self, strict);
        case "array":
            return Array.isArray(value)
                ? findItemMismatch(value, type, self, strict)
                : mismatch(describeKind(kind), showValue(value));
        case "block":
            return value instanceof BlockValue
                ? findKeyMismatch(value, type, strict)
                : mismatch(describeKind(kind), showValue(value));
        default:
            return findScalarMismatch(value, type);
    }
}

/**
 * @param {string} expected
 * @param {string} found
 * @returns {Mismatch}
 */
function mismatch(expected, found) {
    return { path: [], expected, found };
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
 * @param {BlockValue} type
 * @returns {Mismatch | undefined}
 */
function findScalarMismatch(value, type) {
    const kind = kindOf(type);
    if (!isOfKind(value, kind)) {
        return mismatch(describeKind(kind), showValue(value));
    }

    const values = valuesOf(type);
    if (values !== null && !values.some((allowed) => constrainedEqual(allowed, value))) {
        const names = values.map((allowed) => quoteLiteral(primitiveToString(allowed)));
        return mismatch(`one of ${names.join(", ")}`, showValue(value));
    }

    if (isWithinLimits(value, type)) {
        return undefined;
    }

    const { min, max } = limitsOf(type);
    return typeof value === "string"
        ? mismatch(describeLimits(min, max, "characters"), `${codePointLength(value)} characters`)
        : mismatch(describeLimits(min, max, null), showValue(value));
}

/**
 * @param {Value[]} array
 * @param {BlockValue} type
 * @param {BlockValue | null} self
 * @param {boolean} strict
 * @returns {Mismatch | undefined}
 */
function findItemMismatch(array, type, self, strict) {
    const { length } = array;
    const items = blocksDetail(type, "items");
    const rest = blockDetail(type, "rest");
    const limits = limitsOf(type);
    const min =
        limits.min !== null && unwrapFloat(limits.min) > items.length ? limits.min : items.length;
    const max = kindOf(rest) === "void" ? items.length : limits.max;
    if (length < unwrapFloat(min) || (max !== null && length > unwrapFloat(max))) {
        return mismatch(describeLimits(min, max, "items"), `${length} items`);
    }

    for (const [index, item] of array.entries()) {
        const found = findMismatch(item, items[index] ?? rest, self, strict);
        if (found !== undefined) {
            return within(found, index);
        }
    }
    return undefined;
}

/**
 * @param {BlockValue} block
 * @param {BlockValue} type
 * @param {boolean} strict
 * @returns {Mismatch | undefined}
 */
function findKeyMismatch(block, type, strict) {
    const keys = /** @type {Map<string, BlockValue>} */ (blockDetail(type, "keys"));
    for (const [name, keyType] of keys) {
        const entry = block.get(name);
        if (entry !== undefined) {
            const found = findMismatch(entry, keyType, type, strict);
            if (found !== undefined) {
                return within(found, name);
            }
        } else if (!optionalKeys(type).includes(name)) {
            return within(mismatch("a value", "nothing"), name);
        }
    }

    const patterns = blocksDetail(type, "patterns");
    if (patterns.length === 0 && (!strict || keys.size === 0)) {
        return undefined;
    }

    for (const [name, entry] of block) {
        if (keys.has(name)) {
            continue;
        }

        let isDescribed = false;
        for (const pattern of patterns) {
            if (!matchesPattern(name, /** @type {Value[]} */ (pattern.get("key")))) {
                continue;
            }

            isDescribed = true;
            const found = findMismatch(entry, blockDetail(pattern, "type"), type, strict);
            if (found !== undefined) {
                return within(found, name);
            }
        }

        if (strict && !isDescribed) {
            return within(
                mismatch("no key that the type does not describe", `key ${quoteLiteral(name)}`),
                name,
            );
        }
    }
    return undefined;
}

/**
 * Whether a key matches a pattern, by trying every way to split it between the parts.
 *
 * @param {string} name
 * @param {Value[]} parts Texts and string types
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
            const text = chars.slice(position, end).join("");
            if (
                findScalarMismatch(text, /** @type {BlockValue} */ (part)) === undefined &&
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
 * @param {NumberValue | null} min
 * @param {NumberValue | null} max
 * @param {"items" | "characters" | null} unit `null` for the limits of a number
 * @returns {string}
 */
function describeLimits(min, max, unit) {
    const low = min === null ? "" : primitiveToString(min);
    const high = max === null ? "" : primitiveToString(max);
    const isExact = min !== null && max !== null && unwrapFloat(min) === unwrapFloat(max);
    const isNumber = unit === null;
    let range;
    if (isExact) {
        range = isNumber ? `equal to ${low}` : low;
    } else if (min === null || max === null) {
        range = `${isNumber ? "of " : ""}at ${min === null ? `most ${high}` : `least ${low}`}`;
    } else {
        range = `${isNumber ? "from " : ""}${low} to ${high}`;
    }
    return isNumber
        ? `a number ${range}`
        : `${unit === "items" ? "an array" : "a string"} with ${range} ${unit}`;
}
