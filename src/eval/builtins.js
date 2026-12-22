/* oxlint-disable no-await-in-loop -- the statements of a block are evaluated in order */
/**
 * @import {
 *   BlockLiteralNode,
 *   Expression,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   Arguments,
 *   ArgumentType,
 *   ArgumentTypes,
 *   NumberValue
 * } from "./internal.d.ts"
 * @import {
 *   DirectiveDefinition,
 *   DirectiveFn,
 *   FunctionContext,
 *   MaybePromise,
 *   ModifierFn,
 *   Value,
 *   ValueInput
 * } from "./types.d.ts"
 */

import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { literalKind, readFloat, readInteger, toInteger } from "../lexer/literals.js";
import { isRemote } from "./loaders/remote.js";
import {
    BlockValue,
    FloatValue,
    codePointLength,
    compareCodePoints,
    constrainedEqual,
    describeValue,
    primitiveToString,
    unwrapFloat,
} from "./values.js";

/** The bconf versions this implementation supports. */
const SUPPORTED_VERSIONS = ["0.6.0"];
const VERSION = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(\.(?:0|[1-9]\d*))?$/;
// `trim()` in JavaScript keeps U+0085 and removes U+FEFF, which is not what `White_Space` says.
const LEADING_SPACE = /^\p{White_Space}+/u;
// The lookbehind only lets a match start where the spaces do. Without it, a long run of spaces
// before other text takes quadratic time.
const TRAILING_SPACE = /(?<!\p{White_Space})\p{White_Space}+$/u;

/** How the types of arguments are named in messages. */
const TYPE_NAMES = {
    any: "a value",
    string: "a string",
    number: "a number",
    boolean: "a boolean",
    block: "a block",
    list: "a string or array",
};

/**
 * @param {FunctionContext} ctx
 * @returns {string} The function as it is written in error messages
 */
function nameOf({ node }) {
    return node.type === "modifier" ? `${node.name}()` : node.name;
}

/**
 * @param {FunctionContext} ctx
 * @param {string} detail
 * @param {{ start: number }} [at]
 * @returns {never}
 */
function invalidArgument(ctx, detail, at = ctx.node) {
    return ctx.fail(`${nameOf(ctx)}: ${detail}`, { code: "eval.invalid-argument", at });
}

/**
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {string} expected
 * @param {string} actual
 * @returns {never}
 */
function wrongType(ctx, index, expected, actual) {
    return ctx.fail(
        `${nameOf(ctx)} argument ${index + 1} must be ${expected} but found ${actual}`,
        { code: "eval.type-mismatch" },
    );
}

/**
 * @param {FunctionContext} ctx
 * @param {unknown[]} args
 * @param {number} min
 * @param {number} [max]
 * @returns {void}
 */
function expectCount(ctx, args, min, max = min) {
    if (args.length < min || args.length > max) {
        const range = max === Infinity ? `at least ${min}` : `${min}-${max}`;
        ctx.fail(
            `${nameOf(ctx)} expects ${min === max ? min : range} argument(s) but received ${args.length}`,
            { code: "eval.invalid-argument" },
        );
    }
}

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
 * @param {FunctionContext} ctx
 * @param {Value} value
 * @param {number} index
 * @param {ArgumentType} type
 * @returns {void}
 */
function expectType(ctx, value, index, type) {
    if (!hasType(value, type)) {
        wrongType(ctx, index, TYPE_NAMES[type], describeValue(value));
    }
}

/**
 * Creates a modifier that has one argument for each type, and maybe an optional one after them.
 *
 * @template {ArgumentType[]} const T
 * @template {ArgumentType} [O=never]
 * @param {T} types
 * @param {(
 *     args: [...Arguments<T>, ArgumentTypes[O]?],
 *     ctx: FunctionContext,
 * ) => MaybePromise<ValueInput>} run
 * @param {O} [optional]
 * @returns {ModifierFn}
 */
