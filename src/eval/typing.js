/* oxlint-disable no-await-in-loop -- a layout is evaluated in order, like any other block */
/**
 * @import {
 *   ArrayLiteralNode,
 *   BlockLiteralNode,
 *   Expression,
 *   KeyComponent,
 *   ResolverNode,
 *   Statement,
 *   StringLiteralNode,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   Mismatch,
 *   NumberValue,
 *   TypeKind,
 *   TypePosition
 * } from "./internal.d.ts"
 * @import {
 *   FunctionContext,
 *   ScopedContext,
 *   Value
 * } from "./types.d.ts"
 */

import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { toInteger } from "../lexer/literals.js";
import {
    codePointLength,
    compareCodePoints,
    constrainedEqual,
    describeValue,
    primitiveToString,
} from "./operations.js";
import { BlockValue, freeze, typeOf, unwrapFloat } from "./values.js";

const NUMBER_KINDS = new Set(["number", "int", "float"]);

/** How the kinds of values are named in messages. */
const KIND_NAMES = new Map([
    ["string", "a string"],
    ["number", "a number"],
    ["int", "an integer"],
    ["float", "a float"],
    ["boolean", "a boolean"],
    ["null", "null"],
    ["array", "an array"],
    ["block", "a block"],
]);

/** What a type at each position has to describe. */
const POSITION_NAMES = new Map([
    ["value", "a type that describes a value"],
    ["rest", "a type that describes a value, or `void`"],
    ["param", "a type that describes a value, or `word`"],
    ["returns", "a type that describes a value, or `void`"],
]);

/** @type {BlockValue} */
const ANY_DATA = freeze(
    new BlockValue([
        ["kind", "any"],
        ["values", null],
    ]),
);

/** @type {BlockValue} */
const VOID_DATA = freeze(new BlockValue([["kind", "void"]]));

/** @type {Record<string, Value | (() => Value)>} */
const SCALAR_DEFAULTS = { min: null, max: null, values: null };
/** @type {Record<string, Value | (() => Value)>} */
const VALUES_DEFAULTS = { values: null };
/** @type {Record<string, Value | (() => Value)>} */
const NO_DEFAULTS = {};

const KIND_DEFAULTS = {
    any: VALUES_DEFAULTS,
    string: SCALAR_DEFAULTS,
    number: SCALAR_DEFAULTS,
    int: SCALAR_DEFAULTS,
    float: SCALAR_DEFAULTS,
    boolean: VALUES_DEFAULTS,
    null: NO_DEFAULTS,
    self: NO_DEFAULTS,
    word: NO_DEFAULTS,
    void: NO_DEFAULTS,
    array: { min: null, max: null, items: () => [], rest: ANY_DATA },
    block: {
        keys: () => new BlockValue(),
        optional: () => [],
        patterns: () => [],
    },
    modifier: {
        name: null,
        desc: null,
        params: () => [],
        rest: null,
        returns: ANY_DATA,
    },
    directive: {
        name: null,
        desc: null,
        params: () => [],
        rest: null,
        returns: ANY_DATA,
        discardable: false,
    },
};

/** @type {Map<string, Map<string, Value | (() => Value)>>} */
const KIND_DETAILS = new Map(
    Object.entries(KIND_DEFAULTS).map(([kind, details]) => [
        kind,
        new Map(Object.entries(details)),
    ]),
);

/** @type {WeakSet<BlockValue>} */
const validated = new WeakSet();

/** @type {Map<TypeKind, BlockValue>} */
const DEFAULTS = new Map([
    ["any", ANY_DATA],
    ["void", VOID_DATA],
]);

validated.add(ANY_DATA);
validated.add(VOID_DATA);

/** @type {WeakMap<object, Map<string | number, { start: number }>>} */
const sourceNodes = new WeakMap();

/**
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
export async function typeDirective(args, ctx) {
    const { type, used } = await readTypeArgs(args, ctx);
    const extra = args[used];
    if (extra !== undefined) {
        ctx.fail(
            `@type: expected a type and an optional layout but found ${describeArgument(extra)} after them`,
            { code: "eval.invalid-argument", at: extra },
        );
    }
    return type;
}

/**
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<undefined>}
 */
export async function schemaDirective(args, ctx) {
    const { type, used } = await readTypeArgs(args, ctx);
    const [options, extra] = args.slice(used);
    let strict = false;
    if (options !== undefined) {
        if (options.type !== "block" || extra !== undefined) {
            const found = extra ?? options;
            ctx.fail(
                `@schema: expected a block of options after the type but found ${describeArgument(found)}`,
                { code: "eval.invalid-argument", at: found },
            );
        }
        const value = await ctx.resolve(options);
        for (const [name, entry] of value instanceof BlockValue ? value : []) {
            if (name !== "strict" || typeof entry !== "boolean") {
                ctx.fail(
                    name === "strict"
                        ? `@schema: expected \`strict\` to be a boolean but found ${describeValue(entry)}`
                        : `@schema: expected the option \`strict\` but found ${quoteLiteral(name)}`,
                    { code: "eval.invalid-argument", at: options },
                );
            }
            strict = entry;
        }
    }
    const [at] = args;
    checkPosition(type, "value", ctx, at);
    if (hasUnboundSelf(type)) {
        invalidType(ctx, "Expected `self` inside a block type but found it outside one", at);
    }
    ctx.after((block) => checkSchema(block, type, strict, ctx));
    return undefined;
}

/**
 * @param {BlockValue} type
 * @returns {boolean}
 */
