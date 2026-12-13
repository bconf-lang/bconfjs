/**
 * @import {
 *   BlockLiteralNode,
 *   Expression,
 *   IdentifierNode,
 *   KeyComponent,
 *   KeyPathNode,
 *   KeyValueNode,
 *   Statement,
 *   StringLiteralNode
 * } from "../ast/index.d.ts"
 * @import {
 *   ErrorCode,
 *   ErrorParams
 * } from "../diagnostics/types.d.ts"
 * @import {
 *   BuiltinContext,
 *   BuiltinDirectiveFn,
 *   BuiltinModifierFn
 * } from "./internal.d.ts"
 * @import {
 *   DirectiveResult,
 *   EvaluatedValue,
 *   ExportedVariable,
 *   MaybePromise
 * } from "./types.d.ts"
 */

import {
    createArrayLiteralNode,
    createBlockLiteralNode,
    createBooleanLiteralNode,
    createFloatLiteralNode,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    createStringLiteralNode,
    createTextChunk,
    createVariableKeyComponent,
} from "../ast/builders.js";
import { BconfError } from "../diagnostics/errors.js";
import { describeValue, quoteLiteral } from "../diagnostics/utils.js";
import { isFloatNumberSource, parseNumericLiteral, VALID_NUMBER_REGEX } from "../lexer/utils.js";
import { isResolvedString, keyComponentName, primitiveToString, stringValue } from "./utils.js";

/**
 * @template {ErrorCode} C
 * @param {BuiltinContext} ctx
 * @param {C} code
 * @param {ErrorParams[C]} params
 * @returns {never}
 */
function fail(ctx, code, params) {
    throw new BconfError(code, params, { loc: ctx.loc });
}

/**
 * @param {string} value
 * @param {BuiltinContext} ctx
 * @returns {StringLiteralNode}
 */
function makeString(value, ctx) {
    return createStringLiteralNode([createTextChunk(value, ctx.start)], false, ctx.start);
}

/**
 * Orders keys by Unicode code point. `<` compares UTF-16 code units, which puts characters above
 * U+FFFF before U+E000-U+FFFF.
 *
 * @param {{ name: string }} left
 * @param {{ name: string }} right
 * @returns {number}
 */
