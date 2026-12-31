/**
 * @import {
 *   Arguments,
 *   ArgumentType,
 *   ArgumentTypes,
 *   NumberValue
 * } from "./internal.d.ts"
 * @import {
 *   FunctionContext,
 *   MaybePromise,
 *   ModifierFn,
 *   Value,
 *   ValueInput
 * } from "./types.d.ts"
 */

// Every export is a built-in modifier, with the name it has in bconf.

import { quoteLiteral } from "../diagnostics/utils.js";
import { literalType, readFloat, readInteger, toInteger } from "../lexer/literals.js";
import { argumentAt, expectCount, invalidArgument, wrongType } from "./arguments.js";
import {
    BlockValue,
    FloatValue,
    codePointLength,
    compareCodePoints,
    constrainedEqual,
    freeze,
    primitiveToString,
    readItem,
    shownText,
    unwrapFloat,
    writeValue,
} from "./values.js";

// `trim()` in JavaScript keeps U+0085 and removes U+FEFF, which is not what `White_Space` says.
const LEADING_SPACE = /^\p{White_Space}+/u;

// The lookbehind only lets a match start where the spaces do. Without it, a long run of spaces
// before other text takes quadratic time.
const TRAILING_SPACE = /(?<!\p{White_Space})\p{White_Space}+$/u;

/**
 * @param {Value} value
 * @returns {value is NumberValue}
 */
function isNumber(value) {
    return typeof value === "number" || typeof value === "bigint" || value instanceof FloatValue;
}

/**
 * @param {Value} value
 * @param {ArgumentType} type
 * @returns {boolean}
 */
function hasType(value, type) {
    switch (type) {
        case "any":
            return true;
        case "number":
            return isNumber(value);
        case "block":
            return value instanceof BlockValue;
        case "list":
            return typeof value === "string" || Array.isArray(value);
        default:
            return typeof value === type;
    }
}

/**
 * Creates a modifier that has one argument for each type.
 *
 * @template {ArgumentType[]} const T
 * @param {T} types
 * @param {(args: Arguments<T>, ctx: FunctionContext) => MaybePromise<ValueInput>} run
 * @param {{ min?: number; max?: number }} [count] How many arguments it accepts. More than there
 *   are types have the last type
 * @returns {ModifierFn}
 */
// @__NO_SIDE_EFFECTS__ -- lets bundlers drop the built-ins that are not used
function modifier(types, run, { min = types.length, max = types.length } = {}) {
    return (args, ctx) => {
        expectCount(ctx, args, min, max);
        for (const [index, value] of args.entries()) {
            const type = /** @type {ArgumentType} */ (types[index] ?? types.at(-1));
            if (!hasType(value, type)) {
                const expected = type === "list" ? "`string | array`" : `\`${type}\``;
                wrongType(ctx, index, expected, writeValue(readItem(args, index)));
            }
        }
        return run(/** @type {Arguments<T>} */ (args), ctx);
    };
}

/**
 * Creates a modifier that has one or more arguments of one type.
 *
 * @template {ArgumentType} T
 * @param {T} type
 * @param {(args: ArgumentTypes[T][], ctx: FunctionContext) => ValueInput} run
 * @returns {ModifierFn}
 */
// @__NO_SIDE_EFFECTS__
function variadic(type, run) {
    return modifier([type], run, { max: Infinity });
}

/**
 * Creates a modifier that converts its argument.
 *
 * @param {string} target
 * @param {(value: Value) => Value | undefined} convert Returns `undefined` if it cannot be
 *   converted
 * @returns {ModifierFn}
 */
// @__NO_SIDE_EFFECTS__
function conversion(target, convert) {
    return modifier(["any"], (args, ctx) => {
        return (
            convert(args[0]) ??
            invalidArgument(
                ctx,
                `Cannot convert ${writeValue(readItem(args, 0))} to \`${target}\``,
                argumentAt(ctx, 0),
            )
        );
    });
}

/**
 * @param {Value} value
 * @returns {NumberValue | undefined} `undefined` if it cannot be converted
 */
function toNumber(value) {
    if (typeof value === "string") {
        return literalType(value) === "Integer" ? readInteger(value) : parseFloatText(value);
    }

    if (typeof value === "boolean") {
        return value ? 1 : 0;
    }

    return isNumber(value) ? value : undefined;
}

/**
 * @param {string} text
 * @returns {FloatValue | undefined} `undefined` if it is not a number or is out of range
 */
function parseFloatText(text) {
    const type = literalType(text);
    const value = type === "Integer" || type === "Float" ? readFloat(text) : undefined;
    return value === undefined ? undefined : new FloatValue(value);
}

/**
 * @param {Value} value
 * @returns {Value | undefined}
 */
function toInt(value) {
    if (value instanceof FloatValue) {
        return toInteger(Math.trunc(value.value));
    }

    // Strings in float syntax are not truncated.
    const number = toNumber(value);
    return number === undefined || number instanceof FloatValue ? undefined : number;
}

/**
 * @param {Value} value
 * @returns {boolean | undefined}
 */
