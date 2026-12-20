/**
 * @import {ErrorCode} from "../diagnostics/types.d.ts"
 * @import {BlockLiteralNode} from "../parser/ast.d.ts"
 * @import {
 *   Call,
 *   InternalDirectiveFn,
 *   InternalModifierFn
 * } from "./internal.d.ts"
 * @import {Value} from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { classifyLiteral, literalKind, parseNumericLiteral, toInteger } from "../lexer/utils.js";
import {
    evaluate,
    evaluateBlock,
    evaluateStatements,
    lookup,
    undefinedVariable,
} from "./evaluate.js";
import { isRemote } from "./loaders/remote.js";
import { warn } from "./log.js";
import { Scope } from "./scope.js";
import {
    codePointLength,
    compareCodePoints,
    constrainedEqual,
    describeValue,
    primitiveToString,
} from "./operations.js";
import { ArrayValue, BlockValue, FloatValue, freeze } from "./values.js";

/** The bconf versions this implementation supports. */
const SUPPORTED_VERSIONS = new Set(["0.6.0"]);
// `trim()` in JavaScript keeps U+0085 and removes U+FEFF, which is not what `White_Space` says.
const LEADING_SPACE = /^\p{White_Space}+/u;
// The lookbehind only lets a match start where the spaces do. Without it, a long run of spaces
// before other text takes quadratic time.
const TRAILING_SPACE = /(?<!\p{White_Space})\p{White_Space}+$/u;

/**
 * @param {Call} ctx
 * @param {ErrorCode} code
 * @param {string} reason Location-free description of the problem
 * @param {{ start: number }} [at]
 * @returns {never}
 */
function fail(ctx, code, reason, at = ctx.node) {
    throw new BconfError(code, reason, { loc: ctx.scope.at(at) });
}

/**
 * @param {Call} ctx
 * @returns {string} The function as it is written in error messages
 */
function nameOf({ node }) {
    return node.type === "modifier" ? `${node.name}()` : node.name;
}

/**
 * @param {Call} ctx
 * @param {string} detail
 * @param {{ start: number }} [at]
 * @returns {never}
 */
function invalidArgument(ctx, detail, at) {
    return fail(ctx, "eval.invalid-argument", `${nameOf(ctx)}: ${detail}`, at);
}

/**
 * @param {Call} ctx
 * @param {unknown[]} args
 * @param {number} min
 * @param {number} [max]
 */
function expectArgs(ctx, args, min, max = min) {
    if (args.length < min || args.length > max) {
        const range = max === Number.POSITIVE_INFINITY ? `at least ${min}` : `${min}-${max}`;
        const expected = min === max ? `${min}` : range;
        fail(
            ctx,
            "eval.invalid-argument",
            `${nameOf(ctx)} expects ${expected} argument(s) but received ${args.length}`,
        );
    }
}

/**
 * @param {Call} ctx
 * @param {number} index
 * @param {string} expected
 * @param {string} actual
 * @returns {never}
 */
function wrongType(ctx, index, expected, actual) {
    return fail(
        ctx,
        "eval.type-mismatch",
        `${nameOf(ctx)} argument ${index + 1} must be ${expected} but found ${actual}`,
    );
}

/**
 * @param {Value[]} args
 * @param {number} index
 * @returns {Value}
 */
function arg(args, index) {
    return /** @type {Value} */ (args[index]);
}

/**
 * @param {Call} ctx
 * @param {Value[]} args
 * @param {number} index
 * @returns {string}
 */
function stringArg(ctx, args, index) {
    const value = arg(args, index);
    return typeof value === "string"
        ? value
        : wrongType(ctx, index, "a string", describeValue(value));
}

/**
 * @param {Call} ctx
 * @param {Value[]} args
 * @param {number} index
 * @returns {number | bigint}
 */
function numberArg(ctx, args, index) {
    const value = arg(args, index);
    const number = unwrapFloat(value);
    return typeof number === "number" || typeof number === "bigint"
        ? number
        : wrongType(ctx, index, "a number", describeValue(value));
}

/**
 * @param {Call} ctx
 * @param {Value[]} args
 * @param {number} index
 * @returns {boolean}
 */
function booleanArg(ctx, args, index) {
    const value = arg(args, index);
    return typeof value === "boolean"
        ? value
        : wrongType(ctx, index, "a boolean", describeValue(value));
}

/**
 * Entries of the block that is the only argument, in order of their names.
 *
 * @param {Call} ctx
 * @param {Value[]} args
 * @returns {[string, Value][]}
 */
function sortedEntries(ctx, args) {
    expectArgs(ctx, args, 1);
    const value = arg(args, 0);
    if (!(value instanceof BlockValue)) {
        return wrongType(ctx, 0, "a block", describeValue(value));
    }

    const entries = [...value.entries];
    entries.sort(([left], [right]) => compareCodePoints(left, right));
    return entries;
}