function compareNames({ name: left }, { name: right }) {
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
 * @param {BlockLiteralNode} block
 * @returns {{ name: string; value: Expression }[]}
 */
function sortedEntries(block) {
    /** @type {{ name: string; value: Expression }[]} */
    const entries = [];

    for (const statement of block.body) {
        if (statement.type !== "keyValue" || statement.value === null) {
            continue;
        }

        const segment = statement.path.segments[0];
        entries.push({
            name: segment === undefined ? "" : keyComponentName(segment),
            value: statement.value,
        });
    }

    entries.sort(compareNames);
    return entries;
}

/**
 * @param {EvaluatedValue[]} args
 * @param {number} min
 * @param {number} max
 * @param {string} name
 * @param {BuiltinContext} ctx
 */
function expectArgs(args, min, max, name, ctx) {
    if (args.length < min || args.length > max) {
        const expected =
            min === max
                ? `${min}`
                : max === Number.POSITIVE_INFINITY
                  ? `at least ${min}`
                  : `${min}-${max}`;
        fail(ctx, "eval.argument-count", { name: `${name}()`, expected, actual: args.length });
    }
}

/**
 * @param {EvaluatedValue[]} args
 * @param {number} index
 * @returns {EvaluatedValue}
 */
function arg(args, index) {
    return /** @type {EvaluatedValue} */ (args[index]);
}

/**
 * @param {EvaluatedValue} value
 * @param {string} name
 * @param {number} position
 * @param {BuiltinContext} ctx
 * @returns {string}
 */
function expectString(value, name, position, ctx) {
    if (value.type !== "string") {
        fail(ctx, "eval.argument-type", {
            name: `${name}()`,
            position,
            expected: "a string",
            actual: describeValue(value),
        });
    }

    return stringValue(value);
}

/**
 * @param {EvaluatedValue} value
 * @param {string} name
 * @param {number} position
 * @param {BuiltinContext} ctx
 * @returns {number}
 */
function expectNumber(value, name, position, ctx) {
    if (value.type !== "int" && value.type !== "float") {
        fail(ctx, "eval.argument-type", {
            name: `${name}()`,
            position,
            expected: "a number",
            actual: describeValue(value),
        });
    }

    return value.value;
}

/**
 * @param {EvaluatedValue} value
 * @param {string} name
 * @param {number} position
 * @param {BuiltinContext} ctx
 * @returns {boolean}
 */
function expectBoolean(value, name, position, ctx) {
    if (value.type !== "boolean") {
        fail(ctx, "eval.argument-type", {
            name: `${name}()`,
            position,
            expected: "a boolean",
            actual: describeValue(value),
        });
    }

    return value.value;
}

/**
 * @param {EvaluatedValue} value
 * @param {string} name
 * @param {number} position
 * @param {BuiltinContext} ctx
 * @returns {BlockLiteralNode}
 */
function expectBlock(value, name, position, ctx) {
    if (value.type !== "block") {
        fail(ctx, "eval.argument-type", {
            name: `${name}()`,
            position,
            expected: "a block",
            actual: describeValue(value),
        });
    }

    return value;
}

/**
 * @param {EvaluatedValue} left
 * @param {EvaluatedValue} right
 * @returns {boolean}
 */
function constrainedEqual(left, right) {
    switch (left.type) {
        case "string":
            return right.type === "string" && stringValue(left) === stringValue(right);
        case "int":
            return right.type === "int" && left.value === right.value;
        case "float":
            return right.type === "float" && left.value === right.value;
        case "boolean":
            return right.type === "boolean" && left.value === right.value;
        case "null":
            return right.type === "null";
        default:
            return false;
    }
}

/**
 * @param {EvaluatedValue} value
 * @param {BuiltinContext} ctx
 * @returns {{ value: number; isFloat: boolean }}
 */
function toNumber(value, ctx) {
    switch (value.type) {
        case "int":
        case "float":
            return { value: value.value, isFloat: value.type === "float" };
        case "boolean":
            return { value: value.value ? 1 : 0, isFloat: false };
        case "null":
            return { value: 0, isFloat: false };
        case "string": {
            const source = stringValue(value);
            if (!VALID_NUMBER_REGEX.test(source)) {
                return fail(ctx, "eval.invalid-conversion", {
                    value: `string ${quoteLiteral(source)}`,
                    target: "a number",
                });
            }

            const number = parseNumericLiteral(source);
            if (!Number.isFinite(number)) {
                return fail(ctx, "eval.invalid-conversion", {
                    value: `string ${quoteLiteral(source)}`,
                    target: "a number",
                });
            }

            const isFloat = isFloatNumberSource(source);
            // "-0" is the integer 0, and stays 0 when converted to a float.
            return { value: isFloat || number !== 0 ? number : 0, isFloat };
        }
        default:
            return fail(ctx, "eval.invalid-conversion", {
                value: describeValue(value),
                target: "a number",
            });
    }
}

/** @type {Record<string, BuiltinModifierFn>} */
export const builtinModifiers = {
    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {Promise<EvaluatedValue>}
     */
    async ref(args, ctx) {
        expectArgs(args, 1, 1, "ref", ctx);
        const path = expectString(arg(args, 0), "ref", 1, ctx);
        const value = await ctx.lookupNode(path);

        if (value === undefined) {
            return fail(ctx, "eval.undefined-key", { path });
        }

        return value;
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {Promise<EvaluatedValue>}
     */
    async defined(args, ctx) {
        expectArgs(args, 1, 1, "defined", ctx);
        const path = expectString(arg(args, 0), "defined", 1, ctx);
        return createBooleanLiteralNode((await ctx.lookupNode(path)) !== undefined, ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    env(args, ctx) {
        expectArgs(args, 1, 2, "env", ctx);
        const name = expectString(arg(args, 0), "env", 1, ctx);
        const fallback = args[1] === undefined ? undefined : expectString(args[1], "env", 2, ctx);
        const value = Object.hasOwn(ctx.env, name) ? ctx.env[name] : undefined;

        if (value === undefined) {
            if (fallback === undefined) {
                return fail(ctx, "eval.missing-env", { name });
            }

            return makeString(fallback, ctx);
        }

        return makeString(value, ctx);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    string(args, ctx) {
        expectArgs(args, 1, 1, "string", ctx);
        const value = arg(args, 0);
        const text = primitiveToString(value);

        if (text === undefined) {
            return fail(ctx, "eval.invalid-conversion", {
                value: describeValue(value),
                target: "a string",
            });
        }

        return makeString(text, ctx);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    number(args, ctx) {
        expectArgs(args, 1, 1, "number", ctx);
        const number = toNumber(arg(args, 0), ctx);
        return number.isFloat
            ? createFloatLiteralNode(number.value, ctx.start)
            : createIntLiteralNode(number.value, ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    int(args, ctx) {
        expectArgs(args, 1, 1, "int", ctx);
        return createIntLiteralNode(Math.trunc(toNumber(arg(args, 0), ctx).value), ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    float(args, ctx) {
        expectArgs(args, 1, 1, "float", ctx);
        return createFloatLiteralNode(toNumber(arg(args, 0), ctx).value, ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    bool(args, ctx) {
        expectArgs(args, 1, 1, "bool", ctx);
        const value = arg(args, 0);

        switch (value.type) {
            case "boolean":
                return value;
            case "null":
                return createBooleanLiteralNode(false, ctx.start);
            case "string":
                return createBooleanLiteralNode(stringValue(value).length > 0, ctx.start);
            case "int":
            case "float":
                return createBooleanLiteralNode(value.value !== 0, ctx.start);
            default:
                return fail(ctx, "eval.invalid-conversion", {
                    value: describeValue(value),
                    target: "a boolean",
                });
        }
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    eq(args, ctx) {
        expectArgs(args, 2, 2, "eq", ctx);
        return createBooleanLiteralNode(constrainedEqual(arg(args, 0), arg(args, 1)), ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    lt(args, ctx) {
        expectArgs(args, 2, 2, "lt", ctx);
        return createBooleanLiteralNode(
            expectNumber(arg(args, 0), "lt", 1, ctx) < expectNumber(arg(args, 1), "lt", 2, ctx),
            ctx.start,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    gt(args, ctx) {
        expectArgs(args, 2, 2, "gt", ctx);
        return createBooleanLiteralNode(
            expectNumber(arg(args, 0), "gt", 1, ctx) > expectNumber(arg(args, 1), "gt", 2, ctx),
            ctx.start,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    not(args, ctx) {
        expectArgs(args, 1, 1, "not", ctx);
        return createBooleanLiteralNode(!expectBoolean(arg(args, 0), "not", 1, ctx), ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    all(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "all", ctx);
        const values = args.map((value, index) => expectBoolean(value, "all", index + 1, ctx));
        return createBooleanLiteralNode(values.every(Boolean), ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    some(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "some", ctx);
        const values = args.map((value, index) => expectBoolean(value, "some", index + 1, ctx));
        return createBooleanLiteralNode(values.some(Boolean), ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    coalesce(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "coalesce", ctx);

        for (const value of args) {
            if (value.type !== "null") {
                return value;
            }
        }

        return fail(ctx, "eval.invalid-argument", {
            name: "coalesce()",
            detail: "requires at least one non-null argument",
        });
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    contains(args, ctx) {
        expectArgs(args, 2, 2, "contains", ctx);
        const source = arg(args, 0);
        const value = arg(args, 1);

        if (source.type === "string") {
            if (value.type !== "string") {
                return fail(ctx, "eval.argument-type", {
                    name: "contains()",
                    position: 2,
                    expected: "a string",
                    actual: describeValue(value),
                });
            }
            return createBooleanLiteralNode(
                stringValue(source).includes(stringValue(value)),
                ctx.start,
            );
        }

        if (source.type === "array") {
            const values = /** @type {EvaluatedValue[]} */ (source.values);
            return createBooleanLiteralNode(
                values.some((item) => constrainedEqual(item, value)),
                ctx.start,
            );
        }

        return fail(ctx, "eval.argument-type", {
            name: "contains()",
            position: 1,
            expected: "a string or array",
            actual: describeValue(source),
        });
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    len(args, ctx) {
        expectArgs(args, 1, 1, "len", ctx);
        const value = arg(args, 0);

        if (value.type === "string") {
            return createIntLiteralNode(Array.from(stringValue(value)).length, ctx.start);
        }

        if (value.type === "array") {
            return createIntLiteralNode(value.values.length, ctx.start);
        }

        return fail(ctx, "eval.argument-type", {
            name: "len()",
            position: 1,
            expected: "a string or array",
            actual: describeValue(value),
        });
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    keys(args, ctx) {
        expectArgs(args, 1, 1, "keys", ctx);
        const block = expectBlock(arg(args, 0), "keys", 1, ctx);
        const values = sortedEntries(block).map((entry) => makeString(entry.name, ctx));
        return createArrayLiteralNode(values, ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    values(args, ctx) {
        expectArgs(args, 1, 1, "values", ctx);
        const block = expectBlock(arg(args, 0), "values", 1, ctx);
        return createArrayLiteralNode(
            sortedEntries(block).map((entry) => entry.value),
            ctx.start,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    entries(args, ctx) {
        expectArgs(args, 1, 1, "entries", ctx);
        const block = expectBlock(arg(args, 0), "entries", 1, ctx);
        const values = sortedEntries(block).map((entry) =>
            createArrayLiteralNode([makeString(entry.name, ctx), entry.value], ctx.start),
        );

        return createArrayLiteralNode(values, ctx.start);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    trim(args, ctx) {
        expectArgs(args, 1, 2, "trim", ctx);
        const source = expectString(arg(args, 0), "trim", 1, ctx);
        const optionalSide = args[1];
        const side =
            optionalSide === undefined ? "both" : expectString(optionalSide, "trim", 2, ctx);

        switch (side) {
            case "start":
                return makeString(source.replace(/^\p{White_Space}+/u, ""), ctx);
            case "end":
                return makeString(source.replace(/\p{White_Space}+$/u, ""), ctx);
            case "both":
                return makeString(
                    source.replace(/^\p{White_Space}+/u, "").replace(/\p{White_Space}+$/u, ""),
                    ctx,
                );
            default:
                return fail(ctx, "eval.invalid-argument", {
                    name: "trim()",
                    detail: `side must be "start", "end", or "both" but found ${quoteLiteral(side)}`,
                });
        }
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    lower(args, ctx) {
        expectArgs(args, 1, 1, "lower", ctx);
        const text = expectString(arg(args, 0), "lower", 1, ctx);
        return makeString(
            text.replace(/[A-Z]/g, (char) => char.toLowerCase()),
            ctx,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    upper(args, ctx) {
        expectArgs(args, 1, 1, "upper", ctx);
        const text = expectString(arg(args, 0), "upper", 1, ctx);
        return makeString(
            text.replace(/[a-z]/g, (char) => char.toUpperCase()),
            ctx,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    min(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "min", ctx);

        let lowest = arg(args, 0);
        let lowestValue = expectNumber(lowest, "min", 1, ctx);

        for (let index = 1; index < args.length; index += 1) {
            const candidate = arg(args, index);
            const value = expectNumber(candidate, "min", index + 1, ctx);

            if (value < lowestValue) {
                lowest = candidate;
                lowestValue = value;
            }
        }

        return lowest;
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    max(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "max", ctx);

        let highest = arg(args, 0);
        let highestValue = expectNumber(highest, "max", 1, ctx);

        for (let index = 1; index < args.length; index += 1) {
            const candidate = arg(args, index);
            const value = expectNumber(candidate, "max", index + 1, ctx);

            if (value > highestValue) {
                highest = candidate;
                highestValue = value;
            }
        }

        return highest;
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {BuiltinContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    clamp(args, ctx) {
        expectArgs(args, 3, 3, "clamp", ctx);
        const value = arg(args, 0);
        const min = arg(args, 1);
        const max = arg(args, 2);
        const valueNumber = expectNumber(value, "clamp", 1, ctx);
        const minNumber = expectNumber(min, "clamp", 2, ctx);
        const maxNumber = expectNumber(max, "clamp", 3, ctx);

        if (minNumber > maxNumber) {
            return fail(ctx, "eval.invalid-argument", {
                name: "clamp()",
                detail: "min must be less than or equal to max",
            });
        }

        if (valueNumber < minNumber) {
            return min;
        }

        if (valueNumber > maxNumber) {
            return max;
        }

        return value;
    },
};

/**
 * @param {Expression | IdentifierNode} argument
 * @param {BuiltinContext} ctx
 * @param {string} name
 * @returns {Promise<string>}
 */
async function directiveStringArg(argument, ctx, name) {
    if (argument.type === "identifier") {
        return fail(ctx, "eval.argument-type", {
            name,
            position: 1,
            expected: "a string path",
            actual: "an identifier",
        });
    }

    const value = await ctx.evaluate(argument);
    if (value.type !== "string") {
        return fail(ctx, "eval.argument-type", {
            name,
            position: 1,
            expected: "a string path",
            actual: describeValue(value),
        });
    }

    return stringValue(value);
}

/**
 * @param {KeyComponent} segment
 * @returns {string | undefined}
 */
function selectionSegmentName(segment) {
    return segment.type === "indexKey" ? undefined : keyComponentName(segment);
}

/**
 * @param {KeyPathNode} path
 * @returns {string}
 */
function describeSelectionPath(path) {
    return path.segments
        .map((segment) =>
            segment.type === "indexKey" ? `[${segment.index}]` : keyComponentName(segment),
        )
        .join(".");
}

/**
 * @param {BlockLiteralNode} root
 * @param {KeyComponent[]} segments
 * @returns {EvaluatedValue | undefined}
 */
function findImportedValue(root, segments) {
    /** @type {EvaluatedValue} */
    let current = root;

    for (const segment of segments) {
        if (segment.type === "indexKey") {
            if (current.type !== "array") {
                return undefined;
            }

            const index = segment.index < 0 ? current.values.length + segment.index : segment.index;
            if (index < 0 || index >= current.values.length) {
                return undefined;
            }

            current = /** @type {EvaluatedValue} */ (current.values[index]);
            continue;
        }

        if (current.type !== "block") {
            return undefined;
        }

        const name = keyComponentName(segment);
        const statement = current.body.find((item) => {
            if (item.type !== "keyValue") {
                return false;
            }

            const first = item.path.segments[0];
            return (
                first !== undefined && first.type !== "indexKey" && keyComponentName(first) === name
            );
        });

        if (statement?.type !== "keyValue") {
            return undefined;
        }

        current = /** @type {EvaluatedValue} */ (statement.value);
    }

    return current;
}

/**
 * @param {string} name
 * @param {ExportedVariable} variable
 * @param {BuiltinContext} ctx
 * @returns {KeyValueNode}
 */
function createImportVariable(name, variable, ctx) {
    const start = ctx.start;

    return createKeyValueNode(
        createKeyPathNode([createVariableKeyComponent(name, variable.isConstant, start)], start),
        "=",
        variable.value,
        start,
    );
}

/**
 * @param {BlockLiteralNode} selection
 * @param {BuiltinContext} ctx
 * @returns {{
 *     values: KeyPathNode[];
 *     variables: string[];
 *     rest: { name: string; isConstant: boolean } | undefined;
 * }}
 */
function readImportSelection(selection, ctx) {
    /** @type {KeyPathNode[]} */
    const values = [];
    /** @type {string[]} */
    const variables = [];
    /** @type {{ name: string; isConstant: boolean } | undefined} */
    let rest;

    for (const [index, statement] of selection.body.entries()) {
        if (statement.type === "spread") {
            const source = statement.source;
            const first = source.type === "variable" ? source.segments[0] : undefined;

            if (
                source.type !== "variable" ||
                source.segments.length !== 1 ||
                first?.type !== "variableKey"
            ) {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "a rest binding must use a variable key",
                });
            }

            if (rest !== undefined) {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "a rest binding may appear at most once",
                });
            }

            if (index !== selection.body.length - 1) {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "a rest binding must be the last item",
                });
            }

            rest = { name: first.name, isConstant: first.isConstant };
            continue;
        }

        if (statement.type !== "keyValue") {
            return fail(ctx, "eval.invalid-argument", {
                name: "@import",
                detail: "only key paths, variables, and a rest binding are allowed",
            });
        }

        const first = statement.path.segments[0];
        if (first?.type === "variableKey") {
            if (statement.path.segments.length === 1 && statement.value === null) {
                variables.push(first.name);
                continue;
            }

            return fail(ctx, "eval.invalid-argument", {
                name: "@import",
                detail: "a variable selection must be written as `$name`",
            });
        }

        if (statement.value !== null) {
            return fail(ctx, "eval.invalid-argument", {
                name: "@import",
                detail: "a value selection must be a key path without a value",
            });
        }

        if (statement.path.segments.some((segment) => segment.type === "variableKey")) {
            return fail(ctx, "eval.invalid-argument", {
                name: "@import",
                detail: "a value selection cannot contain a variable key",
            });
        }

        for (const segment of statement.path.segments) {
            if (
                segment.type === "badExpression" ||
                (segment.type === "string" &&
                    segment.chunks.some((chunk) => chunk.type === "badExpression"))
            ) {
                return fail(ctx, "eval.invalid-syntax", {});
            }

            if (segment.type === "string" && !isResolvedString(segment)) {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "a value selection cannot contain an embedded value",
                });
            }
        }

        values.push(statement.path);
    }

    return { values, variables, rest };
}

/** @type {Record<string, BuiltinDirectiveFn>} */
export const builtinDirectives = {
    /**
     * @param {(IdentifierNode | Expression)[]} args
     * @param {BuiltinContext} ctx
     * @returns {Promise<DirectiveResult>}
     */
    async import(args, ctx) {
        const [pathArg, selection] = args;

        if (args.length < 1 || args.length > 2 || pathArg === undefined) {
            return fail(ctx, "eval.argument-count", {
                name: "@import",
                expected: "1-2",
                actual: args.length,
            });
        }

        const path = await directiveStringArg(pathArg, ctx, "@import");

        const url = URL.parse(path, "file:///");
        // The base lets paths parse too, so this sees a host or scheme wherever a browser would. A
        // two-character protocol is a Windows drive letter, such as `c:`.
        if (
            url === null ||
            url.host !== "" ||
            (url.protocol !== "file:" && url.protocol.length !== 2)
        ) {
            return fail(ctx, "eval.remote-import", { specifier: path });
        }

        if (selection !== undefined && selection.type !== "block") {
            return fail(ctx, "eval.argument-type", {
                name: "@import",
                position: 2,
                expected: "a block",
                actual: describeValue(selection),
            });
        }

        const { root, exports } = await ctx.evaluateFile(path);
        /** @type {Statement[]} */
        const body = [];

        if (selection === undefined) {
            for (const statement of root.body) {
                body.push(statement);
            }

            for (const [name, variable] of exports) {
                body.push(createImportVariable(name, variable, ctx));
            }

            return createBlockLiteralNode(body, ctx.start);
        }

        const { values, variables, rest } = readImportSelection(selection, ctx);
        /** @type {Set<string>} */
        const selectedValues = new Set();

        for (const keyPath of values) {
            const value = findImportedValue(root, keyPath.segments);
            if (value === undefined) {
                return fail(ctx, "eval.undefined-key", {
                    path: describeSelectionPath(keyPath),
                });
            }

            const firstName = keyPath.segments[0];
            if (firstName !== undefined) {
                const name = selectionSegmentName(firstName);
                if (name !== undefined) {
                    selectedValues.add(name);
                }
            }

            body.push(createKeyValueNode(keyPath, "=", value, ctx.start));
        }

        /** @type {Set<string>} */
        const selectedVariables = new Set();

        for (const name of variables) {
            const variable = exports.get(name);
            if (variable === undefined) {
                return fail(ctx, "eval.not-exported", {
                    name,
                    path,
                });
            }

            selectedVariables.add(name);
            body.push(createImportVariable(name, variable, ctx));
        }

        if (rest !== undefined) {
            /** @type {Statement[]} */
            const restBody = [];

            for (const statement of root.body) {
                if (statement.type !== "keyValue") {
                    continue;
                }

                const first = statement.path.segments[0];
                const name = first === undefined ? undefined : selectionSegmentName(first);
                if (name !== undefined && selectedValues.has(name)) {
                    continue;
                }

                restBody.push(statement);
            }

            for (const [name, variable] of exports) {
                if (!selectedVariables.has(name)) {
                    restBody.push(createImportVariable(name, variable, ctx));
                }
            }

            const restPath = createKeyPathNode(
                [createVariableKeyComponent(rest.name, rest.isConstant, ctx.start)],
                ctx.start,
            );
            body.push(
                createKeyValueNode(
                    restPath,
                    "=",
                    createBlockLiteralNode(restBody, ctx.start),
                    ctx.start,
                ),
            );
        }

        return createBlockLiteralNode(body, ctx.start);
    },

    /**
     * @param {(IdentifierNode | Expression)[]} args
     * @param {BuiltinContext} ctx
     * @returns {Promise<DirectiveResult>}
     */
    async export(args, ctx) {
        const block = args[0];

        if (args.length !== 1) {
            return fail(ctx, "eval.argument-count", {
                name: "@export",
                expected: "1",
                actual: args.length,
            });
        }

        if (block === undefined || block.type !== "block") {
            return fail(ctx, "eval.argument-type", {
                name: "@export",
                position: 1,
                expected: "a block",
                actual: describeValue(block),
            });
        }

        await ctx.runVariableDeclarations(block);

        for (const statement of block.body) {
            if (statement.type !== "keyValue") {
                continue;
            }

            const first = statement.path.segments[0];
            if (first?.type !== "variableKey") {
                continue;
            }

            ctx.exportVariable(first.name, first.start);
        }

        return undefined;
    },
};

/** @type {ReadonlySet<unknown>} */
const builtins = new Set([...Object.values(builtinModifiers), ...Object.values(builtinDirectives)]);

/**
 * Built-ins are recognised by the function itself, so one registered under another name still
 * works.
 *
 * @param {unknown} fn
 * @returns {boolean}
 */
export function isBuiltin(fn) {
    return builtins.has(fn);
}