function hasUnboundSelf(type) {
    switch (kindOf(type)) {
        case "self":
            return true;
        case "any": {
            const values = type.get("values");
            return (
                Array.isArray(values) &&
                values.some((item) => item instanceof BlockValue && hasUnboundSelf(item))
            );
        }
        case "array":
            return (
                arrayEntry(type, "items").some(
                    (item) => item instanceof BlockValue && hasUnboundSelf(item),
                ) || hasUnboundSelf(blockEntry(type, "rest"))
            );
        default:
            return false;
    }
}

/**
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<{ type: BlockValue; used: number }>}
 */
async function readTypeArgs(args, ctx) {
    const [base, colon, layout] = args;
    /** @type {BlockValue} */
    let type;
    if (base?.type === "word" && isKind(base.text)) {
        type = defaultTypeData(base.text);
    } else if (base?.type === "variable") {
        type = validateTypeData(await ctx.resolve(base), "type", ctx, base);
    } else {
        const found = base === undefined ? "nothing" : describeArgument(base);
        invalidType(
            ctx,
            `Expected the name of a built-in type or a variable but found ${found}`,
            base,
        );
    }
    if (colon?.type !== "word" || colon.text !== ":") {
        return { type, used: 1 };
    }
    const kind = kindOf(type);
    /** @type {BlockValue} */
    let candidate;
    if (layout?.type === "block") {
        candidate =
            kind === "block"
                ? await readBlockLayout(type, layout, ctx)
                : await readLayout(layout, ctx.scoped(), kind, new BlockValue(type), false, false);
    } else if (layout?.type === "resolver") {
        candidate = await readValuesShortForm(type, layout, ctx);
    } else if (layout?.type === "array") {
        if (kind !== "array") {
            invalidType(
                ctx,
                `Expected a block or resolver as the layout of ${describeKind(kind)} but found an array`,
                layout,
            );
        }
        candidate = await readItemsShortForm(type, layout, ctx);
    } else {
        invalidType(
            ctx,
            `Expected a block, resolver or array as the layout but found ${
                layout === undefined ? "nothing" : describeArgument(layout)
            }`,
            layout ?? colon,
        );
    }
    return { type: validateTypeData(candidate, "type", ctx, layout), used: 3 };
}

/**
 * @param {Expression} node
 * @param {TypePosition} position
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readTypeExpression(node, position, ctx) {
    /** @type {BlockValue} */
    let type;
    switch (node.type) {
        case "string":
        case "int":
        case "float":
        case "boolean": {
            const entries = defaultEntries(node.type);
            entries.set("values", [
                node.type === "string" ? plainText(node, ctx) : await ctx.resolve(node),
            ]);
            type = entries;
            break;
        }
        case "null":
            type = defaultEntries("null");
            break;
        case "block":
            type = await readBlockLayout(defaultEntries("block"), node, ctx);
            break;
        case "array":
            type = await readItemsShortForm(defaultEntries("array"), node, ctx);
            break;
        case "resolver": {
            const types = await readBranches(node, ctx);
            const [single] = types;
            type = types.length === 1 && single !== undefined ? single : union(types);
            break;
        }
        default:
            return validateTypeData(await ctx.resolve(node), position, ctx, node);
    }
    return validateTypeData(type, position, ctx, node);
}

/**
 * @param {BlockValue[]} types
 * @returns {BlockValue}
 */
function union(types) {
    if (types.every(isValueList)) {
        const kinds = new Set(types.map(kindOf));
        const [kind] = kinds;
        const merged =
            kinds.size === 1
                ? kind
                : [...kinds].every((candidate) => NUMBER_KINDS.has(candidate))
                  ? "number"
                  : undefined;
        if (merged !== undefined) {
            const entries = defaultEntries(merged);
            /** @type {Value[]} */
            const values = [];
            for (const type of types) {
                const list = type.get("values");
                if (Array.isArray(list)) {
                    values.push(...list);
                }
            }
            entries.set("values", values);
            return entries;
        }
    }
    const entries = defaultEntries("any");
    entries.set("values", types);
    return entries;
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
        types.push(await readTypeExpression(value, "value", ctx));
    }
    return types;
}

/**
 * @param {BlockValue} base
 * @param {ResolverNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readValuesShortForm(base, node, ctx) {
    const types = await readBranches(node, ctx);
    const kind = kindOf(base);
    const entries = new BlockValue(base);
    if (kind === "any") {
        entries.set("values", types);
        return entries;
    }
    if (!isScalarKind(kind)) {
        invalidType(
            ctx,
            `Expected a block as the layout of ${describeKind(kind)} but found a resolver`,
            node,
        );
    }
    /** @type {Value[]} */
    const values = [];
    for (const [index, type] of types.entries()) {
        if (!isValueList(type)) {
            invalidType(
                ctx,
                "Expected a value, or a type with a list of values and no `min` or `max`, but found a type without one",
                node.branches[index] ?? node,
            );
        }
        const list = type.get("values");
        if (Array.isArray(list)) {
            values.push(...list);
        }
    }
    entries.set("values", values);
    return entries;
}

/**
 * @param {BlockValue} base
 * @param {ArrayLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readItemsShortForm(base, node, ctx) {
    /** @type {Value[]} */
    const items = [];
    /** @type {BlockValue} */
    let rest = VOID_DATA;
    for (const [index, item] of node.values.entries()) {
        if (item.type !== "spread") {
            items.push(await readTypeExpression(item, "value", ctx));
            continue;
        }
        if (index !== node.values.length - 1) {
            invalidType(
                ctx,
                "Expected a spread only as the last item of an array type but found one before another item",
                item,
            );
        }
        rest = await readTypeExpression(item.source, "rest", ctx);
    }
    const entries = new BlockValue(base);
    entries.set("items", items);
    entries.set("rest", rest);
    return entries;
}

/**
 * @param {BlockValue} base
 * @param {BlockLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<BlockValue>}
 */
