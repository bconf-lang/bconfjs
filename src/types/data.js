/**
 * @import {NumberValue} from "../eval/internal.d.ts"
 * @import {
 *   FunctionContext,
 *   Value
 * } from "../eval/types.d.ts"
 * @import {
 *   Shape,
 *   TypeKind,
 *   TypePosition
 * } from "./internal.d.ts"
 */

// A type is a block with a `kind` and the details of that kind. This file has the built-in types,
// and turns blocks into types by adding defaults and checking every detail.

import { quoteLiteral } from "../diagnostics/utils.js";
import {
    BlockValue,
    codePointLength,
    compareCodePoints,
    describeValue,
    freeze,
    own,
    primitiveToString,
    showValue,
    typeOf,
    unwrapFloat,
} from "../eval/values.js";

/** @type {Value[]} */
const EMPTY_ARRAY = freeze([]);

/** A complete type. It is frozen, so it stays that way; a copy of it is a normal block. */
class TypeValue extends BlockValue {}

/** @type {WeakMap<object, Map<string | number, { start: number }>>} */
const entryNodes = new WeakMap();

/**
 * @param {TypeKind} kind
 * @param {Record<string, Value>} [details] Its details with their defaults
 * @returns {BlockValue}
 */
function builtinType(kind, details = {}) {
    return freeze(new TypeValue([["kind", kind], ...Object.entries(details)]));
}

const LIMITS_AND_VALUES = { min: null, max: null, values: null };
const ANY = builtinType("any", { values: null });
const FUNCTION_DETAILS = { name: null, desc: null, params: EMPTY_ARRAY, rest: null, returns: ANY };

export const VOID = builtinType("void");

/** @type {Map<string, BlockValue>} */
export const BUILTIN_TYPES = new Map(
    [
        ANY,
        VOID,
        builtinType("string", LIMITS_AND_VALUES),
        builtinType("number", LIMITS_AND_VALUES),
        builtinType("int", LIMITS_AND_VALUES),
        builtinType("float", LIMITS_AND_VALUES),
        builtinType("boolean", { values: null }),
        builtinType("null"),
        builtinType("self"),
        builtinType("word"),
        builtinType("array", { min: null, max: null, items: EMPTY_ARRAY, rest: ANY }),
        builtinType("block", {
            keys: freeze(new BlockValue()),
            optional: EMPTY_ARRAY,
            patterns: EMPTY_ARRAY,
        }),
        builtinType("modifier", FUNCTION_DETAILS),
        builtinType("directive", { ...FUNCTION_DETAILS, discardable: false }),
    ].map((type) => [kindOf(type), type]),
);

/** The parameter that takes the rest of the arguments. @type {Shape} */
export const REST_PARAM = {
    defaults: freeze(
        new BlockValue([
            ["name", null],
            ["desc", null],
            ["type", ANY],
        ]),
    ),
    expected: "Expected `name`, `desc`, `type` in a parameter",
};

/** @type {Shape} */
export const PARAM = {
    defaults: freeze(new BlockValue([...REST_PARAM.defaults, ["optional", false]])),
    expected: "Expected `name`, `desc`, `type` or `optional` in a parameter",
};

/** How the kinds of values are named in messages. */
const KIND_NAMES = new Map([
    ["string", "a string"],
    ["number", "a number"],
    ["int", "an integer"],
    ["float", "a float"],
    ["boolean", "a boolean"],
    ["null", "null"],
    ["array", "an array"],
    ["block", "a block"],
]);

/** What a type at each position has to describe. */
const POSITION_NAMES = {
    type: "a type",
    value: "a type that describes a value",
    rest: "a type that describes a value, or `void`",
    param: "a type that describes a value, or `word`",
    returns: "a type that describes a value, or `void`",
};

/**
 * @param {BlockValue} type
 * @returns {TypeKind}
 */
export function kindOf(type) {
    return /** @type {TypeKind} */ (type.get("kind"));
}

/**
 * @param {string} kind
 * @returns {string}
 */
export function describeKind(kind) {
    return KIND_NAMES.get(kind) ?? `a type of the kind ${quoteLiteral(kind)}`;
}

/**
 * @param {TypeKind} kind
 * @returns {Shape}
 */
export function shapeOf(kind) {
    return {
        defaults: /** @type {BlockValue} */ (BUILTIN_TYPES.get(kind)),
        expected: `Expected a detail of the type ${quoteLiteral(kind)}`,
    };
}

