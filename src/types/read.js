/* oxlint-disable no-await-in-loop -- a layout is evaluated in order, like any other block */
/**
 * @import {
 *   FunctionContext,
 *   Value
 * } from "../eval/index.d.ts"
 * @import {
 *   ArrayLiteralNode,
 *   BlockLiteralNode,
 *   Expression,
 *   ResolverNode,
 *   StringLiteralNode,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   Shape,
 *   TypeKind,
 *   TypePosition
 * } from "./internal.d.ts"
 */

// Reads the types written in a document. `toType` in data.js checks what is read here.

import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { toInteger } from "../lexer/literals.js";
import {
    BlockValue,
    compareCodePoints,
    describeValue,
    freeze,
    unwrapFloat,
} from "../eval/values.js";
import {
    BUILTIN_TYPES,
    PARAM,
    REST_PARAM,
    VOID,
    blockDetail,
    blocksDetail,
    describeKind,
    invalidType,
    isNumeric,
    isScalar,
    kindOf,
    limitsOf,
    optionalKeys,
    setEntryNodes,
    shapeOf,
    toPatternPart,
    toType,
    valuesOf,
} from "./data.js";

/**
 * Reads the type at the start of a directive's arguments: a built-in type or a variable, then maybe
 * a colon and a layout.
 *
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<{ type: BlockValue; rest: (WordNode | Expression)[] }>} The type and the
 *   arguments after it
 */
export async function readType(args, ctx) {
    const [base, colon, layout, ...rest] = args;
    const named = base?.type === "word" ? BUILTIN_TYPES.get(base.text) : undefined;
    const type =
        named ??
        (base?.type === "variable"
            ? toType(await ctx.resolve(base), "type", ctx, base)
            : invalidType(
                  ctx,
                  `Expected the name of a built-in type or a variable but found ${describeArgument(base)}`,
                  base,
              ));
    if (colon?.type !== "word" || colon.text !== ":") {
        return { type, rest: args.slice(1) };
    }

    const at = layout ?? colon;
    return { type: toType(await readLayout(type, layout, at, ctx), "type", ctx, at), rest };
}

/**
 * @param {BlockValue} base
 * @param {WordNode | Expression | undefined} layout
 * @param {{ start: number }} at
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readLayout(base, layout, at, ctx) {
    const kind = kindOf(base);
    switch (layout?.type) {
        case "block":
            return kind === "block"
                ? readKeys(base, layout, ctx)
                : readEntries(
                      layout,
                      new BlockValue(base),
                      shapeOf(kind),
                      ctx,
                      (name, value, inner) => readDetail(kind, name, value, inner),
                  );
        case "resolver":
            return readValues(base, layout, ctx);
        case "array":
            return kind === "array"
                ? readItems(base, layout, ctx)
                : invalidType(
                      ctx,
                      `Expected a block or resolver as the layout of ${describeKind(kind)} but found an array`,
                      at,
                  );
        default:
            return invalidType(
                ctx,
                `Expected a block, resolver or array as the layout but found ${describeArgument(layout)}`,
                at,
            );
    }
}

/**
 * Reads a type inside a layout, where literals are types too.
 *
 * @param {Expression} node
 * @param {TypePosition} position
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readNestedType(node, position, ctx) {
    /** @type {Value} */
    let type;
    switch (node.type) {
        case "string":
            type = valuesType("string", [plainText(node, ctx)]);
            break;
        case "int":
        case "float":
        case "boolean":
            type = valuesType(node.type, [await ctx.resolve(node)]);
            break;
        case "null":
            type = builtin("null");
            break;
        case "block":
            type = await readKeys(builtin("block"), node, ctx);
            break;
        case "array":
            type = await readItems(builtin("array"), node, ctx);
            break;
        case "resolver":
            type = union(await readBranches(node, ctx));
            break;
        default:
            type = await ctx.resolve(node);
    }
    return toType(type, position, ctx, node);
}

/**
 * @param {TypeKind} kind
 * @returns {BlockValue}
 */
function builtin(kind) {
    return shapeOf(kind).defaults;
}

/**
 * @param {TypeKind} kind
 * @param {Value[]} values
 * @returns {BlockValue}
 */
