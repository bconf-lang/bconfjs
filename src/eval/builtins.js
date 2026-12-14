/**
 * @import {ErrorCode} from "../diagnostics/types.d.ts"
 * @import {
 *   BlockLiteralNode,
 *   Expression,
 *   IdentifierNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   Call,
 *   ImportedFile,
 *   InternalDirectiveFn,
 *   InternalModifierFn,
 *   Value
 * } from "./internal.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import {
    isFloatNumberSource,
    parseIntegerLiteral,
    parseNumericLiteral,
    toInteger,
    VALID_NUMBER_REGEX,
} from "../lexer/utils.js";
import { evaluate, evaluateStatements, lookup, undefinedVariable } from "./evaluate.js";
import { isRemote } from "./loaders/remote.js";
import { Scope } from "./scope.js";
import {
    ArrayValue,
    BlockValue,
    FloatValue,
    describeValue,
    freeze,
    primitiveToString,
} from "./values.js";

const SURROGATE_PAIRS = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;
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
 * Orders entries by the Unicode code points of their names. `<` compares UTF-16 code units, which
 * puts characters above U+FFFF before U+E000-U+FFFF.
 *
 * @param {[string, Value]} left
 * @param {[string, Value]} right
 * @returns {number}
 */
function compareNames([left], [right]) {
    const length = Math.min(left.length, right.length);

    for (let index = 0; index < length; index += 1) {
        const difference = (left.codePointAt(index) ?? 0) - (right.codePointAt(index) ?? 0);

        if (difference !== 0) {
            return difference;
        }
    }

    return left.length - right.length;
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
    entries.sort(compareNames);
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
 * Returns what `===` can compare. A whole float becomes the integer it is equal to.
 *
 * @param {Value} value
 * @returns {Exclude<Value, FloatValue>}
 */
function comparable(value) {
    return value instanceof FloatValue ? (toInteger(value.value) ?? value.value) : value;
}

/**
 * @param {Value} left
 * @param {Value} right
 * @returns {boolean}
 */
function constrainedEqual(left, right) {
    const value = comparable(left);

    // Arrays and blocks are never equal, not even to themselves.
    return value === comparable(right) && (value === null || typeof value !== "object");
}

/**
 * @param {Value} value
 * @returns {number | bigint | FloatValue | undefined} `undefined` if it cannot be converted
 */
function toNumber(value) {
    if (typeof value === "string") {
        return VALID_NUMBER_REGEX.test(value) && !isFloatNumberSource(value)
            ? parseIntegerLiteral(value)
            : readFloat(value);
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
    const value = VALID_NUMBER_REGEX.test(source) ? parseNumericLiteral(source) : Number.NaN;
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
            // Strings count UTF-16 code units, and a code point above U+FFFF has two.
            return value.length - (value.match(SURROGATE_PAIRS)?.length ?? 0);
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
        return stringArg(ctx, args, 0).replace(/[A-Z]/g, (char) => char.toLowerCase());
    },

    upper(args, ctx) {
        expectArgs(ctx, args, 1);
        return stringArg(ctx, args, 0).replace(/[a-z]/g, (char) => char.toUpperCase());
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

        if (name.startsWith("$$") && exports.has(name)) {
            return fail(
                ctx,
                "eval.constant-assignment",
                `Cannot modify constant ${quoteLiteral(name)}`,
                first,
            );
        }

        exports.set(name, freeze(value));
    }

    return undefined;
}

/**
 * Picks what the block in `@import "path" { ... }` names from the imported file. A `...$rest` at
 * the end collects everything it does not name.
 *
 * @param {BlockLiteralNode} selection
 * @param {ImportedFile} file
 * @param {string} path
 * @param {Call} ctx
 * @returns {Promise<BlockValue>}
 */
async function selectImports(selection, { block, exports }, path, ctx) {
    /** @type {Map<string, Value>} */
    const entries = new Map();
    /** @type {Map<string, Value>} */
    const variables = new Map();

    for (const [index, item] of selection.body.entries()) {
        if (item.type === "spread") {
            const segments = item.source.type === "variable" ? item.source.segments : [];
            const name = segments[0];

            if (segments.length !== 1 || name?.type !== "variableKey") {
                return invalidArgument(ctx, "a rest binding must use a variable key");
            }

            if (index < selection.body.length - 1) {
                return invalidArgument(ctx, "a rest binding must be the last item");
            }

            if (name.name.startsWith("$$") && variables.has(name.name)) {
                return fail(
                    ctx,
                    "eval.constant-assignment",
                    `Cannot modify constant ${quoteLiteral(name.name)}`,
                );
            }

            const rest = new BlockValue(
                without(freeze(block).entries, entries),
                without(exports, variables),
            );
            variables.set(name.name, rest);
            break;
        }

        if (item.type !== "keyValue") {
            return invalidArgument(ctx, "only keys, variables, and a rest binding are allowed");
        }

        const { segments } = item.path;
        const key = segments[0];

        if (segments.length !== 1 || key === undefined || item.value !== null) {
            return invalidArgument(ctx, "a selected key must be a single name without a value");
        }

        if (key.type === "variableKey") {
            const variable = exports.get(key.name);
            if (variable === undefined) {
                return fail(
                    ctx,
                    "eval.not-exported",
                    `Variable ${quoteLiteral(key.name)} is not exported by ${quoteLiteral(path)}`,
                );
            }

            variables.set(key.name, variable);
            continue;
        }

        if (key.type !== "identifier" && key.type !== "string") {
            return invalidArgument(ctx, "a selected key must be a name");
        }

        // oxlint-disable-next-line no-await-in-loop -- selection keys are evaluated in order
        const name = key.type === "identifier" ? key.name : await evaluate(key, ctx.scope);
        if (typeof name !== "string" || name === "") {
            return fail(ctx, "eval.invalid-key", "Quoted key cannot resolve to an empty string");
        }

        const selected = block.entries.get(name);
        if (selected === undefined) {
            return fail(ctx, "eval.undefined-key", `Undefined key ${quoteLiteral(name)}`);
        }

        entries.set(name, freeze(selected));
    }

    return new BlockValue(entries, variables);
}

/**
 * @param {ReadonlyMap<string, Value>} all
 * @param {ReadonlyMap<string, Value>} taken
 * @returns {Map<string, Value>}
 */
function without(all, taken) {
    return new Map([...all].filter(([name]) => !taken.has(name)));
}

/** @type {Record<string, InternalDirectiveFn>} */
export const builtinDirectives = {
    async import(args, ctx) {
        expectArgs(ctx, args, 1, 2);
        const [pathNode, selection] = /** @type {[Expression | IdentifierNode, Expression?]} */ (
            args
        );

        if (pathNode.type === "identifier") {
            return wrongType(ctx, 0, "a string path", "an identifier");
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

        if (selection !== undefined && selection.type !== "block") {
            return wrongType(ctx, 1, "a block", describeNode(selection));
        }

        // Loaders get the full URL of a remote file, so they never have to resolve one to check it.
        const specifier = toRemote ? url.href : path;
        const file = await scope.source.evaluator.run(specifier, scope.source, () =>
            scope.at(node),
        );
        return selection === undefined
            ? new BlockValue(new Map(freeze(file.block).entries), new Map(file.exports))
            : selectImports(selection, file, path, ctx);
    },

    async export(args, ctx) {
        expectArgs(ctx, args, 1);
        const [block] = /** @type {[Expression | IdentifierNode]} */ (args);

        if (block.type !== "block") {
            return wrongType(ctx, 0, "a block", describeNode(block));
        }

        return exportVariables(block, ctx);
    },
};