function modifier(types, run, optional) {
    return (args, ctx) => {
        expectCount(ctx, args, types.length, types.length + (optional === undefined ? 0 : 1));
        for (const [index, value] of args.entries()) {
            expectType(ctx, value, index, types[index] ?? optional ?? "any");
        }
        return run(/** @type {[...Arguments<T>, ArgumentTypes[O]?]} */ (args), ctx);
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
function variadic(type, run) {
    return (args, ctx) => {
        expectCount(ctx, args, 1, Infinity);
        for (const [index, value] of args.entries()) {
            expectType(ctx, value, index, type);
        }
        return run(/** @type {ArgumentTypes[T][]} */ (args), ctx);
    };
}

/**
 * Creates a modifier that converts its argument.
 *
 * @param {string} target
 * @param {(value: Value) => Value | undefined} convert Returns `undefined` if it cannot be
 *   converted
 * @returns {ModifierFn}
 */
function conversion(target, convert) {
    return modifier(["any"], ([value], ctx) => {
        const converted = convert(value);
        if (converted !== undefined) {
            return converted;
        }

        const found =
            typeof value === "string" ? `string ${quoteLiteral(value)}` : describeValue(value);
        return ctx.fail(`Cannot convert ${found} to ${target}`, { code: "eval.invalid-argument" });
    });
}

/**
 * @param {Value} value
 * @returns {NumberValue | undefined} `undefined` if it cannot be converted
 */
function toNumber(value) {
    if (typeof value === "string") {
        return literalKind(value) === "int" ? readInteger(value) : parseFloatText(value);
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
    const kind = literalKind(text);
    const value = kind === "int" || kind === "float" ? readFloat(text) : undefined;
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

/**
 * Reads the key path that is the first argument of the call.
 *
 * @param {string} path
 * @param {FunctionContext} ctx
 * @returns {Promise<Value | undefined>}
 */
function lookupArgument(path, ctx) {
    const [at] = ctx.node.args;
    return ctx.lookup(path, at && { at });
}

/** @type {Record<string, ModifierFn>} */
export const builtinModifiers = {
    ref: modifier(["string"], async ([path], ctx) => {
        const value = await lookupArgument(path, ctx);
        return value === undefined
            ? ctx.fail(`Undefined key ${quoteLiteral(path)}`, { code: "eval.undefined-key" })
            : value;
    }),

    defined: modifier(
        ["string"],
        async ([path], ctx) => (await lookupArgument(path, ctx)) !== undefined,
    ),

    env: modifier(
        ["string"],
        ([name, fallback], ctx) =>
            (Object.hasOwn(ctx.env, name) ? ctx.env[name] : undefined) ??
            fallback ??
            ctx.fail(`Environment variable ${quoteLiteral(name)} is not set`, {
                code: "eval.missing-env",
            }),
        "string",
    ),

    string: conversion("a string", primitiveToString),
    number: conversion("a number", toNumber),
    int: conversion("an integer", toInt),
    float: conversion("a float", (value) => {
        // A string is read as a float directly, so it can be larger than an integer.
        const number = typeof value === "string" ? parseFloatText(value) : toNumber(value);
        return number === undefined || number instanceof FloatValue
            ? number
            : new FloatValue(Number(number));
    }),
    bool: conversion("a boolean", toBoolean),

    eq: modifier(["any", "any"], ([left, right]) => constrainedEqual(left, right)),
    lt: modifier(["number", "number"], ([left, right]) => isLess(left, right)),
    gt: modifier(["number", "number"], ([left, right]) => isLess(right, left)),
    not: modifier(["boolean"], ([value]) => !value),
    all: variadic("boolean", (args) => args.every(Boolean)),
    some: variadic("boolean", (args) => args.some(Boolean)),

    coalesce: variadic(
        "any",
        (args, ctx) =>
            args.find((value) => value !== null) ??
            invalidArgument(ctx, "requires at least one non-null argument"),
    ),

    contains: modifier(["list", "any"], ([source, item], ctx) => {
        if (typeof source !== "string") {
            return source.some((candidate) => constrainedEqual(candidate, item));
        }

        return typeof item === "string"
            ? source.includes(item)
            : wrongType(ctx, 1, TYPE_NAMES.string, describeValue(item));
    }),

    len: modifier(["list"], ([value]) =>
        typeof value === "string" ? codePointLength(value) : value.length,
    ),

    keys: modifier(["block"], ([block]) => sortedEntries(block).map(([name]) => name)),
    values: modifier(["block"], ([block]) => sortedEntries(block).map(([, value]) => value)),
    entries: modifier(["block"], ([block]) => sortedEntries(block)),

    trim: modifier(
        ["string"],
        ([source, side = "both"], ctx) => {
            if (side !== "start" && side !== "end" && side !== "both") {
                return invalidArgument(
                    ctx,
                    `side must be "start", "end", or "both" but found ${quoteLiteral(side)}`,
                );
            }

            const trimmed = side === "end" ? source : source.replace(LEADING_SPACE, "");
            return side === "start" ? trimmed : trimmed.replace(TRAILING_SPACE, "");
        },
        "string",
    ),

    lower: modifier(["string"], ([text]) => text.toLowerCase()),
    upper: modifier(["string"], ([text]) => text.toUpperCase()),

    // The first number wins a tie.
    min: variadic("number", (args) =>
        args.reduce((best, item) => (isLess(item, best) ? item : best)),
    ),
    max: variadic("number", (args) =>
        args.reduce((best, item) => (isLess(best, item) ? item : best)),
    ),

    clamp: modifier(["number", "number", "number"], ([value, min, max], ctx) => {
        if (isLess(max, min)) {
            return invalidArgument(ctx, "min must be less than or equal to max");
        }

        return isLess(value, min) ? min : isLess(max, value) ? max : value;
    }),
};

/**
 * Checks that a directive's argument is a block.
 *
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {Expression | WordNode | undefined} node
 * @returns {BlockLiteralNode}
 */
function expectBlock(ctx, index, node) {
    return node?.type === "block" ? node : wrongNode(ctx, index, TYPE_NAMES.block, node);
}

/**
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {string} expected
 * @param {Expression | WordNode | undefined} node
 * @returns {never}
 */
function wrongNode(ctx, index, expected, node) {
    return wrongType(ctx, index, expected, node === undefined ? "nothing" : describeNode(node));
}

/**
 * Evaluates an options block that allows only one option, and returns its value.
 *
 * @param {FunctionContext} ctx
 * @param {BlockLiteralNode} node
 * @param {string} option
 * @param {"string" | "boolean"} type
 * @returns {Promise<Value | undefined>}
 */
async function readOption(ctx, node, option, type) {
    const values = /** @type {BlockValue} */ (await ctx.resolve(node));
    for (const [name, value] of values) {
        if (name !== option) {
            invalidArgument(
                ctx,
                `only the option \`${option}\` is valid but found ${quoteLiteral(name)}`,
                node,
            );
        }

        if (typeof value !== type) {
            invalidArgument(
                ctx,
                `option \`${option}\` must be a ${type} but found ${describeValue(value)}`,
                node,
            );
        }
    }

    return values.get(option);
}

/**
 * A directive that is only available from the types subpath. It does nothing and warns once per
 * evaluation.
 *
 * @type {DirectiveFn}
 */
function unregistered(_args, ctx) {
    ctx.warn(`Directive ${quoteLiteral(ctx.node.name)} is not registered`, { once: true });
    return undefined;
}

/** @type {Record<string, DirectiveDefinition>} */
export const builtinDirectives = {
    type: unregistered,
    schema: unregistered,

    async bconf(args, ctx) {
        expectCount(ctx, args, 1);
        const options = expectBlock(ctx, 0, args[0]);
        const version = await readOption(ctx, options, "version", "string");
        if (typeof version !== "string") {
            return undefined;
        }

        const [, short, patch = ".0"] = VERSION.exec(version) ?? [];
        if (short === undefined) {
            return invalidArgument(
                ctx,
                `option \`version\` must be in the form \`major.minor\` or \`major.minor.patch\` but found ${quoteLiteral(version)}`,
                options,
            );
        }

        return SUPPORTED_VERSIONS.includes(short + patch)
            ? undefined
            : ctx.fail(
                  `Unsupported bconf version ${quoteLiteral(version)}: supported versions are ${SUPPORTED_VERSIONS.map(quoteLiteral).join(", ")}`,
                  { code: "eval.unsupported-version", at: options },
              );
    },

    async import(args, ctx) {
        expectCount(ctx, args, 1, 2);
        const [pathNode, options] = args;
        if (pathNode === undefined || pathNode.type === "word") {
            return wrongNode(ctx, 0, "a string path", pathNode);
        }

        const path = await ctx.resolve(pathNode);
        if (typeof path !== "string") {
            return wrongType(ctx, 0, "a string path", describeValue(path));
        }

        const { filename } = ctx;
        const fromRemote = isRemote(filename);
        const url = URL.parse(path, fromRemote ? filename : "file:///");
        // Loaders get the full URL of a remote file, so they never have to resolve one to check it.
        const specifier = url !== null && isRemote(url.href) ? url.href : path;

        if (url === null || !isRemote(url.href)) {
            // A two-character protocol is a Windows drive letter, such as `c:`.
            const isLocal =
                url?.host === "" && (url.protocol === "file:" || url.protocol.length === 2);
            if (!isLocal || fromRemote) {
                const reason = isLocal
                    ? "a remote file cannot import local files"
                    : "only paths and file:, http: and https: URLs can be imported";
                return ctx.fail(`Cannot import ${quoteLiteral(path)}: ${reason}`, {
                    code: "eval.invalid-import",
                });
            }
        }

        const optional =
            options !== undefined &&
            (await readOption(ctx, expectBlock(ctx, 1, options), "optional", "boolean")) === true;
        const file = await ctx.load(specifier, { optional });
        if (file === undefined) {
            ctx.warn(`Optional file ${quoteLiteral(specifier)} could not be loaded`);
            return new BlockValue();
        }

        return new BlockValue(file.block, new Map(file.exports));
    },

    // Assignments run in a private block, so they stay private and later ones see earlier ones. A
    // standalone `$name` exports the variable visible where `@export` is called.
    async export(args, ctx) {
        expectCount(ctx, args, 1);
        const scoped = ctx.scoped();

        for (const statement of expectBlock(ctx, 0, args[0]).body) {
            const segments = statement.type === "keyValue" ? statement.path.segments : [];
            const [first] = segments;
            if (statement.type !== "keyValue" || first?.type !== "variableKey") {
                return invalidArgument(ctx, "only variables can be exported", statement);
            }

            const isStandalone = statement.value === null;
            if (isStandalone && segments.length > 1) {
                return invalidArgument(
                    ctx,
                    "a standalone export must be a single variable",
                    statement,
                );
            }

            if (!isStandalone) {
                await scoped.run([statement]);
            }
            const value = await (isStandalone ? ctx : scoped).resolve({
                type: "variable",
                segments: [first],
                start: statement.start,
            });
            ctx.export(first.name, value);
        }

        return undefined;
    },
};
