/* oxlint-disable no-await-in-loop -- a type is evaluated in order, like any other block */
/**
 * @import {
 *   FunctionContext,
 *   Value
 * } from "../eval/types.d.ts"
 * @import {
 *   ArrayLiteralNode,
 *   BlockLiteralNode,
 *   Expression,
 *   Node,
 *   ResolverNode,
 *   StringChunk,
 *   StringLiteralNode,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {Shape} from "./internal.d.ts"
 * @import {TypeValue} from "./structure.js"
 */

// Reads the types written in a document into the data that structure.js describes.

import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { BlockValue, describeValue, primitiveToString } from "../eval/values.js";
import { literalType } from "../lexer/literals.js";
import { describeMismatch } from "./check.js";
import {
    BUILTIN_TYPES,
    InvalidType,
    SHAPES,
    findPattern,
    onlyMatchesStrings,
    toType,
} from "./structure.js";

/**
 * Reads arguments such as `array : { min = 1 } : string`: a type, then maybe details and contents.
 *
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<TypeValue>}
 */
export async function readType([node, ...rest], ctx) {
    if (node === undefined) {
        return wrongArgument("a type", node, ctx);
    }

    const type = await readExpression(node, ctx);
    return rest.length === 0
        ? type
        : readDetails(type, SHAPES.get(type.kind) ?? new Map(), rest, toType, node, ctx);
}

/**
 * Adds the details and contents in the last arguments of a directive to a copy of a block.
 *
 * @template T
 * @param {BlockValue} base
 * @param {Shape} shape The entries that `base` can have
 * @param {(WordNode | Expression)[]} args
 * @param {(value: BlockValue) => T} convert Checks the result
 * @param {WordNode | Expression} at What to report if the result is not valid
 * @param {FunctionContext} ctx
 * @returns {Promise<T>}
 */
export async function readDetails(base, shape, args, convert, at, ctx) {
    const [first, second] = args;
    const hasDetails = isWord(first, ":");
    if (!hasDetails && !isWord(first, "::")) {
        return wrongArgument("`:` or `::` after the type", first, ctx);
    }

    const result = new BlockValue(base);
    if (hasDetails) {
        // Most likely contents, which need `::` when there are no details.
        if (second === undefined || (second.type === "word" && second.value === null)) {
            return wrongArgument("a block of details after `:`", second, ctx);
        }

        const details = await ctx.resolve(second);
        if (!(details instanceof BlockValue)) {
            const reason = `Expected a block of details but found ${describeValue(details)}`;
            return invalidType(reason, second, ctx);
        }
        for (const [name, value] of details) {
            if (!shape.get(name)?.isDetail) {
                const kind = quoteLiteral(base.get("kind"));
                const reason = `Expected a detail of ${kind} but found ${quoteLiteral(name)}`;
                return invalidType(reason, findEntry(second, name), ctx);
            }
            result.set(name, value);
        }
    }

    const separator = hasDetails ? args[2] : first;
    if (separator !== undefined) {
        if (hasDetails && !isWord(separator, ":")) {
            return wrongArgument("`:` after the details", separator, ctx);
        }

        const contents = await readType(args.slice(hasDetails ? 3 : 1), ctx);
        if (!shape.has("contents")) {
            const kind = quoteLiteral(base.get("kind"));
            return invalidType(`Expected no contents for ${kind} but found some`, separator, ctx);
        }
        result.set("contents", contents);
    }
    return convertAt(convert, result, second !== undefined && hasDetails ? second : at, ctx);
}

/**
 * @param {WordNode | Expression | undefined} node
 * @param {string} text
 * @returns {boolean}
 */
function isWord(node, text) {
    return node?.type === "word" && node.text === text;
}

/**
 * Finds where a detail is written. One that comes from a variable or spread has no place of its
 * own.
 *
 * @param {Node | StringChunk} details
 * @param {string | number | undefined} name
 * @returns {{ start: number }}
 */
function findEntry(details, name) {
    /** @type {{ start: number }} */
    let found = details;
    for (const statement of details.type === "block" ? details.body : []) {
        const [key, ...rest] = statement.type === "keyValue" ? statement.path.segments : [];
        if (
            statement.type === "keyValue" &&
            key?.type === "identifier" &&
            key.name === name &&
            rest.length === 0
        ) {
            found = statement.value ?? statement;
        }
    }
    return found;
}

/**
 * Converts a value, and reports the error at a node if it is not valid.
 *
 * @template {Value} V
 * @template T
 * @param {(value: V) => T} convert
 * @param {V} value
 * @param {Node | StringChunk} at
 * @param {FunctionContext} ctx
 * @returns {T}
 */