async function readBlockLayout(base, node, ctx) {
    const keys = new BlockValue(blockEntry(base, "keys"));
    const optional = new Set(
        arrayEntry(base, "optional").filter((name) => typeof name === "string"),
    );
    /** @type {Value[]} */
    const patterns = arrayEntry(base, "patterns").slice();
    for (const statement of node.body) {
        const segment = statement.type === "keyValue" ? statement.path.segments : [];
        const [key] = segment;
        if (
            statement.type !== "keyValue" ||
            statement.value === null ||
            segment.length !== 1 ||
            (key?.type !== "identifier" && key?.type !== "string")
        ) {
            let found = "invalid syntax";
            if (statement.type === "keyValue") {
                found = statement.value === null ? "a key without a type" : "a key path";
            } else if (statement.type === "spread") {
                found = "a spread";
            } else if (statement.type === "directive") {
                found = "a directive";
            }
            invalidType(
                ctx,
                `Expected a single key and its type in a block layout but found ${found}`,
                statement,
            );
        }
        if (key.type === "string" && key.chunks.some((c) => c.type === "embeddedValueChunk")) {
            if (statement.op === "?=") {
                invalidType(ctx, "Expected `=` after a pattern key but found `?=`", statement);
            }
            const pattern = await readPattern(key, ctx);
            const type = await readTypeExpression(statement.value, "value", ctx);
            const index = patterns.findIndex((existing) => {
                const parts = existing instanceof BlockValue ? existing.get("key") : undefined;
                return samePattern(Array.isArray(parts) ? parts : [], pattern);
            });

            const entries = new BlockValue();
            entries.set("key", pattern);
            entries.set("type", type);
            if (index === -1) {
                patterns.push(entries);
            } else {
                patterns[index] = entries;
            }
            continue;
        }
        const name = key.type === "identifier" ? key.name : plainText(key, ctx);
        if (name === "") {
            invalidType(ctx, "Expected a key in a block layout but found an empty one", key);
        }
        keys.set(name, await readTypeExpression(statement.value, "value", ctx));
        if (statement.op === "?=") {
            optional.add(name);
        } else {
            optional.delete(name);
        }
    }

    const entries = new BlockValue();
    entries.set("kind", "block");
    entries.set("keys", keys);
    entries.set("optional", [...optional]);
    entries.set("patterns", patterns);
    return entries;
}

/**
 * @param {StringLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<(string | BlockValue)[]>}
 */
async function readPattern(node, ctx) {
    /** @type {(string | BlockValue)[]} */
    const parts = [];
    let text = "";
    for (const chunk of node.chunks) {
        if (chunk.type === "textChunk") {
            text += chunk.text;
        } else if (chunk.type === "escapeSequenceChunk") {
            text += chunk.value;
        } else if (chunk.type === "embeddedValueChunk") {
            const type = await readTypeExpression(chunk.value, "value", ctx);
            const kind = kindOf(type);
            if (kind !== "string") {
                invalidType(
                    ctx,
                    `Expected a type of the kind \`string\` in a pattern key but found ${describeKind(kind)}`,
                    chunk,
                );
            }
            if (text !== "") {
                parts.push(text);
                text = "";
            }
            parts.push(type);
        } else {
            await ctx.resolve(chunk);
        }
    }
    if (text !== "") {
        parts.push(text);
    }
    return parts;
}

/**
 * @param {BlockLiteralNode} node
 * @param {ScopedContext} ctx
 * @param {TypeKind} kind
 * @param {BlockValue} entries
 * @param {boolean} param
 * @param {boolean} canBeOptional
 * @returns {Promise<BlockValue>}
 */
async function readLayout(node, ctx, kind, entries, param, canBeOptional) {
    /** @type {Map<string | number, { start: number }>} */
    const sources = new Map();
    const assigned = new Set();
    const details = param ? new Map() : (KIND_DETAILS.get(kind) ?? new Map());
    const names = `\`name\`, \`desc\`, \`type\`${canBeOptional ? " or `optional`" : ""}`;
    for (const statement of node.body) {
        if (statement.type === "spread") {
            const value = await ctx.resolve(statement.source);
            if (!(value instanceof BlockValue)) {
                invalidType(
                    ctx,
                    `Expected ${param ? "a parameter block" : "a block to spread into a layout"} but found ${describeValue(value)}`,
                    statement,
                );
            }
            for (const [name, entry] of param ? value : freeze(value)) {
                if (!param && !details.has(name)) {
                    unknownDetail(kind, name, ctx, statement);
                }
                entries.set(name, entry);
                sources.set(name, statement);
                assigned.add(name);
            }
            continue;
        }
        const [key] = statement.type === "keyValue" ? statement.path.segments : [];
        if (statement.type === "keyValue" && key?.type === "variableKey") {
            await ctx.run([statement]);
            continue;
        }
        const name =
            key?.type === "identifier"
                ? key.name
                : key?.type === "string"
                  ? plainText(key, ctx)
                  : "";
        if (
            statement.type !== "keyValue" ||
            statement.path.segments.length !== 1 ||
            (key?.type !== "identifier" && key?.type !== "string")
        ) {
            invalidType(
                ctx,
                param
                    ? `Expected ${names} in a parameter but found ${name === "" ? "something else" : quoteLiteral(name)}`
                    : "Expected a detail and its value in a layout but found something else",
                statement,
            );
        }
        if (param) {
            if (
                name !== "name" &&
                name !== "desc" &&
                name !== "type" &&
                !(name === "optional" && canBeOptional)
            ) {
                invalidType(
                    ctx,
                    `Expected ${names} in a parameter but found ${quoteLiteral(name)}`,
                    statement,
                );
            }
        } else if (!details.has(name)) {
            unknownDetail(kind, name, ctx, key);
        }
        if (statement.op === "?=" && assigned.has(name)) {
            continue;
        }
        assigned.add(name);
        const { value } = statement;
        entries.set(name, value === null ? true : await readDetail(name, value, kind, param, ctx));
        sources.set(name, value ?? statement);
    }
    sourceNodes.set(entries, sources);
    return entries;
}