/**
 * Finds the argument whose number wins against the others. The first one wins a tie.
 *
 * @param {Call} ctx
 * @param {Value[]} args
 * @param {(candidate: number | bigint, best: number | bigint) => boolean} wins
 * @returns {Value}
 */
function pickNumber(ctx, args, wins) {
    expectArgs(ctx, args, 1, Number.POSITIVE_INFINITY);
    let best = 0;

    for (let index = 0; index < args.length; index += 1) {
        if (wins(numberArg(ctx, args, index), numberArg(ctx, args, best))) {
            best = index;
        }
    }

    return arg(args, best);
}

/**
 * @param {Value} value
 * @returns {Exclude<Value, FloatValue>}
 */
function unwrapFloat(value) {
    return value instanceof FloatValue ? value.value : value;
}

/**
 * @param {Value} value
 * @returns {number | bigint | FloatValue | undefined} `undefined` if it cannot be converted
 */
function toNumber(value) {
    if (typeof value === "string") {
        const literal = classifyLiteral(value);
        if (literal?.type === "int") {
            return literal.value;
        }
        return literal?.type === "float" ? new FloatValue(literal.value) : undefined;
    }

    if (typeof value === "boolean") {
        return value ? 1 : 0;
    }

    return typeof value === "number" || typeof value === "bigint" || value instanceof FloatValue
        ? value
        : undefined;
}

/**
 * @param {string} source
 * @returns {FloatValue | undefined}
 */
function readFloat(source) {
    const kind = literalKind(source);
    const value = kind === "int" || kind === "float" ? parseNumericLiteral(source) : Number.NaN;
    return Number.isFinite(value) ? new FloatValue(value) : undefined;
}

/**
 * @param {Call} ctx
 * @param {Value} value
 * @param {string} target
 * @returns {never}
 */
function invalidConversion(ctx, value, target) {
    const description =
        typeof value === "string" ? `string ${quoteLiteral(value)}` : describeValue(value);
    return fail(ctx, "eval.invalid-argument", `Cannot convert ${description} to ${target}`);
}