function toBoolean(value) {
    if (typeof value === "string") {
        return value === "true" ? true : value === "false" ? false : undefined;
    }

    return primitiveToString(value) === undefined ? undefined : Boolean(unwrapFloat(value));
}

/**
 * @param {NumberValue} left
 * @param {NumberValue} right
 * @returns {boolean}
 */
function isLess(left, right) {
    return unwrapFloat(left) < unwrapFloat(right);
}

/**
 * @param {BlockValue} block
 * @returns {[string, Value][]}
 */
function sortedEntries(block) {
    const entries = [...block];
    entries.sort(([left], [right]) => compareCodePoints(left, right));
    return entries;
}

export const ref = modifier(["string"], async (args, ctx) => {
    const value = await ctx.lookup(args[0]);
    return value === undefined
        ? ctx.fail(`Undefined key ${quoteLiteral(shownText(readItem(args, 0)))}`, {
              code: "eval.undefined-key",
          })
        : value;
});

export const defined = modifier(
    ["string"],
    async ([path], ctx) => (await ctx.lookup(path)) !== undefined,
);

export const env = modifier(
    ["string", "string"],
    (/** @type {string[]} */ args, ctx) => {
        const [name = "", fallback] = args;
        const value = Object.hasOwn(ctx.env, name) ? ctx.env[name] : undefined;
        if (value !== undefined) {
            return ctx.sensitive(value);
        }

        const shown = quoteLiteral(shownText(readItem(args, 0)));
        return (
            fallback ??
            ctx.fail(`Environment variable ${shown} is not set`, { code: "eval.missing-env" })
        );
    },
    { min: 1 },
);

export const string = conversion("string", primitiveToString);

export const number = conversion("number", toNumber);

export const int = conversion("int", toInt);

export const float = conversion("float", (value) => {
    // A string is read as a float directly, so it can be larger than an integer.
    const result = typeof value === "string" ? parseFloatText(value) : toNumber(value);
    return result === undefined || result instanceof FloatValue
        ? result
        : new FloatValue(Number(result));
});

export const bool = conversion("boolean", toBoolean);

export const eq = modifier(["any", "any"], ([left, right]) => constrainedEqual(left, right));

export const lt = modifier(["number", "number"], ([left, right]) => isLess(left, right));

export const gt = modifier(["number", "number"], ([left, right]) => isLess(right, left));

export const not = modifier(["boolean"], ([value]) => !value);

export const all = variadic("boolean", (args) => args.every(Boolean));

export const some = variadic("boolean", (args) => args.some(Boolean));

export const coalesce = variadic(
    "any",
    (args, ctx) =>
        args.find((value) => value !== null) ?? invalidArgument(ctx, "Every argument is `null`"),
);

export const contains = modifier(["list", "any"], (args, ctx) => {
    const [source, item] = args;
    if (typeof source !== "string") {
        return source.some((candidate) => constrainedEqual(candidate, item));
    }

    return typeof item === "string"
        ? source.includes(item)
        : wrongType(ctx, 1, "`string`", writeValue(readItem(args, 1)));
});

export const len = modifier(["list"], ([value]) =>
    typeof value === "string" ? codePointLength(value) : value.length,
);

export const keys = modifier(["block"], ([block]) => sortedEntries(block).map(([name]) => name));

export const values = modifier(["block"], ([block]) =>
    sortedEntries(block).map(([, value]) => freeze(value)),
);

export const entries = modifier(["block"], ([block]) =>
    sortedEntries(block).map(([name, value]) => [name, freeze(value)]),
);

export const trim = modifier(
    ["string", "string"],
    (/** @type {string[]} */ args, ctx) => {
        const [source = "", side = "both"] = args;
        if (side !== "start" && side !== "end" && side !== "both") {
            return invalidArgument(
                ctx,
                `Expected \`"start" | "end" | "both"\`, found ${writeValue(readItem(args, 1))}`,
                argumentAt(ctx, 1),
            );
        }

        const trimmed = side === "end" ? source : source.replace(LEADING_SPACE, "");
        return side === "start" ? trimmed : trimmed.replace(TRAILING_SPACE, "");
    },
    { min: 1 },
);

export const lower = modifier(["string"], ([text]) => text.toLowerCase());

export const upper = modifier(["string"], ([text]) => text.toUpperCase());

// The first number wins a tie.
export const min = variadic("number", (args) =>
    args.reduce((best, item) => (isLess(item, best) ? item : best)),
);

export const max = variadic("number", (args) =>
    args.reduce((best, item) => (isLess(best, item) ? item : best)),
);

export const clamp = modifier(["number", "number", "number"], (args, ctx) => {
    const [value, low, high] = args;
    if (isLess(high, low)) {
        return invalidArgument(
            ctx,
            `Expected a minimum of at most ${writeValue(readItem(args, 2))}, found ${writeValue(readItem(args, 1))}`,
            argumentAt(ctx, 1),
        );
    }

    return isLess(value, low) ? low : isLess(high, value) ? high : value;
});