/**
 * Reads a detail that is a block, such as `keys`.
 *
 * @param {BlockValue} type
 * @param {string} name
 * @returns {BlockValue}
 */
export function blockDetail(type, name) {
    return /** @type {BlockValue} */ (type.get(name));
}

/**
 * Reads a detail that is a list of blocks, such as `items`.
 *
 * @param {BlockValue} type
 * @param {string} name
 * @returns {BlockValue[]}
 */
export function blocksDetail(type, name) {
    return /** @type {BlockValue[]} */ (type.get(name));
}

/**
 * @param {BlockValue} type
 * @returns {Value[] | null} The allowed values, or `null` if the type has no list of them
 */
export function valuesOf(type) {
    return /** @type {Value[] | null | undefined} */ (type.get("values")) ?? null;
}

/**
 * @param {BlockValue} type
 * @returns {{ min: NumberValue | null; max: NumberValue | null }}
 */
export function limitsOf(type) {
    return {
        min: /** @type {NumberValue | undefined} */ (type.get("min")) ?? null,
        max: /** @type {NumberValue | undefined} */ (type.get("max")) ?? null,
    };
}

/**
 * @param {TypeKind} kind
 * @returns {boolean}
 */
export function isScalar(kind) {
    return kind === "string" || kind === "boolean" || isNumeric(kind);
}

/**
 * @param {TypeKind} kind
 * @returns {boolean}
 */
export function isNumeric(kind) {
    return kind === "number" || kind === "int" || kind === "float";
}

/**
 * @param {TypeKind} kind
 * @returns {boolean}
 */
export function isFunction(kind) {
    return kind === "modifier" || kind === "directive";
}

/**
 * @param {Value} value
 * @param {string} kind
 * @returns {boolean}
 */
export function isOfKind(value, kind) {
    const actual = typeOf(value);
    return actual === kind || (kind === "number" && (actual === "int" || actual === "float"));
}

/**
 * Whether a value is within the `min` and `max` of a type. They limit the length of a string.
 *
 * @param {Value} value A value of the kind of the type
 * @param {BlockValue} type
 * @returns {boolean}
 */
