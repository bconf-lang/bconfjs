/**
 * @import {
 *   BlockLiteralNode,
 *   Expression,
 *   IdentifierNode
 * } from "../ast/index.d.ts"
 * @import {
 *   ErrorCode,
 *   ErrorParams
 * } from "../diagnostics/types.d.ts"
 * @import {Call} from "./evaluate.js"
 * @import {
 *   InternalDirectiveFn,
 *   InternalModifierFn,
 *   Value
 * } from "./internal.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { describeValue as describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { isFloatNumberSource, parseNumericLiteral, VALID_NUMBER_REGEX } from "../lexer/utils.js";
import { evaluateStatements, undefinedVariable } from "./evaluate.js";
import { Scope } from "./scope.js";
import {
    ArrayValue,
    BlockValue,
    FloatValue,
    describeValue,
    freeze,
    primitiveToString,
} from "./values.js";

/**
 * @template {ErrorCode} C
 * @param {Call} ctx
 * @param {C} code
 * @param {ErrorParams[C]} params
 * @returns {never}
 */
function fail(ctx, code, params) {
    throw new BconfError(code, params, { loc: ctx.loc });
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
 * @param {BlockValue} block
 * @returns {[string, Value][]}
 */
function sortedEntries(block) {
    const entries = [...block.entries];
    entries.sort(compareNames);
    return entries;
}

/**
 * @param {Value[]} args
 * @param {number} min
 * @param {number} max
 * @param {string} name
 * @param {Call} ctx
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
 * @param {Value[]} args
 * @param {number} index
 * @returns {Value}
 */
function arg(args, index) {
    return /** @type {Value} */ (args[index]);
}

/**
 * @param {Value} value
 * @param {string} name
 * @param {number} position
 * @param {Call} ctx
 * @returns {string}
 */
function expectString(value, name, position, ctx) {
    if (typeof value !== "string") {
        fail(ctx, "eval.argument-type", {
            name: `${name}()`,
            position,
            expected: "a string",
            actual: describeValue(value),
        });
    }

    return value;
}

/**
 * @param {Value} value
 * @param {string} name
 * @param {number} position
 * @param {Call} ctx
 * @returns {number}
 */
function expectNumber(value, name, position, ctx) {
    if (typeof value === "number") {
        return value;
    }

    if (value instanceof FloatValue) {
        return value.value;
    }

    return fail(ctx, "eval.argument-type", {
        name: `${name}()`,
        position,
        expected: "a number",
        actual: describeValue(value),
    });
}

/**
 * @param {Value} value
 * @param {string} name
 * @param {number} position
 * @param {Call} ctx
 * @returns {boolean}
 */
function expectBoolean(value, name, position, ctx) {
    if (typeof value !== "boolean") {
        fail(ctx, "eval.argument-type", {
            name: `${name}()`,
            position,
            expected: "a boolean",
            actual: describeValue(value),
        });
    }

    return value;
}

/**
 * @param {Value} value
 * @param {string} name
 * @param {number} position
 * @param {Call} ctx
 * @returns {BlockValue}
 */
function expectBlock(value, name, position, ctx) {
    if (!(value instanceof BlockValue)) {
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
 * @param {Value} left
 * @param {Value} right
 * @returns {boolean}
 */
function constrainedEqual(left, right) {
    if (left instanceof FloatValue) {
        return right instanceof FloatValue && left.value === right.value;
    }

    // Arrays and blocks are never equal, not even to themselves.
    return left === right && (left === null || typeof left !== "object");
}

/**
 * @param {Value} value
 * @param {Call} ctx
 * @returns {{ value: number; isFloat: boolean }}
 */
function toNumber(value, ctx) {
    if (typeof value === "number") {
        return { value, isFloat: false };
    }

    if (value instanceof FloatValue) {
        return { value: value.value, isFloat: true };
    }

    if (typeof value === "boolean") {
        return { value: value ? 1 : 0, isFloat: false };
    }

    if (value === null) {
        return { value: 0, isFloat: false };
    }

    if (typeof value === "string") {
        if (!VALID_NUMBER_REGEX.test(value)) {
            return fail(ctx, "eval.invalid-conversion", {
                value: `string ${quoteLiteral(value)}`,
                target: "a number",
            });
        }

        const number = parseNumericLiteral(value);
        if (!Number.isFinite(number)) {
            return fail(ctx, "eval.invalid-conversion", {
                value: `string ${quoteLiteral(value)}`,
                target: "a number",
            });
        }

        const isFloat = isFloatNumberSource(value);
        // "-0" is the integer 0, and stays 0 when converted to a float.
        return { value: isFloat || number !== 0 ? number : 0, isFloat };
    }

    return fail(ctx, "eval.invalid-conversion", {
        value: describeValue(value),
        target: "a number",
    });
}

/** @type {Record<string, InternalModifierFn>} */
export const builtinModifiers = {
    async ref(args, ctx) {
        expectArgs(args, 1, 1, "ref", ctx);
        const path = expectString(arg(args, 0), "ref", 1, ctx);
        const value = await ctx.lookup(path);

        return value === undefined ? fail(ctx, "eval.undefined-key", { path }) : freeze(value);
    },

    async defined(args, ctx) {
        expectArgs(args, 1, 1, "defined", ctx);
        const path = expectString(arg(args, 0), "defined", 1, ctx);
        return (await ctx.lookup(path)) !== undefined;
    },

    env(args, ctx) {
        expectArgs(args, 1, 2, "env", ctx);
        const name = expectString(arg(args, 0), "env", 1, ctx);
        const fallback = args[1] === undefined ? undefined : expectString(args[1], "env", 2, ctx);
        const value = Object.hasOwn(ctx.env, name) ? ctx.env[name] : undefined;

        if (value === undefined) {
            if (fallback === undefined) {
                return fail(ctx, "eval.missing-env", { name });
            }

            return fallback;
        }

        return value;
    },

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

        return text;
    },

    number(args, ctx) {
        expectArgs(args, 1, 1, "number", ctx);
        const number = toNumber(arg(args, 0), ctx);
        return number.isFloat ? new FloatValue(number.value) : number.value;
    },

    int(args, ctx) {
        expectArgs(args, 1, 1, "int", ctx);
        const number = Math.trunc(toNumber(arg(args, 0), ctx).value);
        // Integers have no negative zero.
        return number === 0 ? 0 : number;
    },

    float(args, ctx) {
        expectArgs(args, 1, 1, "float", ctx);
        return new FloatValue(toNumber(arg(args, 0), ctx).value);
    },

    bool(args, ctx) {
        expectArgs(args, 1, 1, "bool", ctx);
        const value = arg(args, 0);

        if (typeof value === "boolean") {
            return value;
        }

        if (value === null) {
            return false;
        }

        if (typeof value === "string") {
            return value.length > 0;
        }

        if (typeof value === "number") {
            return value !== 0;
        }

        if (value instanceof FloatValue) {
            return value.value !== 0;
        }

        return fail(ctx, "eval.invalid-conversion", {
            value: describeValue(value),
            target: "a boolean",
        });
    },

    eq(args, ctx) {
        expectArgs(args, 2, 2, "eq", ctx);
        return constrainedEqual(arg(args, 0), arg(args, 1));
    },

    lt(args, ctx) {
        expectArgs(args, 2, 2, "lt", ctx);
        return expectNumber(arg(args, 0), "lt", 1, ctx) < expectNumber(arg(args, 1), "lt", 2, ctx);
    },

    gt(args, ctx) {
        expectArgs(args, 2, 2, "gt", ctx);
        return expectNumber(arg(args, 0), "gt", 1, ctx) > expectNumber(arg(args, 1), "gt", 2, ctx);
    },

    not(args, ctx) {
        expectArgs(args, 1, 1, "not", ctx);
        return !expectBoolean(arg(args, 0), "not", 1, ctx);
    },

    all(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "all", ctx);
        const values = args.map((value, index) => expectBoolean(value, "all", index + 1, ctx));
        return values.every(Boolean);
    },

    some(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "some", ctx);
        const values = args.map((value, index) => expectBoolean(value, "some", index + 1, ctx));
        return values.some(Boolean);
    },

    coalesce(args, ctx) {
        expectArgs(args, 1, Number.POSITIVE_INFINITY, "coalesce", ctx);

        for (const value of args) {
            if (value !== null) {
                return value;
            }
        }

        return fail(ctx, "eval.invalid-argument", {
            name: "coalesce()",
            detail: "requires at least one non-null argument",
        });
    },

    contains(args, ctx) {
        expectArgs(args, 2, 2, "contains", ctx);
        const source = arg(args, 0);
        const value = arg(args, 1);

        if (typeof source === "string") {
            if (typeof value !== "string") {
                return fail(ctx, "eval.argument-type", {
                    name: "contains()",
                    position: 2,
                    expected: "a string",
                    actual: describeValue(value),
                });
            }

            return source.includes(value);
        }

        if (source instanceof ArrayValue) {
            return source.items.some((item) => constrainedEqual(item, value));
        }

        return fail(ctx, "eval.argument-type", {
            name: "contains()",
            position: 1,
            expected: "a string or array",
            actual: describeValue(source),
        });
    },

    len(args, ctx) {
        expectArgs(args, 1, 1, "len", ctx);
        const value = arg(args, 0);

        if (typeof value === "string") {
            return Array.from(value).length;
        }

        if (value instanceof ArrayValue) {
            return value.items.length;
        }

        return fail(ctx, "eval.argument-type", {
            name: "len()",
            position: 1,
            expected: "a string or array",
            actual: describeValue(value),
        });
    },

    keys(args, ctx) {
        expectArgs(args, 1, 1, "keys", ctx);
        const block = expectBlock(arg(args, 0), "keys", 1, ctx);
        return new ArrayValue(sortedEntries(block).map(([name]) => name));
    },

    values(args, ctx) {
        expectArgs(args, 1, 1, "values", ctx);
        const block = expectBlock(arg(args, 0), "values", 1, ctx);
        return new ArrayValue(sortedEntries(block).map(([, value]) => value));
    },

    entries(args, ctx) {
        expectArgs(args, 1, 1, "entries", ctx);
        const block = expectBlock(arg(args, 0), "entries", 1, ctx);
        return new ArrayValue(sortedEntries(block).map((entry) => new ArrayValue(entry)));
    },

    trim(args, ctx) {
        expectArgs(args, 1, 2, "trim", ctx);
        const source = expectString(arg(args, 0), "trim", 1, ctx);
        const optionalSide = args[1];
        const side =
            optionalSide === undefined ? "both" : expectString(optionalSide, "trim", 2, ctx);

        switch (side) {
            case "start":
                return source.replace(/^\p{White_Space}+/u, "");
            case "end":
                return source.replace(/\p{White_Space}+$/u, "");
            case "both":
                return source.replace(/^\p{White_Space}+/u, "").replace(/\p{White_Space}+$/u, "");
            default:
                return fail(ctx, "eval.invalid-argument", {
                    name: "trim()",
                    detail: `side must be "start", "end", or "both" but found ${quoteLiteral(side)}`,
                });
        }
    },

    lower(args, ctx) {
        expectArgs(args, 1, 1, "lower", ctx);
        return expectString(arg(args, 0), "lower", 1, ctx).replace(/[A-Z]/g, (char) =>
            char.toLowerCase(),
        );
    },

    upper(args, ctx) {
        expectArgs(args, 1, 1, "upper", ctx);
        return expectString(arg(args, 0), "upper", 1, ctx).replace(/[a-z]/g, (char) =>
            char.toUpperCase(),
        );
    },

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
 * @param {Call} ctx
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

    if (typeof value !== "string") {
        return fail(ctx, "eval.argument-type", {
            name,
            position: 1,
            expected: "a string path",
            actual: describeValue(value),
        });
    }

    return value;
}