function convertAt(convert, value, at, ctx) {
    try {
        return convert(value);
    } catch (error) {
        if (!(error instanceof InvalidType)) {
            throw error;
        }
        const { mismatch } = error;
        return invalidType(describeMismatch(mismatch), findEntry(at, mismatch.path[0]), ctx);
    }
}

/**
 * @param {string} reason
 * @param {{ start: number }} at
 * @param {FunctionContext} ctx
 * @returns {never}
 */
export function invalidType(reason, at, ctx) {
    return ctx.fail(reason, { code: "eval.invalid-type", at });
}

/**
 * @param {string} expected
 * @param {WordNode | Expression | undefined} found
 * @param {FunctionContext} ctx
 * @returns {never}
 */
export function wrongArgument(expected, found, ctx) {
    const actual = found === undefined ? "nothing" : describeNode(found);
    return ctx.fail(`${ctx.node.name}: expected ${expected} but found ${actual}`, {
        code: "eval.invalid-argument",
        at: found ?? ctx.node,
    });
}

/**
 * Reads one type, wherever it is written.
 *
 * @param {WordNode | Expression} node
 * @param {FunctionContext} ctx
 * @returns {Promise<TypeValue>}
 */
async function readExpression(node, ctx) {
    switch (node.type) {
        case "word": {
            const type = BUILTIN_TYPES.get(node.text);
            if (type === undefined && literalType(node.text) === undefined) {
                const reason = `Expected the name of a built-in type but found ${describeNode(node)}`;
                return invalidType(reason, node, ctx);
            }
            return type ?? toLiteral(await ctx.resolve(node));
        }
        case "block":
            return readBlock(node, ctx.scoped());
        case "array":
            return readArray(node, ctx);
        case "resolver":
            return readUnion(node, ctx);
        default:
            return convertAt(typeOfValue, await ctx.resolve(node), node, ctx);
    }
}

/**
 * Returns the type that a value stands for.
 *
 * @param {Value} value
 * @returns {TypeValue}
 */
function typeOfValue(value) {
    if (Array.isArray(value)) {
        return toArray(value.map(typeOfValue), null);
    }
    return value instanceof BlockValue ? toType(value) : toLiteral(value);
}

/**
 * @param {Value} value
 * @returns {TypeValue}
 */
function toLiteral(value) {
    return toType(
        new BlockValue([
            ["kind", "literal"],
            ["value", value],
        ]),
    );
}

/**
 * @param {TypeValue[]} items
 * @param {TypeValue | null} contents
 * @returns {TypeValue}
 */
function toArray(items, contents) {
    return toType(
        new BlockValue([
            ["kind", "array"],
            ["items", items],
            ["contents", contents],
        ]),
    );
}

/**
 * @param {ResolverNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<TypeValue>}
 */
async function readUnion(node, ctx) {
    /** @type {TypeValue[]} */
    const types = [];
    for (const { condition, value } of node.branches) {
        if (condition !== undefined) {
            const reason = "Expected a branch without a condition but found one with a condition";
            return invalidType(reason, condition, ctx);
        }
        types.push(await readExpression(value, ctx));
    }

    const [first] = types;
    return first !== undefined && types.length === 1
        ? first
        : toType(
              new BlockValue([
                  ["kind", "union"],
                  ["types", types],
              ]),
          );
}

/**
 * @param {ArrayLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<TypeValue>}
 */
async function readArray(node, ctx) {
    /** @type {TypeValue[]} */
    const items = [];
    /** @type {TypeValue | null} */
    let contents = null;
    for (const item of node.values) {
        if (contents !== null) {
            const reason = "Expected nothing after a spread of a type with contents but found more";
            return invalidType(reason, item, ctx);
        }

        if (item.type === "spread") {
            const source = await readSpread(item.source, "array", ctx);
            // Passing a long list as arguments runs out of stack.
            for (const type of source.items) {
                items.push(type);
            }
            ({ contents } = source);
        } else {
            items.push(await readExpression(item, ctx));
        }
    }
    return toArray(items, contents);
}

/**
 * @param {Expression} node Source of a spread in a type
 * @param {"array" | "block"} kind Kind of the type it is in
 * @param {FunctionContext} ctx
 * @returns {Promise<TypeValue>}
 */
async function readSpread(node, kind, ctx) {
    const source = await readExpression(node, ctx);
    if (source.kind !== kind) {
        const found = quoteLiteral(source.kind);
        return invalidType(`Expected a type of the kind \`${kind}\` but found ${found}`, node, ctx);
    }
    return source;
}