export function isWithinLimits(value, type) {
    const { min, max } = limitsOf(type);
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
 * @param {FunctionContext} ctx
 * @param {string} reason
 * @param {{ start: number }} [at]
 * @returns {never}
 */
export function invalidType(ctx, reason, at = ctx.node) {
    return ctx.fail(reason, { code: "eval.invalid-type", at });
}

/**
 * Remembers where the entries of a container were written, for the errors in them.
 *
 * @param {BlockValue | Value[]} container
 * @param {Map<string | number, { start: number }>} nodes
 * @returns {void}
 */
export function setEntryNodes(container, nodes) {
    entryNodes.set(container, nodes);
}

/**
 * Turns a value into a complete, frozen type.
 *
 * @param {Value} value
 * @param {TypePosition} position
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
export function toType(value, position, ctx, at) {
    if (!(value instanceof BlockValue)) {
        return invalidType(ctx, `Expected a type but found ${describeValue(value)}`, at);
    }

    let type = value;
    if (!(value instanceof TypeValue)) {
        const kind = value.get("kind");
        if (typeof kind !== "string" || !BUILTIN_TYPES.has(kind)) {
            const found =
                kind === undefined
                    ? "missing"
                    : typeof kind === "string"
                      ? quoteLiteral(kind)
                      : describeValue(kind);
            invalidType(ctx, `Expected a type but found a block whose \`kind\` is ${found}`, at);
        }

        const shape = shapeOf(kindOf(value));
        type = new TypeValue(shape.defaults);
        complete(type, value, shape, ctx, at, (name, entry, node) =>
            toDetail(kindOf(value), name, entry, ctx, node),
        );
        checkRules(type, ctx, at);
    }

    checkPosition(type, position, ctx, at);
    return type;
}

/**
 * @param {BlockValue} type
 * @param {TypePosition} position
 * @param {FunctionContext} ctx
 * @param {{ start: number } | undefined} at
 * @returns {void}
 */
export function checkPosition(type, position, ctx, at) {
    const kind = kindOf(type);
    const allowed =
        position === "type" ||
        (kind === "word"
            ? position === "param"
            : kind === "void"
              ? position === "rest" || position === "returns"
              : !isFunction(kind));
    if (!allowed) {
        invalidType(
            ctx,
            `Expected ${POSITION_NAMES[position]} but found ${describeKind(kind)}`,
            at,
        );
    }
}

/**
 * Fills a block that has the defaults of a shape with the converted entries of another, then
 * freezes it.
 *
 * @param {BlockValue} result
 * @param {BlockValue} block
 * @param {Shape} shape
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @param {(name: string, entry: Value, at: { start: number }) => Value} convert
 * @returns {BlockValue}
 */
function complete(result, block, { defaults, expected }, ctx, at, convert) {
    const nodes = entryNodes.get(block);
    for (const [name, entry] of block) {
        const node = nodes?.get(name) ?? at;
        if (!defaults.has(name)) {
            invalidType(ctx, `${expected} but found ${quoteLiteral(name)}`, node);
        }
        result.set(name, freeze(convert(name, entry, node)));
    }
    return freeze(result);
}

/**
 * @param {TypeKind} kind
 * @param {string} name
 * @param {Value} value
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {Value}
 */
function toDetail(kind, name, value, ctx, at) {
    /**
     * @param {boolean} valid
     * @param {string} expected
     * @returns {Value}
     */
    const expect = (valid, expected) =>
        valid ? value : wrongDetail(name, expected, value, ctx, at);

    /**
     * @param {string} expected
     * @param {(item: Value, at: { start: number }) => Value} convert
     * @returns {Value[]}
     */
    const list = (expected, convert) => {
        if (!Array.isArray(value)) {
            return wrongDetail(name, expected, value, ctx, at);
        }

        const nodes = entryNodes.get(value);
        const items = own(value);
        for (const [index, item] of value.entries()) {
            items[index] = convert(item, nodes?.get(index) ?? at);
        }
        return items;
    };

    switch (name) {
        case "min":
        case "max":
            return kind === "array" || kind === "string"
                ? expect(
                      value === null || (isOfKind(value, "int") && Number(value) >= 0),
                      "null or an integer of at least 0",
                  )
                : expect(value === null || isOfKind(value, "number"), "null or a number");
        case "values":
            return value === null || kind !== "any"
                ? expect(value === null || Array.isArray(value), "null or an array")
                : list("null or an array of types", (item, node) =>
                      toType(item, "value", ctx, node),
                  );
        case "items":
            return list("an array of types", (item, node) => toType(item, "value", ctx, node));
        case "rest":
            return kind === "array"
                ? toType(value, "rest", ctx, at)
                : value === null
                  ? null
                  : toParam(value, kind, REST_PARAM, ctx, at);
        case "params":
            return list("an array of parameters", (item, node) =>
                toParam(item, kind, PARAM, ctx, node),
            );
        case "returns":
            return toType(value, kind === "directive" ? "returns" : "value", ctx, at);
        case "keys": {
            if (!(value instanceof BlockValue)) {
                return wrongDetail(name, "a block of types", value, ctx, at);
            }

            const keys = own(value);
            for (const [key, type] of value) {
                keys.set(key, toType(type, "value", ctx, at));
            }
            return keys;
        }
        case "optional": {
            if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
                return wrongDetail(name, "an array of strings", value, ctx, at);
            }

            const names = [...new Set(value)];
            names.sort(compareCodePoints);
            return names;
        }
        case "patterns":
            return list("an array of pattern keys", (item, node) => toPattern(item, ctx, node));
        case "discardable":
            return expect(typeof value === "boolean", "a boolean");
        case "name":
        case "desc":
            return expect(value === null || typeof value === "string", "null or a string");
        default:
            // Only `kind` is left.
            return value;
    }
}

/**
 * @param {string} name
 * @param {string} expected
 * @param {Value} value
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {never}
 */
function wrongDetail(name, expected, value, ctx, at) {
    return invalidType(
        ctx,
        `Expected \`${name}\` to be ${expected} but found ${describeValue(value)}`,
        at,
    );
}

