/**
 * @import {
 *   BlockLiteralNode,
 *   Expression,
 *   FloatLiteralNode,
 *   IdentifierNode,
 *   IntLiteralNode,
 *   StringLiteralNode
 * } from "./types/ast.js"
 * @import {
 *   DirectiveFn,
 *   DirectiveResult,
 *   EvaluatedValue,
 *   EvaluationContext,
 *   ExportedVariable,
 *   MaybePromise,
 *   ModifierFn
 * } from "./types/evaluation.js"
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
} from "./nodes.js";
import { ErrorCode, describeValue } from "./errors.js";
import {
    isFloatNumberSource,
    isVariableShorthand,
    keyComponentName,
    parseNumericLiteral,
    primitiveToString,
    stringValue,
    VALID_NUMBER_REGEX,
} from "./utils.js";

/**
 * @param {string} value
 * @param {EvaluationContext} ctx
 * @returns {StringLiteralNode}
 */
function makeString(value, ctx) {
    return createStringLiteralNode([createTextChunk(value, ctx.loc)], false, ctx.loc);
}

/**
 * Preserves integer-ness for numeric modifiers when every operand is an integer.
 *
 * @param {EvaluatedValue[]} values
 * @param {number} result
 * @param {EvaluationContext} ctx
 * @returns {IntLiteralNode | FloatLiteralNode}
 */
function makeNumberResult(values, result, ctx) {
    return values.every((value) => value.type === "int")
        ? createIntLiteralNode(result, ctx.loc)
        : createFloatLiteralNode(result, ctx.loc);
}

/**
 * @param {EvaluatedValue[]} args
 * @param {number} min
 * @param {number} max
 * @param {string} name
 * @param {EvaluationContext} ctx
 */
function expectArgs(args, min, max, name, ctx) {
    if (args.length < min || args.length > max) {
        const expected =
            min === max
                ? `${min}`
                : max === Number.POSITIVE_INFINITY
                  ? `at least ${min}`
                  : `${min}-${max}`;
        ctx.fail(ErrorCode.EVAL_ARG_COUNT, { fn: name, expected, actual: args.length });
    }
}

/**
 * @param {EvaluatedValue[]} args
 * @param {number} index
 * @param {string} name
 * @param {EvaluationContext} ctx
 * @returns {EvaluatedValue}
 */
function arg(args, index, name, ctx) {
    const value = args[index];

    if (value === undefined) {
        return ctx.fail(ErrorCode.EVAL_ARG_MISSING, { fn: name, position: index + 1 });
    }

    return value;
}

/**
 * @param {EvaluatedValue} value
 * @param {string} name
 * @param {number} position
 * @param {EvaluationContext} ctx
 * @returns {string}
 */
