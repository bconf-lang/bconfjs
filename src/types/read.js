/* oxlint-disable no-await-in-loop -- a type is evaluated in order, like any other block */
/**
 * @import {
 *   FunctionContext,
 *   Value
 * } from "../eval/types.d.ts"
 * @import {
 *   Item,
 *   MarkedValue
 * } from "../eval/values.js"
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
 * @import {TypeValue} from "./structure.js"
 */

// Reads the types written in a document into the data that structure.js describes.

import { quoteLiteral } from "../diagnostics/utils.js";
import { describeNode, findEntry } from "../eval/arguments.js";
import {
    BlockValue,
    collect,
    join,
    primitiveToString,
    readItem,
    readKey,
    shownText,
    unmark,
    writeItem,
    writeValue,
} from "../eval/values.js";
import { literalType } from "../lexer/literals.js";
import { describeMismatch, writeAllowed } from "./check.js";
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
    return rest.length === 0 ? type : readDetails(type, rest, node, ctx);
}

/**
 * Adds the details and contents in the last arguments to a copy of a type.
 *
 * @param {TypeValue} base
 * @param {(WordNode | Expression)[]} args
 * @param {WordNode | Expression} at What to report if the result is not valid
 * @param {FunctionContext} ctx
 * @returns {Promise<TypeValue>}
 */
async function readDetails(base, args, at, ctx) {
    const [first, second] = args;
    const hasDetails = isWord(first, ":");
    if (!hasDetails && !isWord(first, "::")) {
        return wrongArgument("`:` or `::` after the type", first, ctx);
    }

    const shape = SHAPES.get(base.kind);
    const result = new BlockValue(base);
    if (hasDetails) {
        // Most likely contents, which need `::` when there are no details.
        if (second === undefined || (second.type === "word" && second.value === null)) {
            return wrongArgument("a block of details", second, ctx);
        }

        const item = await ctx.resolveMarked(second);
        const details = item.value;
        if (!(details instanceof BlockValue)) {
            return invalidType(`Expected \`block\`, found ${writeValue(item)}`, second, ctx);
        }
        for (const name of details.keys()) {
            if (!shape?.get(name)?.isDetail) {
                const reason = `Unknown detail ${quoteLiteral(shownText(readKey(item, name)))} of ${writeAllowed(base)}`;
                return invalidType(reason, findEntry(second, name), ctx);
            }
            writeItem(result, name, readItem(item, name) ?? null);
        }
    }

    const separator = hasDetails ? args[2] : first;
    if (separator !== undefined) {
        if (hasDetails && !isWord(separator, ":")) {
            return wrongArgument("`:`", separator, ctx);
        }

        const contents = await readType(args.slice(hasDetails ? 3 : 1), ctx);
        if (!shape?.has("contents")) {
            return invalidType(`${writeAllowed(base)} cannot have contents`, separator, ctx);
        }
        result.set("contents", contents);
    }
    return convertAt(toType, result, second !== undefined && hasDetails ? second : at, ctx);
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
 * Converts a value, and reports the error at a node if it is not valid.
 *
 * @param {(item: Item) => TypeValue} convert
 * @param {Item} item
 * @param {Node | StringChunk} at
 * @param {FunctionContext} ctx
 * @returns {TypeValue}
 */
function convertAt(convert, item, at, ctx) {
    try {
        return convert(item);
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
function wrongArgument(expected, found, ctx) {
    const actual = found === undefined ? "nothing" : describeNode(found);
    return ctx.fail(`Expected ${expected}, found ${actual}`, {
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
                return invalidType(`Unknown type ${quoteLiteral(node.text)}`, node, ctx);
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
            return convertAt(typeOfValue, await ctx.resolveMarked(node), node, ctx);
    }
}

/**
 * Returns the type that a value stands for.
 *
 * @param {Item} item
 * @returns {TypeValue}
 */
function typeOfValue(item) {
    const value = unmark(item);
    if (Array.isArray(value)) {
        return toArray(
            value.map((_, index) => typeOfValue(readItem(item, index) ?? null)),
            null,
        );
    }
    return value instanceof BlockValue ? toType(item) : toLiteral(item);
}

/**
 * @param {Item} item
 * @returns {TypeValue}
 */
function toLiteral(item) {
    const data = new BlockValue([["kind", "literal"]]);
    writeItem(data, "value", item);
    return toType(data);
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
            return invalidType("A union branch cannot have a condition", condition, ctx);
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
            const reason = "Nothing can follow a spread of a type with contents";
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
        return invalidType(`Expected a type of kind \`${kind}\`, found ${found}`, node, ctx);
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
                writeItem(keys, readKey(source.listed, name), type);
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
                statement.type === "directive"
                    ? `directive ${quoteLiteral(statement.name)}`
                    : value === null
                      ? "a key without a type"
                      : "a key path";
            return invalidType(`Expected a key with a type, found ${found}`, statement, ctx);
        }

        const parts = key.type === "identifier" ? [key.name] : await readParts(key, ctx);
        const [first = ""] = parts;
        const name = unmark(first);
        if (parts.length === 1 && typeof name === "string") {
            writeItem(
                keys,
                /** @type {string | MarkedValue} */ (first),
                await readExpression(value, ctx),
            );
            if (op === "?=") {
                optional.add(name);
            } else {
                optional.delete(name);
            }
            continue;
        }

        if (op === "?=") {
            invalidType("Expected `=`, found `?=`", statement, ctx);
        }
        setPattern(
            new BlockValue([
                ["key", collect(parts)],
                ["type", await readExpression(value, ctx)],
            ]),
        );
    }

    return toType(
        new BlockValue([
            ["kind", "block"],
            ["keys", keys],
            ["optional", collect(Array.from(optional, (name) => readKey(keys, name)))],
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
 * @returns {Promise<Item[]>} Its texts and types, or only one text if it is not a pattern
 */
async function readParts(node, ctx) {
    /** @type {Item[]} */
    const parts = [];
    for (const chunk of node.chunks) {
        /** @type {Item} */
        let part;
        if (chunk.type === "textChunk") {
            part = chunk.text;
        } else if (chunk.type === "escapeSequenceChunk") {
            part = chunk.value;
        } else {
            part = await ctx.resolveMarked(chunk.type === "badExpression" ? chunk : chunk.value);
        }

        if (unmark(part) instanceof BlockValue) {
            const type = convertAt(toType, part, chunk, ctx);
            if (!onlyMatchesStrings(type)) {
                return invalidType("A type in a key must only match strings", chunk, ctx);
            }
            parts.push(type);
            continue;
        }

        const text = primitiveToString(unmark(part));
        if (text === undefined) {
            return ctx.fail(`Expected a type or a primitive, found ${writeValue(part)}`, {
                code: "eval.type-mismatch",
                at: chunk,
            });
        }

        const previous = parts.at(-1);
        if (previous !== undefined && typeof unmark(previous) === "string") {
            parts[parts.length - 1] = join(previous, part);
        } else if (text !== "") {
            parts.push(join("", part));
        }
    }

    if (parts.length === 0) {
        return ctx.fail("A key cannot be an empty string", {
            code: "eval.invalid-key",
            at: node,
        });
    }
    return parts;
}