/**
 * @param {string} name
 * @param {Expression} value
 * @param {TypeKind} kind
 * @param {boolean} param
 * @param {FunctionContext} ctx
 * @returns {Promise<Value>}
 */
async function readDetail(name, value, kind, param, ctx) {
    if (param) {
        return name === "type"
            ? readTypeExpression(value, kind === "directive" ? "param" : "value", ctx)
            : ctx.resolve(value);
    }
    if (
        value.type === "array" &&
        (name === "items" || name === "params" || (name === "values" && kind === "any"))
    ) {
        return readListDetail(kind, name, value, ctx);
    }
    if (name === "returns" && isFunctionKind(kind)) {
        return readTypeExpression(value, kind === "directive" ? "returns" : "value", ctx);
    }
    if (name === "rest" && kind === "array") {
        return readTypeExpression(value, "rest", ctx);
    }
    if (name === "rest" && isFunctionKind(kind) && value.type === "block") {
        return readLayout(value, ctx.scoped(), kind, new BlockValue(), true, false);
    }
    return ctx.resolve(value);
}

/**
 * @param {TypeKind} kind
 * @param {string} name
 * @param {ArrayLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {Promise<Value[]>}
 */
async function readListDetail(kind, name, node, ctx) {
    /** @type {Value[]} */
    const values = [];
    /** @type {Map<string | number, { start: number }>} */
    const sources = new Map();
    const params = isFunctionKind(kind);
    for (const item of node.values) {
        if (item.type === "spread") {
            const value = await ctx.resolve(item.source);
            if (!Array.isArray(value)) {
                invalidType(
                    ctx,
                    `Expected an array to spread into \`${name}\` but found ${describeValue(value)}`,
                    item,
                );
            }
            for (const entry of freeze(value)) {
                sources.set(values.length, item);
                values.push(entry);
            }
            continue;
        }
        sources.set(values.length, item);
        values.push(
            !params
                ? await readTypeExpression(item, "value", ctx)
                : item.type === "block"
                  ? await readLayout(item, ctx.scoped(), kind, new BlockValue(), true, true)
                  : await ctx.resolve(item),
        );
    }
    const list = values;
    sourceNodes.set(list, sources);
    return list;
}

/**
 * @param {BlockValue | Value[]} container
 * @param {string | number} key
 * @param {{ start: number }} fallback
 * @returns {{ start: number }}
 */
function sourceAt(container, key, fallback) {
    return sourceNodes.get(container)?.get(key) ?? fallback;
}

/**
 * @param {FunctionContext} ctx
 * @param {string} name
 * @param {string} expected
 * @param {Value} value
 * @param {{ start: number }} at
 * @returns {never}
 */
function detailError(ctx, name, expected, value, at) {
    return invalidType(
        ctx,
        `Expected \`${name}\` to be ${expected} but found ${describeValue(value)}`,
        at,
    );
}

/**
 * @param {Value} value
 * @param {TypePosition} position
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function validateTypeData(value, position, ctx, at) {
    if (!(value instanceof BlockValue)) {
        invalidType(ctx, `Expected a type but found ${describeValue(value)}`, at);
    }
    if (validated.has(value)) {
        checkPosition(value, position, ctx, at);
        return value;
    }
    const kind = value.get("kind");
    if (typeof kind !== "string" || !isKind(kind)) {
        invalidType(
            ctx,
            `Expected a type but found a block whose \`kind\` is ${
                kind === undefined
                    ? "missing"
                    : typeof kind === "string"
                      ? quoteLiteral(kind)
                      : describeValue(kind)
            }`,
            at,
        );
    }
    const details = KIND_DETAILS.get(kind) ?? new Map();
    const entries = defaultEntries(kind);
    for (const [name, entry] of value) {
        if (name === "kind") {
            continue;
        }
        const node = sourceAt(value, name, at);
        if (!details.has(name)) {
            unknownDetail(kind, name, ctx, node);
        }
        entries.set(name, normalizeDetail(kind, name, entry, ctx, node));
    }
    const data = freeze(entries);
    validateRules(data, kind, ctx, at);
    checkPosition(data, position, ctx, at);
    validated.add(data);
    return data;
}

/**
 * @param {Value} value
 * @param {string} name
 * @param {string} expected
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @param {(item: Value, at: { start: number }) => Value} map
 * @returns {Value[]}
 */
function detailList(value, name, expected, ctx, at, map) {
    if (!Array.isArray(value)) {
        detailError(ctx, name, expected, value, at);
    }
    return value.map((item, index) => map(item, sourceAt(value, index, at)));
}

/**
 * @param {TypeKind} kind
 * @param {string} name
 * @param {Value} value
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {Value}
 */