/** @type {Record<string, InternalModifierFn>} */
export const builtinModifiers = {
    async ref(args, ctx) {
        expectArgs(ctx, args, 1);
        const path = stringArg(ctx, args, 0);
        const value = await lookup(path, ctx, ctx.node.args[0]);

        return value === undefined
            ? fail(ctx, "eval.undefined-key", `Undefined key ${quoteLiteral(path)}`)
            : freeze(value);
    },

    async defined(args, ctx) {
        expectArgs(ctx, args, 1);
        const path = stringArg(ctx, args, 0);
        return (await lookup(path, ctx, ctx.node.args[0])) !== undefined;
    },

    env(args, ctx) {
        expectArgs(ctx, args, 1, 2);
        const name = stringArg(ctx, args, 0);
        const fallback = args.length === 1 ? undefined : stringArg(ctx, args, 1);
        const { env } = ctx.scope.source.evaluator;
        const value = Object.hasOwn(env, name) ? env[name] : undefined;
        return (
            value ??
            fallback ??
            fail(ctx, "eval.missing-env", `Environment variable ${quoteLiteral(name)} is not set`)
        );
    },

    string(args, ctx) {
        expectArgs(ctx, args, 1);
        const value = arg(args, 0);
        return primitiveToString(value) ?? invalidConversion(ctx, value, "a string");
    },

    number(args, ctx) {
        expectArgs(ctx, args, 1);
        const value = arg(args, 0);
        return toNumber(value) ?? invalidConversion(ctx, value, "a number");
    },

    int(args, ctx) {
        expectArgs(ctx, args, 1);
        const value = arg(args, 0);
        const number =
            value instanceof FloatValue ? toInteger(Math.trunc(value.value)) : toNumber(value);

        // Strings in float syntax are not truncated.
        return number === undefined || number instanceof FloatValue
            ? invalidConversion(ctx, value, "an integer")
            : number;
    },

    float(args, ctx) {
        expectArgs(ctx, args, 1);
        const value = arg(args, 0);
        // A string is read as a float directly, so it can be larger than an integer.
        const number = typeof value === "string" ? readFloat(value) : toNumber(value);

        if (number === undefined) {
            return invalidConversion(ctx, value, "a float");
        }

        return number instanceof FloatValue ? number : new FloatValue(Number(number));
    },

    bool(args, ctx) {
        expectArgs(ctx, args, 1);
        const value = arg(args, 0);

        if (typeof value === "string") {
            if (value === "true") {
                return true;
            }
            if (value === "false") {
                return false;
            }
            return invalidConversion(ctx, value, "a boolean");
        }

        const primitive = unwrapFloat(value);

        return typeof primitive === "object" && primitive !== null
            ? invalidConversion(ctx, value, "a boolean")
            : Boolean(primitive);
    },

    eq(args, ctx) {
        expectArgs(ctx, args, 2);
        return constrainedEqual(arg(args, 0), arg(args, 1));
    },

    lt(args, ctx) {
        expectArgs(ctx, args, 2);
        return numberArg(ctx, args, 0) < numberArg(ctx, args, 1);
    },

    gt(args, ctx) {
        expectArgs(ctx, args, 2);
        return numberArg(ctx, args, 0) > numberArg(ctx, args, 1);
    },

    not(args, ctx) {
        expectArgs(ctx, args, 1);
        return !booleanArg(ctx, args, 0);
    },

    all(args, ctx) {
        expectArgs(ctx, args, 1, Number.POSITIVE_INFINITY);
        return args.map((_, index) => booleanArg(ctx, args, index)).every(Boolean);
    },

    some(args, ctx) {
        expectArgs(ctx, args, 1, Number.POSITIVE_INFINITY);
        return args.map((_, index) => booleanArg(ctx, args, index)).some(Boolean);
    },

    coalesce(args, ctx) {
        expectArgs(ctx, args, 1, Number.POSITIVE_INFINITY);
        return (
            args.find((value) => value !== null) ??
            invalidArgument(ctx, "requires at least one non-null argument")
        );
    },

    contains(args, ctx) {
        expectArgs(ctx, args, 2);
        const source = arg(args, 0);

        if (typeof source === "string") {
            return source.includes(stringArg(ctx, args, 1));
        }

        return source instanceof ArrayValue
            ? source.items.some((item) => constrainedEqual(item, arg(args, 1)))
            : wrongType(ctx, 0, "a string or array", describeValue(source));
    },

    len(args, ctx) {
        expectArgs(ctx, args, 1);
        const value = arg(args, 0);

        if (typeof value === "string") {
            return codePointLength(value);
        }

        return value instanceof ArrayValue
            ? value.items.length
            : wrongType(ctx, 0, "a string or array", describeValue(value));
    },

    keys: (args, ctx) => new ArrayValue(sortedEntries(ctx, args).map(([name]) => name)),

    values: (args, ctx) => new ArrayValue(sortedEntries(ctx, args).map(([, value]) => value)),

    entries: (args, ctx) =>
        new ArrayValue(sortedEntries(ctx, args).map((entry) => new ArrayValue(entry))),

    trim(args, ctx) {
        expectArgs(ctx, args, 1, 2);
        const source = stringArg(ctx, args, 0);
        const side = args.length === 1 ? "both" : stringArg(ctx, args, 1);

        switch (side) {
            case "start":
                return source.replace(LEADING_SPACE, "");
            case "end":
                return source.replace(TRAILING_SPACE, "");
            case "both":
                return source.replace(LEADING_SPACE, "").replace(TRAILING_SPACE, "");
            default:
                return invalidArgument(
                    ctx,
                    `side must be "start", "end", or "both" but found ${quoteLiteral(side)}`,
                );
        }
    },

    lower(args, ctx) {
        expectArgs(ctx, args, 1);
        return stringArg(ctx, args, 0).toLowerCase();
    },

    upper(args, ctx) {
        expectArgs(ctx, args, 1);
        return stringArg(ctx, args, 0).toUpperCase();
    },

    min: (args, ctx) => pickNumber(ctx, args, (candidate, best) => candidate < best),

    max: (args, ctx) => pickNumber(ctx, args, (candidate, best) => candidate > best),

    clamp(args, ctx) {
        expectArgs(ctx, args, 3);
        const value = numberArg(ctx, args, 0);
        const min = numberArg(ctx, args, 1);
        const max = numberArg(ctx, args, 2);

        if (min > max) {
            return invalidArgument(ctx, "min must be less than or equal to max");
        }

        return arg(args, value < min ? 1 : value > max ? 2 : 0);
    },
};

/**
 * Evaluates an `@export` block. A standalone `$name` exports the variable visible where `@export`
 * is called; an assignment declares a variable that only this block can see, so it never changes or
 * conflicts with one in the calling scope.
 *
 * @param {BlockLiteralNode} block
 * @param {Call} ctx
 * @returns {Promise<undefined>}
 */
async function exportVariables(block, ctx) {
    const { scope } = ctx;
    const { exports } = scope.source;
    const exportScope = new Scope(new BlockValue(), scope, scope.source);

    for (const statement of block.body) {
        const segments = statement.type === "keyValue" ? statement.path.segments : [];
        const first = segments[0];

        if (statement.type !== "keyValue" || first?.type !== "variableKey") {
            return invalidArgument(ctx, "only variables can be exported", statement);
        }

        if (statement.value !== null) {
            // oxlint-disable-next-line no-await-in-loop -- statements are evaluated in order
            await evaluateStatements([statement], exportScope);
        } else if (segments.length > 1) {
            return invalidArgument(ctx, "a standalone export must be a single variable", statement);
        }

        const { name } = first;
        const value = (statement.value === null ? scope : exportScope).get(name);
        if (value === undefined) {
            throw undefinedVariable(first, scope);
        }

        exports.set(name, freeze(value));
    }

    return undefined;
}