/**
 * Reads a block type. Each statement is a key and its type, a spread of another block type, or a
 * variable, which is private to the block.
 *
 * @param {BlockLiteralNode} node
 * @param {ReturnType<FunctionContext["scoped"]>} ctx Context for the block
 * @returns {Promise<TypeValue>}
 */
async function readBlock(node, ctx) {
    const keys = new BlockValue();
    /** @type {Set<string>} */
    const optional = new Set();
    /** @type {BlockValue[]} */
    const patterns = [];
    /** @type {TypeValue | null} */
    let contents = null;
    /**
     * @param {BlockValue} pattern
     * @returns {void}
     */
    const setPattern = (pattern) => {
        const index = findPattern(patterns, pattern.get("key") ?? null);
        patterns[index === -1 ? patterns.length : index] = pattern;
    };

    for (const statement of node.body) {
        if (statement.type === "spread") {
            const source = await readSpread(statement.source, "block", ctx);
            for (const [name, type] of source.listed) {
                keys.set(name, type);
                optional.delete(name);
            }
            for (const name of source.optional) {
                optional.add(name);
            }
            source.patterns.forEach(setPattern);
            contents = source.contents ?? contents;
            continue;
        }

        const { path, value, op } =
            statement.type === "keyValue" ? statement : { path: null, value: null, op: null };
        const segments = path?.segments ?? [];
        const [key, ...rest] = segments;
        if (
            (key?.type === "variableKey" && value !== null) ||
            // Evaluating invalid syntax fails with the same error as anywhere else.
            statement.type === "badStatement" ||
            segments.some(({ type }) => type === "badExpression")
        ) {
            await ctx.run([statement]);
            continue;
        }
        if (
            value === null ||
            rest.length > 0 ||
            !(key?.type === "identifier" || key?.type === "string")
        ) {
            const found =
                path === null
                    ? `a ${statement.type}`
                    : value === null
                      ? "a key without a type"
                      : "a key path";
            return invalidType(
                `Expected a single key and its type but found ${found}`,
                statement,
                ctx,
            );
        }

        const parts = key.type === "identifier" ? [key.name] : await readKey(key, ctx);
        const [name] = parts;
        if (parts.length === 1 && typeof name === "string") {
            keys.set(name, await readExpression(value, ctx));
            if (op === "?=") {
                optional.add(name);
            } else {
                optional.delete(name);
            }
            continue;
        }

        if (op === "?=") {
            invalidType("Expected `=` after a pattern key but found `?=`", statement, ctx);
        }
        setPattern(
            new BlockValue([
                ["key", parts],
                ["type", await readExpression(value, ctx)],
            ]),
        );
    }

    return toType(
        new BlockValue([
            ["kind", "block"],
            ["keys", keys],
            ["optional", [...optional]],
            ["patterns", patterns],
            ["contents", contents],
        ]),
    );
}

/**
 * Reads a quoted key such as `"x-${@type string}"`.
 *
 * @param {StringLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<(string | TypeValue)[]>} Its texts and types, or only one text if it is not a
 *   pattern
 */
async function readKey(node, ctx) {
    /** @type {(string | TypeValue)[]} */
    const parts = [];
    for (const chunk of node.chunks) {
        /** @type {Value} */
        let part;
        if (chunk.type === "textChunk") {
            part = chunk.text;
        } else if (chunk.type === "escapeSequenceChunk") {
            part = chunk.value;
        } else {
            part = await ctx.resolve(chunk.type === "badExpression" ? chunk : chunk.value);
        }

        if (part instanceof BlockValue) {
            const type = convertAt(toType, part, chunk, ctx);
            if (!onlyMatchesStrings(type)) {
                const reason =
                    "Expected a type that only matches strings in a key but found another";
                return invalidType(reason, chunk, ctx);
            }
            parts.push(type);
            continue;
        }

        const text = primitiveToString(part);
        if (text === undefined) {
            return ctx.fail(
                `Expected a type or primitive in a key but found ${describeValue(part)}`,
                {
                    code: "eval.type-mismatch",
                    at: chunk,
                },
            );
        }

        const previous = parts.at(-1);
        if (typeof previous === "string") {
            parts[parts.length - 1] = previous + text;
        } else if (text !== "") {
            parts.push(text);
        }
    }

    if (parts.length === 0) {
        return ctx.fail("Quoted key cannot resolve to an empty string", {
            code: "eval.invalid-key",
            at: node,
        });
    }
    return parts;
}