function normalizeDetail(kind, name, value, ctx, at) {
    switch (name) {
        case "min":
        case "max": {
            const counts = kind === "array" || kind === "string";
            if (
                value !== null &&
                !(counts ? isOfKind(value, "int") && Number(value) >= 0 : isOfKind(value, "number"))
            ) {
                detailError(
                    ctx,
                    name,
                    counts ? "null or an integer of at least 0" : "null or a number",
                    value,
                    at,
                );
            }
            return value;
        }
        case "values":
            if (value === null) {
                return null;
            }
            if (kind !== "any") {
                if (!Array.isArray(value)) {
                    detailError(ctx, name, "null or an array", value, at);
                }
                return value.slice();
            }
            return detailList(value, name, "null or an array of types", ctx, at, (item, node) =>
                validateTypeData(item, "value", ctx, node),
            );
        case "items":
            return detailList(value, name, "an array of types", ctx, at, (item, node) =>
                validateTypeData(item, "value", ctx, node),
            );
        case "rest":
            if (kind === "array") {
                return validateTypeData(value, "rest", ctx, at);
            }
            if (kind === "modifier" || kind === "directive") {
                return value === null ? null : validateParamData(value, kind, false, ctx, at);
            }
            return value;
        case "keys":
            if (!(value instanceof BlockValue)) {
                detailError(ctx, name, "a block of types", value, at);
            }
            return new BlockValue(
                Array.from(value, ([key, entry]) => [
                    key,
                    validateTypeData(entry, "value", ctx, sourceAt(value, key, at)),
                ]),
            );
        case "optional":
            if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
                detailError(ctx, name, "an array of strings", value, at);
            }
            {
                const names = [...new Set(value)];
                names.sort(compareCodePoints);
                return names;
            }
        case "patterns":
            return detailList(value, name, "an array of pattern keys", ctx, at, (item, node) =>
                validatePatternData(item, ctx, node),
            );
        case "name":
        case "desc":
            if (value !== null && typeof value !== "string") {
                detailError(ctx, name, "null or a string", value, at);
            }
            return value;
        case "params":
            if (!Array.isArray(value)) {
                detailError(ctx, name, "an array of parameters", value, at);
            }
            if (kind !== "modifier" && kind !== "directive") {
                return value;
            }
            return detailList(value, name, "an array of parameters", ctx, at, (item, node) =>
                validateParamData(item, kind, true, ctx, node),
            );
        case "returns":
            return validateTypeData(value, kind === "directive" ? "returns" : "value", ctx, at);
        case "discardable":
            if (typeof value !== "boolean") {
                detailError(ctx, name, "a boolean", value, at);
            }
            return value;
        default:
            return invalidType(ctx, `Unexpected detail ${quoteLiteral(name)}`, at);
    }
}

/**
 * @param {Value} value
 * @param {"modifier" | "directive"} kind
 * @param {boolean} canBeOptional
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function validateParamData(value, kind, canBeOptional, ctx, at) {
    if (!(value instanceof BlockValue)) {
        invalidType(ctx, `Expected a parameter block but found ${describeValue(value)}`, at);
    }

    const entries = new BlockValue([
        ["name", null],
        ["desc", null],
        ["type", ANY_DATA],
    ]);
    if (canBeOptional) {
        entries.set("optional", false);
    }
    for (const [name, entry] of value) {
        const node = sourceAt(value, name, at);
        if (
            name !== "name" &&
            name !== "desc" &&
            name !== "type" &&
            !(name === "optional" && canBeOptional)
        ) {
            invalidType(
                ctx,
                `Expected \`name\`, \`desc\`, \`type\`${canBeOptional ? " or `optional`" : ""} in a parameter but found ${quoteLiteral(name)}`,
                node,
            );
        }
        if (name === "type") {
            entries.set(
                "type",
                validateTypeData(entry, kind === "directive" ? "param" : "value", ctx, node),
            );
        } else if (name === "optional") {
            if (typeof entry !== "boolean") {
                detailError(ctx, name, "a boolean", entry, node);
            }
            entries.set("optional", entry);
        } else {
            if (entry !== null && typeof entry !== "string") {
                detailError(ctx, name, "null or a string", entry, node);
            }
            entries.set(name, entry);
        }
    }
    return freeze(entries);
}

/**
 * @param {Value} value
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function validatePatternData(value, ctx, at) {
    const key = value instanceof BlockValue ? value.get("key") : undefined;
    const type = value instanceof BlockValue ? value.get("type") : undefined;
    if (
        !(value instanceof BlockValue) ||
        value.size !== 2 ||
        !Array.isArray(key) ||
        type === undefined
    ) {
        invalidType(
            ctx,
            `Expected a pattern key with only \`key\` and \`type\` but found ${describeValue(value)}`,
            at,
        );
    }
    /** @type {Value[]} */
    const parts = [];
    for (const part of key) {
        const previous = parts.at(-1);
        if (typeof part === "string") {
            if (part === "" || typeof previous === "string") {
                invalidType(
                    ctx,
                    "Expected the text of a pattern key between its types, and never empty, but found other text",
                    at,
                );
            }
            parts.push(part);
            continue;
        }
        const partType = validateTypeData(part, "value", ctx, at);
        const kind = kindOf(partType);
        if (kind !== "string") {
            invalidType(
                ctx,
                `Expected a type of the kind \`string\` in a pattern key but found ${describeKind(kind)}`,
                at,
            );
        }
        parts.push(partType);
    }
    if (parts.every((part) => typeof part === "string")) {
        invalidType(
            ctx,
            `Expected a type in a pattern key but found ${parts.length === 0 ? "nothing" : "only text"}`,
            at,
        );
    }

    const entries = new BlockValue();
    entries.set("key", parts);
    entries.set("type", validateTypeData(type, "value", ctx, at));
    return freeze(entries);
}

/**
 * @param {BlockValue} data
 * @param {TypeKind} kind
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {void}
 */