function expectString(value, name, position, ctx) {
    if (value.type !== "string") {
        ctx.fail(ErrorCode.EVAL_ARG_TYPE, {
            fn: name,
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
 * @param {EvaluationContext} ctx
 * @returns {number}
 */
function expectNumber(value, name, position, ctx) {
    if (value.type !== "int" && value.type !== "float") {
        ctx.fail(ErrorCode.EVAL_ARG_TYPE, {
            fn: name,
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
 * @param {EvaluationContext} ctx
 * @returns {boolean}
 */
function expectBoolean(value, name, position, ctx) {
    if (value.type !== "boolean") {
        ctx.fail(ErrorCode.EVAL_ARG_TYPE, {
            fn: name,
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
 * @param {EvaluationContext} ctx
 * @returns {BlockLiteralNode}
 */
function expectBlock(value, name, position, ctx) {
    if (value.type !== "block") {
        ctx.fail(ErrorCode.EVAL_ARG_TYPE, {
            fn: name,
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
 * @param {EvaluationContext} ctx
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
                return ctx.fail(ErrorCode.EVAL_NUMBER_INVALID_STRING, { value: source });
            }

            const number = parseNumericLiteral(source);
            if (!Number.isFinite(number)) {
                return ctx.fail(ErrorCode.EVAL_NUMBER_INVALID_STRING, { value: source });
            }

            return { value: number, isFloat: isFloatNumberSource(source) };
        }
        default:
            return ctx.fail(ErrorCode.EVAL_VALUE_CONVERSION, {
                actual: describeValue(value),
                target: "a number",
            });
    }
}

/** @type {Record<string, ModifierFn>} */
export const builtinModifiers = {
    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    ref(args, ctx) {
        expectArgs(args, 1, 1, "ref", ctx);
        return ctx.resolveKeyPath(expectString(arg(args, 0, "ref", ctx), "ref", 1, ctx));
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    defined(args, ctx) {
        expectArgs(args, 1, 1, "defined", ctx);
        return ctx
            .hasKeyPath(expectString(arg(args, 0, "defined", ctx), "defined", 1, ctx))
            .then((defined) => createBooleanLiteralNode(defined, ctx.loc));
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    env(args, ctx) {
        expectArgs(args, 1, 1, "env", ctx);
        const name = expectString(arg(args, 0, "env", ctx), "env", 1, ctx);
        const value = ctx.env[name];

        if (value === undefined) {
            return ctx.fail(ErrorCode.EVAL_ENV_MISSING, { name });
        }

        return makeString(value, ctx);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    string(args, ctx) {
        expectArgs(args, 1, 1, "string", ctx);
        const value = arg(args, 0, "string", ctx);
        const text = primitiveToString(value);

        if (text === undefined) {
            return ctx.fail(ErrorCode.EVAL_VALUE_CONVERSION, {
                actual: describeValue(value),
                target: "a string",
            });
        }

        return makeString(text, ctx);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    number(args, ctx) {
        expectArgs(args, 1, 1, "number", ctx);
        const number = toNumber(arg(args, 0, "number", ctx), ctx);
        return number.isFloat
            ? createFloatLiteralNode(number.value, ctx.loc)
            : createIntLiteralNode(number.value, ctx.loc);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    int(args, ctx) {
        expectArgs(args, 1, 1, "int", ctx);
        return createIntLiteralNode(
            Math.trunc(toNumber(arg(args, 0, "int", ctx), ctx).value),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    float(args, ctx) {
        expectArgs(args, 1, 1, "float", ctx);
        return createFloatLiteralNode(toNumber(arg(args, 0, "float", ctx), ctx).value, ctx.loc);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    bool(args, ctx) {
        expectArgs(args, 1, 1, "bool", ctx);
        const value = arg(args, 0, "bool", ctx);

        switch (value.type) {
            case "boolean":
                return value;
            case "null":
                return createBooleanLiteralNode(false, ctx.loc);
            case "string":
                return createBooleanLiteralNode(stringValue(value).length > 0, ctx.loc);
            case "int":
            case "float":
                return createBooleanLiteralNode(value.value !== 0, ctx.loc);
            default:
                return ctx.fail(ErrorCode.EVAL_VALUE_CONVERSION, {
                    actual: describeValue(value),
                    target: "a boolean",
                });
        }
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    eq(args, ctx) {
        expectArgs(args, 2, 2, "eq", ctx);
        return createBooleanLiteralNode(
            constrainedEqual(arg(args, 0, "eq", ctx), arg(args, 1, "eq", ctx)),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    lt(args, ctx) {
        expectArgs(args, 2, 2, "lt", ctx);
        return createBooleanLiteralNode(
            expectNumber(arg(args, 0, "lt", ctx), "lt", 1, ctx) <
                expectNumber(arg(args, 1, "lt", ctx), "lt", 2, ctx),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    gt(args, ctx) {
        expectArgs(args, 2, 2, "gt", ctx);
        return createBooleanLiteralNode(
            expectNumber(arg(args, 0, "gt", ctx), "gt", 1, ctx) >
                expectNumber(arg(args, 1, "gt", ctx), "gt", 2, ctx),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    not(args, ctx) {
        expectArgs(args, 1, 1, "not", ctx);
        return createBooleanLiteralNode(
            !expectBoolean(arg(args, 0, "not", ctx), "not", 1, ctx),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    all(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "all", ctx);
        return createBooleanLiteralNode(
            args.every((value, index) => expectBoolean(value, "all", index + 1, ctx)),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    some(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "some", ctx);
        return createBooleanLiteralNode(
            args.some((value, index) => expectBoolean(value, "some", index + 1, ctx)),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    coalesce(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "coalesce", ctx);

        for (const value of args) {
            if (value.type !== "null") {
                return value;
            }
        }

        return ctx.fail(ErrorCode.EVAL_COALESCE_NO_NON_NULL);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    contains(args, ctx) {
        expectArgs(args, 2, 2, "contains", ctx);
        const source = arg(args, 0, "contains", ctx);
        const value = arg(args, 1, "contains", ctx);

        if (source.type === "string") {
            if (value.type !== "string") {
                return ctx.fail(ErrorCode.EVAL_CONTAINS_VALUE_TYPE, {
                    actual: describeValue(value),
                });
            }
            return createBooleanLiteralNode(
                stringValue(source).includes(stringValue(value)),
                ctx.loc,
            );
        }

        if (source.type === "array") {
            const values = /** @type {EvaluatedValue[]} */ (source.values);
            return createBooleanLiteralNode(
                values.some((item) => constrainedEqual(item, value)),
                ctx.loc,
            );
        }

        return ctx.fail(ErrorCode.EVAL_CONTAINS_SOURCE_TYPE, {
            actual: describeValue(source),
        });
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    len(args, ctx) {
        expectArgs(args, 1, 1, "len", ctx);
        const value = arg(args, 0, "len", ctx);

        if (value.type === "string") {
            return createIntLiteralNode(Array.from(stringValue(value)).length, ctx.loc);
        }

        if (value.type === "array") {
            return createIntLiteralNode(value.values.length, ctx.loc);
        }

        return ctx.fail(ErrorCode.EVAL_LEN_SOURCE_TYPE, { actual: describeValue(value) });
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    keys(args, ctx) {
        expectArgs(args, 1, 1, "keys", ctx);
        const block = expectBlock(arg(args, 0, "keys", ctx), "keys", 1, ctx);
        const values = block.body
            .filter((statement) => statement.type === "keyValue")
            .map((statement) => {
                const segment = statement.path.segments[0];
                return makeString(segment === undefined ? "" : keyComponentName(segment), ctx);
            });

        return createArrayLiteralNode(values, ctx.loc);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    values(args, ctx) {
        expectArgs(args, 1, 1, "values", ctx);
        const block = expectBlock(arg(args, 0, "values", ctx), "values", 1, ctx);
        return createArrayLiteralNode(
            block.body
                .filter((statement) => statement.type === "keyValue")
                .map((statement) => statement.value),
            ctx.loc,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    entries(args, ctx) {
        expectArgs(args, 1, 1, "entries", ctx);
        const block = expectBlock(arg(args, 0, "entries", ctx), "entries", 1, ctx);
        const values = block.body
            .filter((statement) => statement.type === "keyValue")
            .map((statement) => {
                const segment = statement.path.segments[0];
                return createArrayLiteralNode(
                    [
                        makeString(segment === undefined ? "" : keyComponentName(segment), ctx),
                        statement.value,
                    ],
                    ctx.loc,
                );
            });

        return createArrayLiteralNode(values, ctx.loc);
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    trim(args, ctx) {
        expectArgs(args, 1, 2, "trim", ctx);
        const source = expectString(arg(args, 0, "trim", ctx), "trim", 1, ctx);
        const optionalSide = args[1];
        const side =
            optionalSide === undefined ? "both" : expectString(optionalSide, "trim", 2, ctx);

        switch (side) {
            case "start":
                return makeString(source.trimStart(), ctx);
            case "end":
                return makeString(source.trimEnd(), ctx);
            case "both":
                return makeString(source.trim(), ctx);
            default:
                return ctx.fail(ErrorCode.EVAL_TRIM_SIDE, { value: side });
        }
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    lower(args, ctx) {
        expectArgs(args, 1, 1, "lower", ctx);
        return makeString(
            expectString(arg(args, 0, "lower", ctx), "lower", 1, ctx).toLowerCase(),
            ctx,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    upper(args, ctx) {
        expectArgs(args, 1, 1, "upper", ctx);
        return makeString(
            expectString(arg(args, 0, "upper", ctx), "upper", 1, ctx).toUpperCase(),
            ctx,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    min(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "min", ctx);
        return makeNumberResult(
            args,
            Math.min(...args.map((value, index) => expectNumber(value, "min", index + 1, ctx))),
            ctx,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    max(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "max", ctx);
        return makeNumberResult(
            args,
            Math.max(...args.map((value, index) => expectNumber(value, "max", index + 1, ctx))),
            ctx,
        );
    },

    /**
     * @param {EvaluatedValue[]} args
     * @param {EvaluationContext} ctx
     * @returns {MaybePromise<EvaluatedValue>}
     */
    clamp(args, ctx) {
        expectArgs(args, 3, 3, "clamp", ctx);
        const value = expectNumber(arg(args, 0, "clamp", ctx), "clamp", 1, ctx);
        const min = expectNumber(arg(args, 1, "clamp", ctx), "clamp", 2, ctx);
        const max = expectNumber(arg(args, 2, "clamp", ctx), "clamp", 3, ctx);
        return makeNumberResult(args, Math.min(Math.max(value, min), max), ctx);
    },
};

/**
 * @param {Expression | IdentifierNode} argument
 * @param {EvaluationContext} ctx
 * @param {string} name
 * @returns {Promise<string>}
 */
async function directiveStringArg(argument, ctx, name) {
    if (argument.type === "identifier") {
        return ctx.fail(ErrorCode.EVAL_DIRECTIVE_PATH_ARGUMENT, { name });
    }

    const value = await ctx.resolve(argument);
    if (value.type !== "string") {
        return ctx.fail(ErrorCode.EVAL_DIRECTIVE_PATH_ARGUMENT, { name });
    }

    return stringValue(value);
}

/**
 * @param {BlockLiteralNode} block
 * @returns {{ target: string; source: string }[]}
 */
function importSelection(block) {
    /** @type {{ target: string; source: string }[]} */
    const selection = [];

    for (const statement of block.body) {
        if (statement.type !== "keyValue") {
            continue;
        }

        const target = statement.path.segments[0];
        if (target?.type !== "variableKey" || statement.path.segments.length !== 1) {
            continue;
        }

        if (isVariableShorthand(statement)) {
            selection.push({ target: target.name, source: target.name });
            continue;
        }

        if (statement.value.type !== "variable") {
            continue;
        }

        const source = statement.value.segments[0];
        if (source?.type !== "variableKey" || statement.value.segments.length !== 1) {
            continue;
        }

        selection.push({ target: target.name, source: source.name });
    }

    return selection;
}

/** @type {Record<string, DirectiveFn>} */
export const builtinDirectives = {
    /**
     * @param {(IdentifierNode | Expression)[]} args
     * @param {EvaluationContext} ctx
     * @returns {Promise<DirectiveResult>}
     */
    async extends(args, ctx) {
        const [pathArg] = args;

        if (args.length !== 1 || pathArg === undefined) {
            return ctx.fail(ErrorCode.EVAL_EXTENDS_ARG_COUNT);
        }

        const path = await directiveStringArg(pathArg, ctx, "@extends");
        const { root } = await ctx.evaluateFile(path);
        return root;
    },

    /**
     * @param {(IdentifierNode | Expression)[]} args
     * @param {EvaluationContext} ctx
     * @returns {Promise<DirectiveResult>}
     */
    async import(args, ctx) {
        const [pathArg, selection] = args;

        if (args.length < 1 || args.length > 2 || pathArg === undefined) {
            return ctx.fail(ErrorCode.EVAL_IMPORT_ARG_COUNT);
        }

        const path = await directiveStringArg(pathArg, ctx, "@import");

        if (selection !== undefined && selection.type !== "block") {
            return ctx.fail(ErrorCode.EVAL_IMPORT_SELECTION_TYPE, {
                actual: selection.type,
            });
        }

        const { exports } = await ctx.evaluateFile(path);
        /** @type {{ target: string; source: ExportedVariable }[]} */
        const selected = [];

        if (selection === undefined) {
            for (const [name, value] of exports) {
                selected.push({ target: name, source: value });
            }
        } else {
            for (const entry of importSelection(selection)) {
                const exported = exports.get(entry.source);
                if (exported === undefined) {
                    return ctx.fail(ErrorCode.EVAL_IMPORT_NOT_EXPORTED, {
                        name: entry.source,
                        path,
                    });
                }
                selected.push({ target: entry.target, source: exported });
            }
        }

        return createBlockLiteralNode(
            selected.map((entry) =>
                createKeyValueNode(
                    createKeyPathNode(
                        [
                            createVariableKeyComponent(
                                entry.target,
                                entry.target.startsWith("$$"),
                                ctx.loc,
                            ),
                        ],
                        ctx.loc,
                    ),
                    "=",
                    entry.source.value,
                    ctx.loc,
                ),
            ),
            ctx.loc,
        );
    },

    /**
     * @param {(IdentifierNode | Expression)[]} args
     * @param {EvaluationContext} ctx
     * @returns {Promise<DirectiveResult>}
     */
    async export(args, ctx) {
        const block = args[0];

        if (args.length !== 1 || block === undefined || block.type !== "block") {
            return ctx.fail(ErrorCode.EVAL_EXPORT_ARGUMENT);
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

            ctx.exportVariable(first.name, first.loc);
        }

        return undefined;
    },
};