function valuesType(kind, values) {
    return new BlockValue([
        ["kind", kind],
        ["values", values],
    ]);
}

/**
 * @param {BlockValue} base
 * @param {Record<string, Value>} details
 * @returns {BlockValue} A copy of `base` with other details
 */
function extend(base, details) {
    const type = new BlockValue(base);
    for (const [name, value] of Object.entries(details)) {
        type.set(name, value);
    }
    return type;
}

/**
 * Combines the types of a resolver's branches. Lists of values of the same kind become one list.
 *
 * @param {BlockValue[]} types
 * @returns {BlockValue}
 */
function union(types) {
    const [first] = types;
    if (first !== undefined && types.length === 1) {
        return first;
    }

    if (first !== undefined && types.every(isValueList)) {
        const kinds = types.map(kindOf);
        const kind = kindOf(first);
        if (kinds.every((other) => other === kind)) {
            return valuesType(kind, allValues(types));
        }
        if (kinds.every(isNumeric)) {
            return valuesType("number", allValues(types));
        }
    }
    return valuesType("any", types);
}

/**
 * @param {BlockValue} type
 * @returns {boolean} Whether the type is only a list of allowed values
 */
function isValueList(type) {
    const { min, max } = limitsOf(type);
    return isScalar(kindOf(type)) && valuesOf(type) !== null && min === null && max === null;
}

/**
 * @param {BlockValue[]} types
 * @returns {Value[]}
 */
function allValues(types) {
    return types.flatMap((type) => valuesOf(type) ?? []);
}

/**
 * @param {ResolverNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue[]>}
 */
async function readBranches(node, ctx) {
    /** @type {BlockValue[]} */
    const types = [];
    for (const { condition, value } of node.branches) {
        if (condition !== undefined) {
            invalidType(
                ctx,
                "Expected a branch without a condition in a type but found one with a condition",
                condition,
            );
        }
        types.push(await readNestedType(value, "value", ctx));
    }
    return types;
}

/**
 * Reads a layout such as `("dev" | "prod")`.
 *
 * @param {BlockValue} base
 * @param {ResolverNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readValues(base, node, ctx) {
    const types = await readBranches(node, ctx);
    const kind = kindOf(base);
    if (kind === "any") {
        return extend(base, { values: types });
    }

    if (!isScalar(kind)) {
        invalidType(
            ctx,
            `Expected a block as the layout of ${describeKind(kind)} but found a resolver`,
            node,
        );
    }

    const invalid = types.findIndex((type) => !isValueList(type));
    if (invalid !== -1) {
        invalidType(
            ctx,
            "Expected a value, or a type with a list of values and no `min` or `max`, but found a type without one",
            node.branches[invalid],
        );
    }
    return extend(base, { values: allValues(types) });
}

/**
 * Reads a layout such as `[@type int, ...@type string]`.
 *
 * @param {BlockValue} base
 * @param {ArrayLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readItems(base, node, ctx) {
    /** @type {BlockValue[]} */
    const items = [];
    let rest = VOID;
    for (const [index, item] of node.values.entries()) {
        if (item.type !== "spread") {
            items.push(await readNestedType(item, "value", ctx));
            continue;
        }

        if (index !== node.values.length - 1) {
            invalidType(
                ctx,
                "Expected a spread only as the last item of an array type but found one before another item",
                item,
            );
        }
        rest = await readNestedType(item.source, "rest", ctx);
    }
    return extend(base, { items, rest });
}