function validateRules(data, kind, ctx, at) {
    if (isScalarKind(kind) || kind === "array") {
        const min = numberLimit(data, "min");
        const max = numberLimit(data, "max");
        if (min !== null && max !== null && toNumber(min) > toNumber(max)) {
            invalidType(
                ctx,
                `Expected \`min\` to be at most \`max\` (${primitiveToString(max)}) but found ${primitiveToString(min)}`,
                at,
            );
        }
    }
    if (isScalarKind(kind)) {
        const values = data.get("values");
        if (Array.isArray(values)) {
            for (const value of values) {
                if (!isOfKind(value, kind)) {
                    invalidType(
                        ctx,
                        `Expected allowed values that are ${describeKind(kind)} but found ${describeValue(value)}`,
                        at,
                    );
                }
                if (!isWithinLimits(value, data)) {
                    invalidType(
                        ctx,
                        `Expected allowed values within \`min\` and \`max\` but found ${showValue(value)}`,
                        at,
                    );
                }
            }
        }
    }
    if (kind === "array") {
        const items = arrayEntry(data, "items").length;
        const min = numberLimit(data, "min");
        const max = numberLimit(data, "max");
        if (max !== null && toNumber(max) < items) {
            invalidType(
                ctx,
                `Expected \`max\` to be at least the number of items (${items}) but found ${primitiveToString(max)}`,
                at,
            );
        }
        const rest = data.get("rest");
        if (
            rest instanceof BlockValue &&
            kindOf(rest) === "void" &&
            min !== null &&
            toNumber(min) > items
        ) {
            invalidType(
                ctx,
                `Expected \`min\` to be at most the number of items (${items}) but found ${primitiveToString(min)}`,
                at,
            );
        }
    }
    if (kind === "block") {
        const keys = blockEntry(data, "keys");
        const optional = arrayEntry(data, "optional");
        for (const name of optional) {
            if (typeof name === "string" && !keys.has(name)) {
                invalidType(
                    ctx,
                    `Expected the optional keys to have a type but found ${quoteLiteral(name)} without one`,
                    at,
                );
            }
        }
    }
    if (isFunctionKind(kind)) {
        const params = arrayEntry(data, "params");
        let optional = false;
        for (const param of params) {
            if (!(param instanceof BlockValue)) {
                continue;
            }
            const name = param.get("name");
            const isOptional = param.get("optional") === true;
            if (optional && !isOptional) {
                invalidType(
                    ctx,
                    `Expected the required parameters before the optional ones but found ${
                        typeof name === "string" ? quoteLiteral(name) : "a parameter"
                    } after one`,
                    at,
                );
            }
            optional = isOptional;
        }
    }
}

/**
 * @param {BlockValue} data
 * @param {TypePosition} position
 * @param {FunctionContext} ctx
 * @param {{ start: number } | undefined} at
 * @returns {void}
 */
function checkPosition(data, position, ctx, at) {
    const kind = kindOf(data);
    const allowed =
        position === "type" ||
        (kind === "word"
            ? position === "param"
            : kind === "void"
              ? position === "rest" || position === "returns"
              : kind !== "modifier" && kind !== "directive");
    if (!allowed) {
        invalidType(
            ctx,
            `Expected ${POSITION_NAMES.get(position)} but found ${describeKind(kind)}`,
            at,
        );
    }
}

/**
 * @param {Value[]} left
 * @param {Value[]} right
 * @returns {boolean}
 */
function samePattern(left, right) {
    return (
        left.length === right.length &&
        left.every((part, index) => {
            const other = right[index];
            return typeof part === "string" || typeof other === "string"
                ? part === other
                : part === other || typeKey(part) === typeKey(other ?? null);
        })
    );
}

/**
 * Text that is the same for equal values, whatever the order of their entries.
 *
 * @param {Value} value
 * @returns {string}
 */
function typeKey(value) {
    if (value instanceof BlockValue) {
        const entries = [...value];
        entries.sort(([left], [right]) => compareCodePoints(left, right));
        return `{${entries.map(([name, entry]) => `${JSON.stringify(name)}:${typeKey(entry)}`).join(",")}}`;
    }
    if (Array.isArray(value)) {
        return `[${value.map(typeKey).join(",")}]`;
    }
    if (typeof value === "string") {
        return JSON.stringify(value);
    }
    const primitive = unwrapFloat(value);
    if (primitive === null || typeof primitive === "object") {
        return "null";
    }
    // A large float equals the integer with the same value, which can be a bigint.
    return String(typeof primitive === "number" ? (toInteger(primitive) ?? primitive) : primitive);
}

/**
 * @param {TypeKind} kind
 * @returns {BlockValue}
 */
function defaultEntries(kind) {
    const entries = new BlockValue([["kind", kind]]);
    for (const [name, value] of KIND_DETAILS.get(kind) ?? []) {
        entries.set(name, typeof value === "function" ? value() : value);
    }
    return entries;
}

/**
 * @param {TypeKind} kind
 * @returns {BlockValue}
 */
function defaultTypeData(kind) {
    const existing = DEFAULTS.get(kind);
    if (existing !== undefined) {
        return existing;
    }
    const data = freeze(defaultEntries(kind));
    validated.add(data);
    DEFAULTS.set(kind, data);
    return data;
}

/**
 * @param {BlockValue} data
 * @returns {TypeKind}
 */
function kindOf(data) {
    return /** @type {TypeKind} */ (data.get("kind"));
}

/**
 * @param {BlockValue} data
 * @param {string} name
 * @returns {BlockValue}
 */
function blockEntry(data, name) {
    return /** @type {BlockValue} */ (data.get(name));
}

/**
 * @param {BlockValue} data
 * @param {string} name
 * @returns {Value[]}
 */
function arrayEntry(data, name) {
    return /** @type {Value[]} */ (data.get(name));
}

/**
 * @param {BlockValue} data
 * @param {string} name
 * @returns {NumberValue | null}
 */
function numberLimit(data, name) {
    const value = data.get(name);
    return value === undefined || value === null ? null : /** @type {NumberValue} */ (value);
}

/**
 * @param {string} name
 * @returns {name is TypeKind}
 */
function isKind(name) {
    return KIND_DETAILS.has(name);
}

/**
 * @param {TypeKind} kind
 * @returns {kind is "string" | "number" | "int" | "float" | "boolean"}
 */