/**
 * @param {Value} value
 * @param {TypeKind} kind Kind of the function
 * @param {Shape} shape
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function toParam(value, kind, shape, ctx, at) {
    if (!(value instanceof BlockValue)) {
        return invalidType(ctx, `Expected a parameter block but found ${describeValue(value)}`, at);
    }

    return complete(new BlockValue(shape.defaults), value, shape, ctx, at, (name, entry, node) => {
        switch (name) {
            case "type":
                return toType(entry, kind === "directive" ? "param" : "value", ctx, node);
            case "optional":
                return typeof entry === "boolean"
                    ? entry
                    : wrongDetail(name, "a boolean", entry, ctx, node);
            default:
                return entry === null || typeof entry === "string"
                    ? entry
                    : wrongDetail(name, "null or a string", entry, ctx, node);
        }
    });
}

/**
 * @param {Value} value
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function toPattern(value, ctx, at) {
    const pattern = value instanceof BlockValue ? value : new BlockValue();
    const key = pattern.get("key");
    const type = pattern.get("type");
    if (pattern.size !== 2 || !Array.isArray(key) || type === undefined) {
        return invalidType(
            ctx,
            `Expected a pattern key with only \`key\` and \`type\` but found ${describeValue(value)}`,
            at,
        );
    }

    const parts = key.map((part, index) => {
        if (typeof part !== "string") {
            return toPatternPart(part, ctx, at);
        }

        if (part === "" || typeof key[index - 1] === "string") {
            invalidType(
                ctx,
                "Expected the text of a pattern key between its types, and never empty, but found other text",
                at,
            );
        }
        return part;
    });
    if (parts.every((part) => typeof part === "string")) {
        invalidType(
            ctx,
            `Expected a type in a pattern key but found ${parts.length === 0 ? "nothing" : "only text"}`,
            at,
        );
    }

    return new BlockValue([
        ["key", parts],
        ["type", toType(type, "value", ctx, at)],
    ]);
}

/**
 * @param {Value} value
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
export function toPatternPart(value, ctx, at) {
    const type = toType(value, "value", ctx, at);
    const kind = kindOf(type);
    return kind === "string"
        ? type
        : invalidType(
              ctx,
              `Expected a type of the kind \`string\` in a pattern key but found ${describeKind(kind)}`,
              at,
          );
}

/**
 * Checks the rules between the details of a type.
 *
 * @param {BlockValue} type
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {void}
 */
function checkRules(type, ctx, at) {
    const kind = kindOf(type);
    const { min, max } = limitsOf(type);
    if (min !== null && max !== null && unwrapFloat(min) > unwrapFloat(max)) {
        invalidType(
            ctx,
            `Expected \`min\` to be at most \`max\` (${primitiveToString(max)}) but found ${primitiveToString(min)}`,
            at,
        );
    }

    if (isScalar(kind)) {
        for (const value of valuesOf(type) ?? []) {
            if (!isOfKind(value, kind)) {
                invalidType(
                    ctx,
                    `Expected allowed values that are ${describeKind(kind)} but found ${describeValue(value)}`,
                    at,
                );
            }
            if (!isWithinLimits(value, type)) {
                invalidType(
                    ctx,
                    `Expected allowed values within \`min\` and \`max\` but found ${showValue(value)}`,
                    at,
                );
            }
        }
    } else if (kind === "array") {
        const { length } = blocksDetail(type, "items");
        if (max !== null && unwrapFloat(max) < length) {
            invalidType(
                ctx,
                `Expected \`max\` to be at least the number of items (${length}) but found ${primitiveToString(max)}`,
                at,
            );
        }
        if (
            min !== null &&
            unwrapFloat(min) > length &&
            kindOf(blockDetail(type, "rest")) === "void"
        ) {
            invalidType(
                ctx,
                `Expected \`min\` to be at most the number of items (${length}) but found ${primitiveToString(min)}`,
                at,
            );
        }
    } else if (kind === "block") {
        const keys = blockDetail(type, "keys");
        for (const name of optionalKeys(type)) {
            if (!keys.has(name)) {
                invalidType(
                    ctx,
                    `Expected the optional keys to have a type but found ${quoteLiteral(name)} without one`,
                    at,
                );
            }
        }
    } else if (isFunction(kind)) {
        let afterOptional = false;
        for (const param of blocksDetail(type, "params")) {
            const isOptional = param.get("optional") === true;
            if (afterOptional && !isOptional) {
                const name = param.get("name") ?? null;
                invalidType(
                    ctx,
                    `Expected the required parameters before the optional ones but found ${
                        name === null ? "a parameter" : quoteLiteral(name)
                    } after one`,
                    at,
                );
            }
            afterOptional = isOptional;
        }
    }
}

/**
 * @param {BlockValue} type A block type
 * @returns {string[]}
 */
export function optionalKeys(type) {
    return /** @type {string[]} */ (type.get("optional"));
}