/**
 * Reads the layout of a block type, where each statement is a key or pattern key and its type.
 *
 * @param {BlockValue} base
 * @param {BlockLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readKeys(base, node, ctx) {
    const keys = new BlockValue(blockDetail(base, "keys"));
    const optional = new Set(optionalKeys(base));
    const patterns = blocksDetail(base, "patterns").slice();
    for (const statement of node.body) {
        const segments = statement.type === "keyValue" ? statement.path.segments : [];
        const [key] = segments;
        if (
            statement.type !== "keyValue" ||
            statement.value === null ||
            segments.length !== 1 ||
            (key?.type !== "identifier" && key?.type !== "string")
        ) {
            const found = {
                keyValue:
                    statement.type === "keyValue" && statement.value === null
                        ? "a key without a type"
                        : "a key path",
                spread: "a spread",
                directive: "a directive",
                badStatement: "invalid syntax",
            }[statement.type];
            return invalidType(
                ctx,
                `Expected a single key and its type in a block layout but found ${found}`,
                statement,
            );
        }

        const isOptional = statement.op === "?=";
        if (key.type === "string" && key.chunks.some(({ type }) => type === "embeddedValueChunk")) {
            if (isOptional) {
                invalidType(ctx, "Expected `=` after a pattern key but found `?=`", statement);
            }

            const parts = await readPattern(key, ctx);
            const pattern = new BlockValue([
                ["key", parts],
                ["type", await readNestedType(statement.value, "value", ctx)],
            ]);
            const text = typeKey(parts);
            const index = patterns.findIndex((other) => typeKey(other.get("key") ?? null) === text);
            patterns[index === -1 ? patterns.length : index] = pattern;
            continue;
        }

        const name = key.type === "identifier" ? key.name : plainText(key, ctx);
        if (name === "") {
            invalidType(ctx, "Expected a key in a block layout but found an empty one", key);
        }

        keys.set(name, await readNestedType(statement.value, "value", ctx));
        if (isOptional) {
            optional.add(name);
        } else {
            optional.delete(name);
        }
    }
    return extend(base, { keys, optional: [...optional], patterns });
}

/**
 * Reads a pattern key such as `"x-${@type string}"`.
 *
 * @param {StringLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<Value[]>} Its texts and types
 */
async function readPattern(node, ctx) {
    /** @type {Value[]} */
    const parts = [];
    for (const chunk of node.chunks) {
        if (chunk.type === "embeddedValueChunk") {
            parts.push(toPatternPart(await readNestedType(chunk.value, "value", ctx), ctx, chunk));
            continue;
        }

        const text = chunkText(chunk);
        const previous = parts.at(-1);
        if (text === undefined) {
            // Fails, because only invalid syntax is left.
            await ctx.resolve(node);
        } else if (typeof previous === "string") {
            parts[parts.length - 1] = previous + text;
        } else if (text !== "") {
            parts.push(text);
        }
    }
    return parts;
}

/**
 * Text that is the same for equal values, whatever the order of their entries.
 *
 * @param {Value} value
 * @returns {string}
 */
function typeKey(value) {
    if (value instanceof BlockValue) {
        const entries = Array.from(
            value,
            ([name, entry]) => `${JSON.stringify(name)}:${typeKey(entry)}`,
        );
        entries.sort(compareCodePoints);
        return `{${entries.join(",")}}`;
    }

    if (Array.isArray(value)) {
        return `[${value.map(typeKey).join(",")}]`;
    }

    if (typeof value === "string") {
        return JSON.stringify(value);
    }

    // A large float equals the integer with the same value, which can be a bigint.
    const number = unwrapFloat(value);
    return String(typeof number === "number" ? (toInteger(number) ?? number) : number);
}

/**
 * Reads a block that sets the entries of a type or parameter. Variables in it are private.
 *
 * @param {BlockLiteralNode} node
 * @param {BlockValue} entries Block to add them to
 * @param {Shape} shape
 * @param {FunctionContext} outer
 * @param {(name: string, value: Expression, ctx: FunctionContext) => Promise<Value>} read
 * @returns {Promise<BlockValue>}
 */