/**
 * Evaluates an `@export` block. A standalone `$name` exports the variable visible where `@export`
 * is called; an assignment declares a variable that only this block can see, so it never changes or
 * conflicts with one in the calling scope.
 *
 * @param {BlockLiteralNode} block
 * @param {Call} call
 * @returns {Promise<void>}
 */
async function exportVariables(block, { node: call, scope }) {
    const { exports } = scope.source;
    const exportScope = new Scope(new BlockValue(), scope, scope.source);

    /**
     * @param {{ start: number }} at
     * @param {string} detail
     * @returns {BconfError}
     */
    const invalid = (at, detail) =>
        new BconfError("eval.invalid-argument", { name: "@export", detail }, { loc: scope.at(at) });

    for (const statement of block.body) {
        if (statement.type !== "keyValue") {
            throw invalid(call, "only variables can be exported");
        }

        const { segments } = statement.path;
        const first = segments[0];
        if (first?.type !== "variableKey") {
            throw invalid(statement, "only variables can be exported");
        }

        if (statement.value !== null) {
            // oxlint-disable-next-line no-await-in-loop -- statements are evaluated in order
            await evaluateStatements([statement], exportScope);
        } else if (segments.length > 1) {
            throw invalid(statement, "a standalone export must be a single variable");
        }

        const { name } = first;
        const value = (statement.value === null ? scope : exportScope).get(name);
        if (value === undefined) {
            throw undefinedVariable(first, scope);
        }

        if (name.startsWith("$$") && exports.has(name)) {
            throw new BconfError("eval.constant-assignment", { name }, { loc: scope.at(first) });
        }

        exports.set(name, freeze(value));
    }
}