/**
 * Evaluates an options block that allows only one option, and returns its value.
 *
 * @param {Call} ctx
 * @param {BlockLiteralNode} node
 * @param {string} option
 * @param {"string" | "boolean"} type
 * @returns {Promise<Value | undefined>}
 */
async function readOption(ctx, node, option, type) {
    const values = await evaluateBlock(node, ctx.scope);
    for (const [name, value] of values.entries) {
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

    return values.entries.get(option);
}

/**
 * A directive that is only available from the types subpath. It does nothing and warns once per
 * evaluation.
 *
 * @type {InternalDirectiveFn}
 */
function unregistered(_args, ctx) {
    const { source } = ctx.scope;
    const { name } = ctx.node;
    if (!source.warned.has(name)) {
        source.warned.add(name);
        warn(
            source.evaluator,
            `Directive ${quoteLiteral(name)} is not registered`,
            ctx.scope.at(ctx.node),
            source.filename,
        );
    }
    return undefined;
}

/** @type {Record<string, InternalDirectiveFn>} */
export const builtinDirectives = {
    type: unregistered,
    schema: unregistered,

    async bconf(args, ctx) {
        expectArgs(ctx, args, 1);
        const [options] = args;

        if (options?.type !== "block") {
            return wrongType(
                ctx,
                0,
                "a block",
                options === undefined ? "nothing" : describeNode(options),
            );
        }

        const version = await readOption(ctx, options, "version", "string");
        if (typeof version === "string") {
            const normalized = /^\d+\.\d+$/.test(version) ? `${version}.0` : version;
            if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(normalized)) {
                return invalidArgument(
                    ctx,
                    `option \`version\` must be in the form \`major.minor\` or \`major.minor.patch\` but found ${quoteLiteral(version)}`,
                    options,
                );
            }

            if (!SUPPORTED_VERSIONS.has(normalized)) {
                return fail(
                    ctx,
                    "eval.unsupported-version",
                    `Unsupported bconf version ${quoteLiteral(version)}: supported versions are ${[...SUPPORTED_VERSIONS].map(quoteLiteral).join(", ")}`,
                    options,
                );
            }
        }

        return undefined;
    },

    async import(args, ctx) {
        expectArgs(ctx, args, 1, 2);
        const [pathNode, options] = args;

        if (pathNode === undefined || pathNode.type === "word") {
            return wrongType(
                ctx,
                0,
                "a string path",
                pathNode === undefined ? "nothing" : describeNode(pathNode),
            );
        }

        const path = await evaluate(pathNode, ctx.scope);
        if (typeof path !== "string") {
            return wrongType(ctx, 0, "a string path", describeValue(path));
        }

        const { node, scope } = ctx;
        const { filename } = scope.source;
        const fromRemote = isRemote(filename);
        const url = URL.parse(path, fromRemote ? filename : "file:///");
        const toRemote = isRemote(url?.href);

        // A two-character protocol is a Windows drive letter, such as `c:`.
        if (
            url === null ||
            (!toRemote &&
                (url.host !== "" || (url.protocol !== "file:" && url.protocol.length !== 2)))
        ) {
            return fail(
                ctx,
                "eval.invalid-import",
                `Cannot import ${quoteLiteral(path)}: only paths and file:, http: and https: URLs can be imported`,
            );
        }

        if (fromRemote && !toRemote) {
            return fail(
                ctx,
                "eval.invalid-import",
                `Cannot import ${quoteLiteral(path)}: a remote file cannot import local files`,
            );
        }

        let optional = false;
        if (options !== undefined) {
            if (options.type !== "block") {
                return wrongType(ctx, 1, "a block", describeNode(options));
            }

            optional = (await readOption(ctx, options, "optional", "boolean")) === true;
        }

        // Loaders get the full URL of a remote file, so they never have to resolve one to check it.
        const specifier = toRemote ? url.href : path;
        const file = await scope.source.evaluator.run(
            specifier,
            scope.source,
            () => scope.at(node),
            optional,
        );
        return new BlockValue(new Map(freeze(file.block).entries), new Map(file.exports));
    },

    async export(args, ctx) {
        expectArgs(ctx, args, 1);
        const [block] = args;

        if (block?.type !== "block") {
            return wrongType(
                ctx,
                0,
                "a block",
                block === undefined ? "nothing" : describeNode(block),
            );
        }

        return exportVariables(block, ctx);
    },
};