function isScalarKind(kind) {
    return kind === "string" || kind === "boolean" || NUMBER_KINDS.has(kind);
}

/**
 * @param {TypeKind} kind
 * @returns {kind is "modifier" | "directive"}
 */
function isFunctionKind(kind) {
    return kind === "modifier" || kind === "directive";
}

/**
 * @param {BlockValue} type
 * @returns {boolean}
 */
function isValueList(type) {
    return (
        isScalarKind(kindOf(type)) &&
        Array.isArray(type.get("values")) &&
        numberLimit(type, "min") === null &&
        numberLimit(type, "max") === null
    );
}

/**
 * @param {Value} value
 * @param {TypeKind} kind
 * @returns {boolean}
 */
function isOfKind(value, kind) {
    const actual = typeOf(value);
    return actual === kind || (kind === "number" && (actual === "int" || actual === "float"));
}

/**
 * @param {Value} value
 * @param {BlockValue} type
 * @returns {boolean}
 */
function isWithinLimits(value, type) {
    const min = numberLimit(type, "min");
    const max = numberLimit(type, "max");
    if (min === null && max === null) {
        return true;
    }
    const measured = typeof value === "string" ? codePointLength(value) : unwrapFloat(value);
    if (typeof measured !== "number" && typeof measured !== "bigint") {
        return true;
    }
    return (
        (min === null || measured >= toNumber(min)) && (max === null || measured <= toNumber(max))
    );
}

/**
 * @param {NumberValue} value
 * @returns {number | bigint}
 */
function toNumber(value) {
    return /** @type {number | bigint} */ (unwrapFloat(value));
}

/**
 * @param {BlockValue} block
 * @param {BlockValue} type
 * @param {boolean} strict
 * @param {FunctionContext} ctx
 * @returns {void}
 */
function checkSchema(block, type, strict, ctx) {
    const mismatch = check(block, type, null, strict);
    if (mismatch === undefined) {
        return;
    }
    const { path, expected, found } = mismatch;
    const place =
        path.length === 0
            ? ""
            : ` at ${quoteLiteral(
                  path
                      .map((part, index) =>
                          typeof part === "number" ? `[${part}]` : index === 0 ? part : `.${part}`,
                      )
                      .join(""),
              )}`;
    ctx.fail(`Expected ${expected}${place} but found ${found}`, { code: "eval.schema-mismatch" });
}

/**
 * @param {Value} value
 * @param {BlockValue} type
 * @param {BlockValue | null} self The nearest block type around `type`
 * @param {boolean} strict
 * @returns {Mismatch | undefined}
 */
function check(value, type, self, strict) {
    const kind = kindOf(type);
    switch (kind) {
        case "any": {
            const values = type.get("values");
            if (
                values === null ||
                (Array.isArray(values) &&
                    values.some(
                        (item) =>
                            item instanceof BlockValue &&
                            check(value, item, self, strict) === undefined,
                    ))
            ) {
                return undefined;
            }
            return {
                path: [],
                expected: "a value that matches one of the types",
                found: showValue(value),
            };
        }
        case "string":
        case "number":
        case "int":
        case "float":
        case "boolean": {
            if (!isOfKind(value, kind)) {
                return { path: [], expected: describeKind(kind), found: showValue(value) };
            }
            const values = type.get("values");
            if (
                Array.isArray(values) &&
                !values.some((allowed) => constrainedEqual(allowed, value))
            ) {
                return {
                    path: [],
                    expected: `one of ${values.map((allowed) => quoteLiteral(primitiveToString(allowed))).join(", ")}`,
                    found: showValue(value),
                };
            }
            if (!isWithinLimits(value, type)) {
                return {
                    path: [],
                    expected: describeLimits(
                        { min: numberLimit(type, "min"), max: numberLimit(type, "max") },
                        kind === "string" ? "characters" : null,
                    ),
                    found:
                        typeof value === "string"
                            ? `${codePointLength(value)} characters`
                            : showValue(value),
                };
            }
            return undefined;
        }
        case "null":
            return value === null
                ? undefined
                : { path: [], expected: "null", found: showValue(value) };
        case "self":
            return self === null ? undefined : check(value, self, self, strict);
        case "array":
            return checkArray(value, type, self, strict);
        case "block":
            return checkBlock(value, type, strict);
        default:
            return undefined;
    }
}

/**
 * @param {Value} value
 * @param {BlockValue} type
 * @param {BlockValue | null} self
 * @param {boolean} strict
 * @returns {Mismatch | undefined}
 */
function checkArray(value, type, self, strict) {
    if (!Array.isArray(value)) {
        return { path: [], expected: "an array", found: showValue(value) };
    }
    const items = value;
    const itemTypes = arrayEntry(type, "items");
    const rest = blockEntry(type, "rest");
    const min = numberLimit(type, "min");
    const max = numberLimit(type, "max");
    const required = itemTypes.length;
    const restIsVoid = kindOf(rest) === "void";
    if (
        (min !== null && items.length < toNumber(min)) ||
        (max !== null && items.length > toNumber(max)) ||
        items.length < required ||
        (restIsVoid && items.length > required)
    ) {
        const limits = restIsVoid
            ? { min: required, max: required }
            : { min: min !== null && toNumber(min) > required ? min : required, max };
        return {
            path: [],
            expected: describeLimits(limits, "items"),
            found: `${items.length} items`,
        };
    }
    for (const [index, item] of items.entries()) {
        const expected = itemTypes[index];
        const mismatch = check(
            item,
            expected instanceof BlockValue ? expected : rest,
            self,
            strict,
        );
        if (mismatch !== undefined) {
            mismatch.path.unshift(index);
            return mismatch;
        }
    }
    return undefined;
}