async function readEntries(node, entries, { defaults, expected }, outer, read) {
    const ctx = outer.scoped();
    /** @type {Map<string | number, { start: number }>} */
    const nodes = new Map();
    /**
     * @param {string} name
     * @param {{ start: number }} at
     * @returns {void}
     */
    const checkName = (name, at) => {
        if (name === "kind" || !defaults.has(name)) {
            invalidType(ctx, `${expected} but found ${quoteLiteral(name)}`, at);
        }
    };

    for (const statement of node.body) {
        if (statement.type === "spread") {
            const value = await ctx.resolve(statement.source);
            if (!(value instanceof BlockValue)) {
                return invalidType(
                    ctx,
                    `Expected a block to spread into a layout but found ${describeValue(value)}`,
                    statement,
                );
            }

            for (const [name, entry] of freeze(value)) {
                checkName(name, statement);
                entries.set(name, entry);
                nodes.set(name, statement);
            }
            continue;
        }

        const [key, ...path] = statement.type === "keyValue" ? statement.path.segments : [];
        if (statement.type === "keyValue" && key?.type === "variableKey") {
            await ctx.run([statement]);
            continue;
        }

        if (
            statement.type !== "keyValue" ||
            path.length > 0 ||
            (key?.type !== "identifier" && key?.type !== "string")
        ) {
            return invalidType(ctx, `${expected} but found something else`, statement);
        }

        const name = key.type === "identifier" ? key.name : plainText(key, ctx);
        checkName(name, key);
        // `nodes` has the entries set here, and not the ones that the base type had.
        if (statement.op === "?=" && nodes.has(name)) {
            continue;
        }

        const { value } = statement;
        entries.set(name, value === null ? true : await read(name, value, ctx));
        nodes.set(name, value ?? statement);
    }

    setEntryNodes(entries, nodes);
    return entries;
}

/**
 * @param {TypeKind} kind
 * @param {string} name
 * @param {Expression} value
 * @param {FunctionContext} ctx
 * @returns {Promise<Value>}
 */
async function readDetail(kind, name, value, ctx) {
    if (name === "returns" || (name === "rest" && kind === "array")) {
        const position = kind === "modifier" ? "value" : name === "rest" ? "rest" : "returns";
        return readNestedType(value, position, ctx);
    }

    if (value.type === "array" && (name === "items" || (name === "values" && kind === "any"))) {
        return readList(name, value, ctx, (item) => readNestedType(item, "value", ctx));
    }

    if (value.type === "array" && name === "params") {
        return readList(name, value, ctx, (item) => readParam(kind, item, PARAM, ctx));
    }

    return name === "rest" ? readParam(kind, value, REST_PARAM, ctx) : ctx.resolve(value);
}

/**
 * @param {TypeKind} kind Kind of the function
 * @param {Expression} node
 * @param {Shape} shape
 * @param {FunctionContext} ctx
 * @returns {Promise<Value>}
 */
async function readParam(kind, node, shape, ctx) {
    return node.type === "block"
        ? readEntries(node, new BlockValue(), shape, ctx, (name, value, inner) =>
              name === "type"
                  ? readNestedType(value, kind === "directive" ? "param" : "value", inner)
                  : inner.resolve(value),
          )
        : ctx.resolve(node);
}

/**
 * @param {string} name
 * @param {ArrayLiteralNode} node
 * @param {FunctionContext} ctx
 * @param {(item: Expression) => Promise<Value>} read
 * @returns {Promise<Value[]>}
 */
async function readList(name, node, ctx, read) {
    /** @type {Value[]} */
    const list = [];
    /** @type {Map<string | number, { start: number }>} */
    const nodes = new Map();
    for (const item of node.values) {
        /** @type {Value} */
        const values = item.type === "spread" ? await ctx.resolve(item.source) : [await read(item)];
        if (!Array.isArray(values)) {
            return invalidType(
                ctx,
                `Expected an array to spread into \`${name}\` but found ${describeValue(values)}`,
                item,
            );
        }

        for (const value of freeze(values)) {
            nodes.set(list.length, item);
            list.push(value);
        }
    }

    setEntryNodes(list, nodes);
    return list;
}

/**
 * @param {WordNode | Expression | undefined} node
 * @returns {string}
 */
export function describeArgument(node) {
    return node === undefined ? "nothing" : describeNode(node);
}

/**
 * @param {StringLiteralNode["chunks"][number]} chunk
 * @returns {string | undefined} `undefined` for anything that is not text
 */
function chunkText(chunk) {
    return chunk.type === "textChunk"
        ? chunk.text
        : chunk.type === "escapeSequenceChunk"
          ? chunk.value
          : undefined;
}

/**
 * @param {StringLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {string}
 */
function plainText(node, ctx) {
    return node.chunks
        .map(
            (chunk) =>
                chunkText(chunk) ??
                invalidType(
                    ctx,
                    "Expected a string without embedded values but found one with an embedded value",
                    chunk,
                ),
        )
        .join("");
}