/** @type {Record<string, InternalDirectiveFn>} */
export const builtinDirectives = {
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
                actual: describeNode(selection),
            });
        }

        const { block, exports } = await ctx.evaluateFile(path);

        if (selection === undefined) {
            return new BlockValue(new Map(freeze(block).entries), new Map(exports));
        }

        /** @type {Map<string, Value>} */
        const entries = new Map();
        /** @type {Map<string, Value>} */
        const variables = new Map();
        /** @type {string | null} */
        let rest = null;

        for (const item of selection.body) {
            if (rest !== null) {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "a rest binding must be the last item",
                });
            }

            if (item.type === "spread") {
                const source = item.source;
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

                rest = first.name;
                continue;
            }

            if (item.type !== "keyValue") {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "only keys, variables, and a rest binding are allowed",
                });
            }

            const segments = item.path.segments;
            const first = segments[0];

            if (segments.length !== 1 || first === undefined || item.value !== null) {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "a selected key must be a single name without a value",
                });
            }

            if (first.type === "variableKey") {
                const variable = exports.get(first.name);

                if (variable === undefined) {
                    return fail(ctx, "eval.not-exported", { name: first.name, path });
                }

                variables.set(first.name, variable);
                continue;
            }

            if (first.type !== "identifier" && first.type !== "string") {
                return fail(ctx, "eval.invalid-argument", {
                    name: "@import",
                    detail: "a selected key must be a name",
                });
            }

            let name;
            if (first.type === "identifier") {
                name = first.name;
            } else {
                // oxlint-disable-next-line no-await-in-loop -- selection keys are evaluated in order
                const value = await ctx.evaluate(first);

                if (typeof value !== "string") {
                    return fail(ctx, "eval.invalid-argument", {
                        name: "@import",
                        detail: "a selected key must resolve to a string",
                    });
                }

                name = value;

                if (name.length === 0) {
                    return fail(ctx, "eval.empty-key", {});
                }
            }

            const selected = block.entries.get(name);

            if (selected === undefined) {
                return fail(ctx, "eval.undefined-key", { path: name });
            }

            entries.set(name, freeze(selected));
        }

        if (rest !== null) {
            /** @type {Map<string, Value>} */
            const restEntries = new Map();

            for (const [name, value] of block.entries) {
                if (!entries.has(name)) {
                    restEntries.set(name, freeze(value));
                }
            }

            /** @type {Map<string, Value>} */
            const restVariables = new Map();

            for (const [name, value] of exports) {
                if (!variables.has(name)) {
                    restVariables.set(name, value);
                }
            }

            if (rest.startsWith("$$") && variables.has(rest)) {
                return fail(ctx, "eval.constant-assignment", { name: rest });
            }

            variables.set(rest, new BlockValue(restEntries, restVariables));
        }

        return new BlockValue(entries, variables);
    },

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
                actual: describeNode(block),
            });
        }

        await exportVariables(block, ctx);
        return undefined;
    },
};