/**
 * @param {Value} value
 * @param {BlockValue} type
 * @param {boolean} strict
 * @returns {Mismatch | undefined}
 */
function checkBlock(value, type, strict) {
    if (!(value instanceof BlockValue)) {
        return { path: [], expected: "a block", found: showValue(value) };
    }
    const keys = blockEntry(type, "keys");
    const optional = arrayEntry(type, "optional");
    const patterns = arrayEntry(type, "patterns");
    for (const [name, keyType] of keys) {
        const entry = value.get(name);
        if (entry === undefined) {
            if (optional.includes(name)) {
                continue;
            }
            return { path: [name], expected: "a value", found: "nothing" };
        }
        if (!(keyType instanceof BlockValue)) {
            continue;
        }
        const mismatch = check(entry, keyType, type, strict);
        if (mismatch !== undefined) {
            mismatch.path.unshift(name);
            return mismatch;
        }
    }
    const describesKeys = keys.size > 0 || patterns.length > 0;
    if (patterns.length === 0 && !(strict && describesKeys)) {
        return undefined;
    }
    for (const [name, entry] of value) {
        if (keys.has(name)) {
            continue;
        }
        let matched = false;
        for (const pattern of patterns) {
            if (!(pattern instanceof BlockValue)) {
                continue;
            }
            const key = pattern.get("key");
            const patternType = pattern.get("type");
            if (
                !Array.isArray(key) ||
                !(patternType instanceof BlockValue) ||
                !matchesPattern(name, key)
            ) {
                continue;
            }
            matched = true;
            const mismatch = check(entry, patternType, type, strict);
            if (mismatch !== undefined) {
                mismatch.path.unshift(name);
                return mismatch;
            }
        }
        if (strict && describesKeys && !matched) {
            return {
                path: [name],
                expected: "no key that the type does not describe",
                found: `key ${quoteLiteral(name)}`,
            };
        }
    }
    return undefined;
}

/**
 * @param {string} name
 * @param {Value[]} parts
 * @returns {boolean}
 */
function matchesPattern(name, parts) {
    const chars = Array.from(name);
    /** @type {Set<number>} */
    const failed = new Set();
    /**
     * @param {number} part
     * @param {number} position
     * @returns {boolean}
     */
    const matchFrom = (part, position) => {
        const pattern = parts[part];
        if (pattern === undefined) {
            return position === chars.length;
        }
        const memo = part * (chars.length + 1) + position;
        if (failed.has(memo)) {
            return false;
        }
        if (typeof pattern === "string") {
            const text = Array.from(pattern);
            if (
                text.every((char, offset) => chars[position + offset] === char) &&
                matchFrom(part + 1, position + text.length)
            ) {
                return true;
            }
        } else if (pattern instanceof BlockValue) {
            for (let end = position; end <= chars.length; end += 1) {
                const text = chars.slice(position, end).join("");
                if (check(text, pattern, null, false) === undefined && matchFrom(part + 1, end)) {
                    return true;
                }
            }
        }
        failed.add(memo);
        return false;
    };
    return matchFrom(0, 0);
}

/**
 * @param {{ min: NumberValue | null; max: NumberValue | null }} limits
 * @param {string | null} unit `null` for numbers
 * @returns {string}
 */
function describeLimits({ min, max }, unit) {
    const subject =
        unit === null ? "a number" : `${unit === "items" ? "an array" : "a string"} with`;
    const suffix = unit === null ? "" : ` ${unit}`;
    if (min !== null && max !== null) {
        return toNumber(min) === toNumber(max)
            ? `${subject} ${unit === null ? "equal to " : ""}${primitiveToString(min)}${suffix}`
            : `${subject} ${unit === null ? "from " : ""}${primitiveToString(min)} to ${primitiveToString(max)}${suffix}`;
    }
    return min === null
        ? `${subject} ${unit === null ? "of " : ""}at most ${primitiveToString(max)}${suffix}`
        : `${subject} ${unit === null ? "of " : ""}at least ${primitiveToString(min)}${suffix}`;
}

/**
 * @param {Value} value
 * @returns {string}
 */
function showValue(value) {
    if (typeof value === "string") {
        return `string ${quoteLiteral(value)}`;
    }
    return describeValue(value);
}

/**
 * @param {string} kind
 * @returns {string}
 */
function describeKind(kind) {
    return KIND_NAMES.get(kind) ?? `a type of the kind ${quoteLiteral(kind)}`;
}

/**
 * @param {WordNode | Expression} node
 * @returns {string}
 */
function describeArgument(node) {
    return node.type === "word" ? `word ${quoteLiteral(node.text)}` : describeNode(node);
}

/**
 * @param {StringLiteralNode} node
 * @param {FunctionContext} ctx
 * @returns {string}
 */
function plainText(node, ctx) {
    let text = "";
    for (const chunk of node.chunks) {
        if (chunk.type === "textChunk") {
            text += chunk.text;
        } else if (chunk.type === "escapeSequenceChunk") {
            text += chunk.value;
        } else {
            invalidType(
                ctx,
                "Expected a string without embedded values but found one with an embedded value",
                chunk,
            );
        }
    }
    return text;
}

/**
 * @param {string} kind
 * @param {string} name
 * @param {FunctionContext} ctx
 * @param {{ start: number }} at
 * @returns {never}
 */
function unknownDetail(kind, name, ctx, at) {
    return invalidType(
        ctx,
        `Expected a detail of the type ${quoteLiteral(kind)} but found ${quoteLiteral(name)}`,
        at,
    );
}

/**
 * @param {FunctionContext} ctx
 * @param {string} reason
 * @param {{ start: number }} [at]
 * @returns {never}
 */
function invalidType(ctx, reason, at = ctx.node) {
    return ctx.fail(reason, { code: "eval.invalid-type", at });
}
