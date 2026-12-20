/* oxlint-disable no-await-in-loop -- a layout is evaluated in order, like any other block */
/**
 * @import {
 *   ArrayLiteralNode,
 *   BlockLiteralNode,
 *   Expression,
 *   ResolverNode,
 *   StringLiteralNode,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   Call,
 *   NumberValue,
 *   TypeKind,
 *   TypePosition,
 *   Value
 * } from "./internal.d.ts"
 * @import {FunctionContext} from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { evaluate, evaluateStatements } from "./evaluate.js";
import { internalCall } from "./functions.js";
import { Scope } from "./scope.js";
import {
    ArrayValue,
    BlockValue,
    FloatValue,
    codePointLength,
    compareCodePoints,
    constrainedEqual,
    describeValue,
    freeze,
    primitiveToString,
} from "./values.js";

/** The details of each kind, in the order type data lists them after `kind`. */
const DETAILS = new Map([
    ["any", ["values"]],
    ["string", ["min", "max", "values"]],
    ["number", ["min", "max", "values"]],
    ["int", ["min", "max", "values"]],
    ["float", ["min", "max", "values"]],
    ["boolean", ["values"]],
    ["null", []],
    ["self", []],
    ["word", []],
    ["void", []],
    ["array", ["min", "max", "items", "rest"]],
    ["block", ["keys", "optional", "patterns"]],
    ["modifier", ["name", "desc", "params", "rest", "returns"]],
    ["directive", ["name", "desc", "params", "rest", "returns", "discardable"]],
]);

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
    new BlockValue(
        new Map([
            ["kind", "any"],
            ["values", null],
        ]),
    ),
);

/** @type {BlockValue} */
const VOID_DATA = freeze(new BlockValue(new Map([["kind", "void"]])));

/**
 * Frozen type data blocks that are already validated.
 *
 * @type {WeakSet<BlockValue>}
 */
const validated = new WeakSet();

/** @type {Map<TypeKind, BlockValue>} */
const DEFAULTS = new Map([
    ["any", ANY_DATA],
    ["void", VOID_DATA],
]);

validated.add(ANY_DATA);
validated.add(VOID_DATA);

/**
 * `@type <type> [: layout]`
 *
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} context
 * @returns {Promise<BlockValue>}
 */
export async function typeDirective(args, context) {
    const call = internalCall(context);
    const { type, used } = await readTypeArgs(args, call);
    const extra = args[used];

    if (extra !== undefined) {
        throw new BconfError(
            "eval.invalid-argument",
            `@type: expected a type and an optional layout but found ${describeArgument(extra)} after them`,
            { loc: call.scope.at(extra) },
        );
    }

    return type;
}

/**
 * Reads `<type> [: layout]` from the start of the arguments of `@type`.
 *
 * @param {(WordNode | Expression)[]} args
 * @param {Call} call
 * @returns {Promise<{ type: BlockValue; used: number }>}
 */
async function readTypeArgs(args, call) {
    const [base, colon, layout] = args;
    const { scope } = call;
    /** @type {BlockValue} */
    let type;

    if (base?.type === "word" && isKind(base.text)) {
        type = defaultTypeData(base.text);
    } else if (base?.type === "variable") {
        type = validateTypeData(await evaluate(base, scope), "type", call, base);
    } else {
        const found = base === undefined ? "nothing" : describeArgument(base);
        throw invalidType(
            call,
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

    switch (layout?.type) {
        case "block":
            candidate =
                kind === "block"
                    ? await readBlockLayout(type, layout, call, scope)
                    : await readDetailsLayout(type, layout, call);
            break;
        case "resolver":
            candidate = await readValuesShortForm(type, layout, call, scope);
            break;
        case "array":
            if (kind !== "array") {
                throw invalidType(
                    call,
                    `Expected a block or resolver as the layout of ${describeKind(kind)} but found an array`,
                    layout,
                );
            }
            candidate = await readItemsShortForm(type, layout, call, scope);
            break;
        default:
            throw invalidType(
                call,
                `Expected a block, resolver or array as the layout but found ${
                    layout === undefined ? "nothing" : describeArgument(layout)
                }`,
                layout ?? colon,
            );
    }

    return { type: validateTypeData(candidate, "type", call, layout), used: 3 };
}

/**
 * Reads a type where one is expected inside another type. A literal describes itself, and anything
 * else is evaluated and has to be type data.
 *
 * @param {Expression} node
 * @param {TypePosition} position
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockValue>}
 */
async function readTypeExpression(node, position, call, scope) {
    /** @type {BlockValue} */
    let type;

    switch (node.type) {
        case "string": {
            const entries = defaultEntries("string");
            entries.set("values", new ArrayValue([plainText(node, call)]));
            type = new BlockValue(entries);
            break;
        }
        case "int":
        case "float":
        case "boolean": {
            const entries = defaultEntries(node.type);
            entries.set("values", new ArrayValue([await evaluate(node, scope)]));
            type = new BlockValue(entries);
            break;
        }
        case "null":
            type = new BlockValue(defaultEntries("null"));
            break;
        case "block":
            type = await readBlockLayout(defaultCandidate("block"), node, call, scope);
            break;
        case "array":
            type = await readItemsShortForm(defaultCandidate("array"), node, call, scope);
            break;
        case "resolver": {
            const types = await readBranches(node, call, scope);
            type = types.length === 1 ? /** @type {BlockValue} */ (types[0]) : union(types);
            break;
        }
        default:
            return validateTypeData(await evaluate(node, scope), position, call, node);
    }

    return validateTypeData(type, position, call, node);
}

/**
 * The most specific type that matches what any of the types match.
 *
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
                const list = type.entries.get("values");
                if (list instanceof ArrayValue) {
                    values.push(...list.items);
                }
            }
            entries.set("values", new ArrayValue(values));
            return new BlockValue(entries);
        }
    }

    const entries = defaultEntries("any");
    entries.set("values", new ArrayValue(types));
    return new BlockValue(entries);
}

/**
 * @param {ResolverNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockValue[]>}
 */
async function readBranches(node, call, scope) {
    /** @type {BlockValue[]} */
    const types = [];

    for (const { condition, value } of node.branches) {
        if (condition !== undefined) {
            throw invalidType(
                call,
                "Expected a branch without a condition in a type but found one with a condition",
                condition,
            );
        }

        types.push(await readTypeExpression(value, "value", call, scope));
    }

    return types;
}

/**
 * `@type <type> : ("a" | "b")`
 *
 * @param {BlockValue} base
 * @param {ResolverNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockValue>}
 */
async function readValuesShortForm(base, node, call, scope) {
    const types = await readBranches(node, call, scope);
    const kind = kindOf(base);
    const entries = new Map(base.entries);

    if (kind === "any") {
        entries.set("values", new ArrayValue(types));
        return new BlockValue(entries);
    }

    if (!isScalarKind(kind)) {
        throw invalidType(
            call,
            `Expected a block as the layout of ${describeKind(kind)} but found a resolver`,
            node,
        );
    }

    /** @type {Value[]} */
    const values = [];
    for (const [index, type] of types.entries()) {
        if (!isValueList(type)) {
            throw invalidType(
                call,
                "Expected a value, or a type with a list of values and no `min` or `max`, but found a type without one",
                node.branches[index] ?? node,
            );
        }

        const list = type.entries.get("values");
        if (list instanceof ArrayValue) {
            values.push(...list.items);
        }
    }

    entries.set("values", new ArrayValue(values));
    return new BlockValue(entries);
}

/**
 * `@type array : [@type int, ...@type string]`
 *
 * @param {BlockValue} base
 * @param {ArrayLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockValue>}
 */
async function readItemsShortForm(base, node, call, scope) {
    /** @type {Value[]} */
    const items = [];
    /** @type {BlockValue} */
    let rest = VOID_DATA;

    for (const [index, item] of node.values.entries()) {
        if (item.type !== "spread") {
            items.push(await readTypeExpression(item, "value", call, scope));
            continue;
        }

        if (index !== node.values.length - 1) {
            throw invalidType(
                call,
                "Expected a spread only as the last item of an array type but found one before another item",
                item,
            );
        }

        rest = await readTypeExpression(item.source, "rest", call, scope);
    }

    const entries = new Map(base.entries);
    entries.set("items", new ArrayValue(items));
    entries.set("rest", rest);
    return new BlockValue(entries);
}

/**
 * Reads the layout of a block type, which describes its keys.
 *
 * @param {BlockValue} base
 * @param {BlockLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockValue>}
 */
async function readBlockLayout(base, node, call, scope) {
    const baseKeys = blockEntry(base, "keys");
    const keys = new Map(baseKeys.entries);
    /** @type {Set<string>} */
    const optional = new Set();
    const optionalList = base.entries.get("optional");
    if (optionalList instanceof ArrayValue) {
        for (const name of optionalList.items) {
            if (typeof name === "string") {
                optional.add(name);
            }
        }
    }
    /** @type {Value[]} */
    const patterns = [];
    const patternList = base.entries.get("patterns");
    if (patternList instanceof ArrayValue) {
        patterns.push(...patternList.items);
    }

    for (const statement of node.body) {
        const segment = statement.type === "keyValue" ? statement.path.segments : [];
        const [key] = segment;

        if (
            statement.type !== "keyValue" ||
            statement.value === null ||
            segment.length !== 1 ||
            (key?.type !== "identifier" && key?.type !== "string")
        ) {
            throw invalidType(
                call,
                `Expected a single key and its type in a block layout but found ${
                    statement.type === "keyValue"
                        ? statement.value === null
                            ? "a key without a type"
                            : "a key path"
                        : statement.type === "spread"
                          ? "a spread"
                          : statement.type === "directive"
                            ? "a directive"
                            : "invalid syntax"
                }`,
                statement,
            );
        }

        if (key.type === "string" && key.chunks.some((c) => c.type === "embeddedValueChunk")) {
            if (statement.op === "?=") {
                throw invalidType(
                    call,
                    "Expected `=` after a pattern key but found `?=`",
                    statement,
                );
            }

            const pattern = await readPattern(key, call, scope);
            const type = await readTypeExpression(statement.value, "value", call, scope);
            const index = patterns.findIndex((existing) =>
                samePattern(patternKeyParts(existing), pattern),
            );

            if (index === -1) {
                patterns.push(patternBlock(pattern, type));
            } else {
                patterns[index] = patternBlock(pattern, type);
            }
            continue;
        }

        const name = key.type === "identifier" ? key.name : plainText(key, call);
        if (name === "") {
            throw invalidType(call, "Expected a key in a block layout but found an empty one", key);
        }

        keys.set(name, await readTypeExpression(statement.value, "value", call, scope));
        if (statement.op === "?=") {
            optional.add(name);
        } else {
            optional.delete(name);
        }
    }

    /** @type {Map<string, Value>} */
    const entries = new Map();
    entries.set("kind", "block");
    entries.set("keys", new BlockValue(keys));
    entries.set("optional", new ArrayValue(Array.from(optional)));
    entries.set("patterns", new ArrayValue(patterns));
    return new BlockValue(entries);
}

/**
 * @param {(string | BlockValue)[]} key
 * @param {BlockValue} type
 * @returns {BlockValue}
 */
function patternBlock(key, type) {
    /** @type {Map<string, Value>} */
    const entries = new Map();
    entries.set("key", new ArrayValue(key));
    entries.set("type", type);
    return new BlockValue(entries);
}

/**
 * @param {StringLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<(string | BlockValue)[]>}
 */
async function readPattern(node, call, scope) {
    /** @type {(string | BlockValue)[]} */
    const parts = [];
    let text = "";

    for (const chunk of node.chunks) {
        if (chunk.type === "textChunk") {
            text += chunk.text;
        } else if (chunk.type === "escapeSequenceChunk") {
            text += chunk.value;
        } else if (chunk.type === "embeddedValueChunk") {
            const type = await readTypeExpression(chunk.value, "value", call, scope);
            const kind = kindOf(type);
            if (kind !== "string") {
                throw invalidType(
                    call,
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
            await evaluate(chunk, scope);
        }
    }

    if (text !== "") {
        parts.push(text);
    }

    return parts;
}

/**
 * Reads the layout of every type except a block, which is a block of its details.
 *
 * @param {BlockValue} base
 * @param {BlockLiteralNode} node
 * @param {Call} call
 * @returns {Promise<BlockValue>}
 */
async function readDetailsLayout(base, node, call) {
    const kind = kindOf(base);
    const details = DETAILS.get(kind) ?? [];
    const entries = new Map(base.entries);
    const scope = new Scope(new BlockValue(), call.scope, call.scope.source);
    /** @type {Set<string>} */
    const assigned = new Set();

    for (const statement of node.body) {
        if (statement.type === "spread") {
            const value = await evaluate(statement.source, scope);
            if (!(value instanceof BlockValue)) {
                throw invalidType(
                    call,
                    `Expected a block to spread into a layout but found ${describeValue(value)}`,
                    statement,
                );
            }

            for (const [name, entry] of freeze(value).entries) {
                if (!details.includes(name)) {
                    throw unknownDetail(kind, name, call, statement);
                }

                entries.set(name, entry);
                assigned.add(name);
            }
            continue;
        }

        const [key] = statement.type === "keyValue" ? statement.path.segments : [];
        if (statement.type === "keyValue" && key?.type === "variableKey") {
            await evaluateStatements([statement], scope);
            continue;
        }

        if (
            statement.type !== "keyValue" ||
            statement.path.segments.length !== 1 ||
            (key?.type !== "identifier" && key?.type !== "string")
        ) {
            throw invalidType(
                call,
                "Expected a detail and its value in a layout but found something else",
                statement,
            );
        }

        const name = key.type === "identifier" ? key.name : plainText(key, call);
        if (!details.includes(name)) {
            throw unknownDetail(kind, name, call, key);
        }

        if (statement.op === "?=" && assigned.has(name)) {
            continue;
        }
        assigned.add(name);

        const { value } = statement;
        if (value === null) {
            entries.set(name, true);
        } else if (
            value.type === "array" &&
            (name === "items" || name === "params" || (name === "values" && kind === "any"))
        ) {
            entries.set(name, await readListDetail(kind, name, value, call, scope));
        } else if (name === "returns" && isFunctionKind(kind)) {
            entries.set(
                name,
                await readTypeExpression(
                    value,
                    kind === "directive" ? "returns" : "value",
                    call,
                    scope,
                ),
            );
        } else if (name === "rest" && kind === "array") {
            entries.set(name, await readTypeExpression(value, "rest", call, scope));
        } else if (name === "rest" && isFunctionKind(kind) && value.type === "block") {
            entries.set(name, await readParamLayout(value, kind, false, call, scope));
        } else {
            entries.set(name, await evaluate(value, scope));
        }
    }

    return new BlockValue(entries);
}

/**
 * Reads `items`, `params`, or the `values` of `any` from an array literal, whose items are types or
 * parameters written in place.
 *
 * @param {TypeKind} kind
 * @param {string} name
 * @param {ArrayLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<ArrayValue>}
 */
async function readListDetail(kind, name, node, call, scope) {
    /** @type {Value[]} */
    const values = [];
    const params = isFunctionKind(kind);

    for (const item of node.values) {
        if (item.type === "spread") {
            const value = await evaluate(item.source, scope);
            if (!(value instanceof ArrayValue)) {
                throw invalidType(
                    call,
                    `Expected an array to spread into \`${name}\` but found ${describeValue(value)}`,
                    item,
                );
            }

            values.push(...freeze(value).items);
        } else if (params) {
            values.push(
                item.type === "block"
                    ? await readParamLayout(item, kind, true, call, scope)
                    : await evaluate(item, scope),
            );
        } else {
            values.push(await readTypeExpression(item, "value", call, scope));
        }
    }

    return new ArrayValue(values);
}

/**
 * Reads a parameter written as a block literal, whose `type` is a type written in place.
 *
 * @param {BlockLiteralNode} node
 * @param {"modifier" | "directive"} kind
 * @param {boolean} canBeOptional `false` for `rest`
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockValue>}
 */
async function readParamLayout(node, kind, canBeOptional, call, scope) {
    /** @type {Map<string, Value>} */
    const entries = new Map();
    const inner = new Scope(new BlockValue(), scope, scope.source);
    /** @type {Set<string>} */
    const assigned = new Set();

    for (const statement of node.body) {
        if (statement.type === "spread") {
            const value = await evaluate(statement.source, inner);
            if (!(value instanceof BlockValue)) {
                throw invalidType(
                    call,
                    `Expected a parameter block but found ${describeValue(value)}`,
                    statement,
                );
            }

            for (const [name, entry] of value.entries) {
                entries.set(name, entry);
                assigned.add(name);
            }
            continue;
        }

        const [key] = statement.type === "keyValue" ? statement.path.segments : [];
        if (statement.type === "keyValue" && key?.type === "variableKey") {
            await evaluateStatements([statement], inner);
            continue;
        }
        const name =
            key?.type === "identifier"
                ? key.name
                : key?.type === "string"
                  ? plainText(key, call)
                  : "";

        if (
            statement.type !== "keyValue" ||
            statement.path.segments.length !== 1 ||
            !(
                name === "name" ||
                name === "desc" ||
                name === "type" ||
                (name === "optional" && canBeOptional)
            )
        ) {
            throw invalidType(
                call,
                `Expected \`name\`, \`desc\`, \`type\`${canBeOptional ? " or `optional`" : ""} in a parameter but found ${
                    name === "" ? "something else" : quoteLiteral(name)
                }`,
                statement,
            );
        }

        if (statement.op === "?=" && assigned.has(name)) {
            continue;
        }
        assigned.add(name);

        const { value } = statement;
        if (name === "type" && value !== null) {
            entries.set(
                "type",
                await readTypeExpression(
                    value,
                    kind === "directive" ? "param" : "value",
                    call,
                    inner,
                ),
            );
        } else {
            entries.set(name, value === null ? true : await evaluate(value, inner));
        }
    }

    return new BlockValue(entries);
}

/**
 * Validates type data and fills in missing details with their defaults. Frozen data that is already
 * validated is returned as it is.
 *
 * @param {Value} value
 * @param {TypePosition} position
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function validateTypeData(value, position, call, at) {
    if (!(value instanceof BlockValue)) {
        throw invalidType(call, `Expected a type but found ${describeValue(value)}`, at);
    }

    if (value.frozen && validated.has(value)) {
        checkPosition(value, position, call, at);
        return value;
    }

    const kind = value.entries.get("kind");
    if (typeof kind !== "string" || !isKind(kind)) {
        throw invalidType(
            call,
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

    const details = DETAILS.get(kind) ?? [];
    const entries = defaultEntries(kind);

    for (const [name, entry] of value.entries) {
        if (name === "kind") {
            continue;
        }

        if (!details.includes(name)) {
            throw unknownDetail(kind, name, call, at);
        }

        entries.set(name, normalizeDetail(kind, name, entry, call, at));
    }

    const data = freeze(new BlockValue(entries));
    validateRules(data, kind, call, at);
    checkPosition(data, position, call, at);
    validated.add(data);
    return data;
}

/**
 * Checks one detail of type data and returns its normalized value.
 *
 * @param {TypeKind} kind
 * @param {string} name
 * @param {Value} value
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {Value}
 */
function normalizeDetail(kind, name, value, call, at) {
    switch (name) {
        case "min":
        case "max": {
            const counts = kind === "array" || kind === "string";
            const number = value instanceof FloatValue ? value.value : value;
            const valid =
                value === null ||
                (counts
                    ? (typeof value === "number" || typeof value === "bigint") && value >= 0
                    : typeof number === "number" || typeof number === "bigint");

            if (!valid) {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be ${
                        counts ? "null or an integer of at least 0" : "null or a number"
                    } but found ${describeValue(value)}`,
                    at,
                );
            }

            return value;
        }
        case "values":
            if (value !== null && !(value instanceof ArrayValue)) {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be ${
                        kind === "any" ? "null or an array of types" : "null or an array"
                    } but found ${describeValue(value)}`,
                    at,
                );
            }

            if (kind === "any") {
                return value === null
                    ? null
                    : new ArrayValue(
                          value.items.map((item) => validateTypeData(item, "value", call, at)),
                      );
            }

            return value === null ? null : new ArrayValue(value.items.slice());
        case "items":
            if (!(value instanceof ArrayValue)) {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be an array of types but found ${describeValue(value)}`,
                    at,
                );
            }

            return new ArrayValue(
                value.items.map((item) => validateTypeData(item, "value", call, at)),
            );
        case "rest":
            if (kind === "array") {
                return validateTypeData(value, "rest", call, at);
            }

            if (kind !== "modifier" && kind !== "directive") {
                return value;
            }

            return value === null ? null : validateParamData(value, kind, false, call, at);
        case "keys":
            if (!(value instanceof BlockValue)) {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be a block of types but found ${describeValue(value)}`,
                    at,
                );
            }

            return new BlockValue(
                new Map(
                    Array.from(value.entries, ([key, entry]) => [
                        key,
                        validateTypeData(entry, "value", call, at),
                    ]),
                ),
            );
        case "optional": {
            if (
                !(value instanceof ArrayValue) ||
                !value.items.every((item) => typeof item === "string")
            ) {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be an array of strings but found ${describeValue(value)}`,
                    at,
                );
            }

            const optional = [...new Set(value.items)];
            optional.sort(compareCodePoints);
            return new ArrayValue(optional);
        }
        case "patterns":
            if (!(value instanceof ArrayValue)) {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be an array of pattern keys but found ${describeValue(value)}`,
                    at,
                );
            }

            return new ArrayValue(value.items.map((item) => validatePatternData(item, call, at)));
        case "name":
        case "desc":
            if (value !== null && typeof value !== "string") {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be null or a string but found ${describeValue(value)}`,
                    at,
                );
            }

            return value;
        case "params":
            if (!(value instanceof ArrayValue)) {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be an array of parameters but found ${describeValue(value)}`,
                    at,
                );
            }

            if (kind !== "modifier" && kind !== "directive") {
                return value;
            }

            return new ArrayValue(
                value.items.map((item) => validateParamData(item, kind, true, call, at)),
            );
        case "returns":
            return validateTypeData(value, kind === "directive" ? "returns" : "value", call, at);
        case "discardable":
            if (typeof value !== "boolean") {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be a boolean but found ${describeValue(value)}`,
                    at,
                );
            }

            return value;
        default:
            throw invalidType(call, `Unexpected detail ${quoteLiteral(name)}`, at);
    }
}

/**
 * @param {Value} value
 * @param {"modifier" | "directive"} kind
 * @param {boolean} canBeOptional
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function validateParamData(value, kind, canBeOptional, call, at) {
    if (!(value instanceof BlockValue)) {
        throw invalidType(call, `Expected a parameter block but found ${describeValue(value)}`, at);
    }

    /** @type {Map<string, Value>} */
    const entries = new Map([
        ["name", null],
        ["desc", null],
        ["type", ANY_DATA],
    ]);
    if (canBeOptional) {
        entries.set("optional", false);
    }

    for (const [name, entry] of value.entries) {
        if (
            name !== "name" &&
            name !== "desc" &&
            name !== "type" &&
            !(name === "optional" && canBeOptional)
        ) {
            throw invalidType(
                call,
                `Expected \`name\`, \`desc\`, \`type\`${canBeOptional ? " or `optional`" : ""} in a parameter but found ${quoteLiteral(name)}`,
                at,
            );
        }

        if (name === "type") {
            entries.set(
                "type",
                validateTypeData(entry, kind === "directive" ? "param" : "value", call, at),
            );
        } else if (name === "optional") {
            if (typeof entry !== "boolean") {
                throw invalidType(
                    call,
                    `Expected \`optional\` to be a boolean but found ${describeValue(entry)}`,
                    at,
                );
            }
            entries.set("optional", entry);
        } else {
            if (entry !== null && typeof entry !== "string") {
                throw invalidType(
                    call,
                    `Expected \`${name}\` to be null or a string but found ${describeValue(entry)}`,
                    at,
                );
            }
            entries.set(name, entry);
        }
    }

    return freeze(new BlockValue(entries));
}

/**
 * @param {Value} value
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {BlockValue}
 */
function validatePatternData(value, call, at) {
    const key = value instanceof BlockValue ? value.entries.get("key") : undefined;
    const type = value instanceof BlockValue ? value.entries.get("type") : undefined;

    if (
        !(value instanceof BlockValue) ||
        value.entries.size !== 2 ||
        !(key instanceof ArrayValue) ||
        type === undefined
    ) {
        throw invalidType(
            call,
            `Expected a pattern key with only \`key\` and \`type\` but found ${describeValue(value)}`,
            at,
        );
    }

    /** @type {Value[]} */
    const parts = [];
    for (const part of key.items) {
        const previous = parts.at(-1);

        if (typeof part === "string") {
            if (part === "" || typeof previous === "string") {
                throw invalidType(
                    call,
                    "Expected the text of a pattern key between its types, and never empty, but found other text",
                    at,
                );
            }
            parts.push(part);
            continue;
        }

        const partType = validateTypeData(part, "value", call, at);
        const kind = kindOf(partType);
        if (kind !== "string") {
            throw invalidType(
                call,
                `Expected a type of the kind \`string\` in a pattern key but found ${describeKind(kind)}`,
                at,
            );
        }
        parts.push(partType);
    }

    if (parts.every((part) => typeof part === "string")) {
        throw invalidType(
            call,
            `Expected a type in a pattern key but found ${parts.length === 0 ? "nothing" : "only text"}`,
            at,
        );
    }

    /** @type {Map<string, Value>} */
    const entries = new Map();
    entries.set("key", new ArrayValue(parts));
    entries.set("type", validateTypeData(type, "value", call, at));
    return freeze(new BlockValue(entries));
}

/**
 * Checks the rules that apply to a type as a whole, after all of its details are known.
 *
 * @param {BlockValue} data
 * @param {TypeKind} kind
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {void}
 */
function validateRules(data, kind, call, at) {
    if (isScalarKind(kind) || kind === "array") {
        const min = numberLimit(data, "min");
        const max = numberLimit(data, "max");
        if (min !== null && max !== null && toNumber(min) > toNumber(max)) {
            throw invalidType(
                call,
                `Expected \`min\` to be at most \`max\` (${primitiveToString(max)}) but found ${primitiveToString(min)}`,
                at,
            );
        }
    }

    if (isScalarKind(kind)) {
        const values = data.entries.get("values");
        if (values instanceof ArrayValue) {
            for (const value of values.items) {
                if (!isOfKind(value, kind)) {
                    throw invalidType(
                        call,
                        `Expected allowed values that are ${describeKind(kind)} but found ${describeValue(value)}`,
                        at,
                    );
                }

                if (!isWithinLimits(value, data)) {
                    throw invalidType(
                        call,
                        `Expected allowed values within \`min\` and \`max\` but found ${showValue(value)}`,
                        at,
                    );
                }
            }
        }
    }

    if (kind === "array") {
        const items = arrayEntry(data, "items").items.length;
        const min = numberLimit(data, "min");
        const max = numberLimit(data, "max");
        if (max !== null && toNumber(max) < items) {
            throw invalidType(
                call,
                `Expected \`max\` to be at least the number of items (${items}) but found ${primitiveToString(max)}`,
                at,
            );
        }

        const rest = data.entries.get("rest");
        if (
            rest instanceof BlockValue &&
            kindOf(rest) === "void" &&
            min !== null &&
            toNumber(min) > items
        ) {
            throw invalidType(
                call,
                `Expected \`min\` to be at most the number of items (${items}) but found ${primitiveToString(min)}`,
                at,
            );
        }
    }

    if (kind === "block") {
        const keys = blockEntry(data, "keys");
        const optional = arrayEntry(data, "optional");
        for (const name of optional.items) {
            if (typeof name === "string" && !keys.entries.has(name)) {
                throw invalidType(
                    call,
                    `Expected the optional keys to have a type but found ${quoteLiteral(name)} without one`,
                    at,
                );
            }
        }
    }

    if (isFunctionKind(kind)) {
        const params = arrayEntry(data, "params");
        let optional = false;
        for (const param of params.items) {
            if (!(param instanceof BlockValue)) {
                continue;
            }

            const name = param.entries.get("name");
            const isOptional = param.entries.get("optional") === true;
            if (optional && !isOptional) {
                throw invalidType(
                    call,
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
 * @param {Call} call
 * @param {{ start: number } | undefined} at
 * @returns {void}
 */
function checkPosition(data, position, call, at) {
    const kind = kindOf(data);
    const allowed =
        position === "type" ||
        (kind === "word"
            ? position === "param"
            : kind === "void"
              ? position === "rest" || position === "returns"
              : kind !== "modifier" && kind !== "directive");

    if (!allowed) {
        throw invalidType(
            call,
            `Expected ${POSITION_NAMES.get(position)} but found ${describeKind(kind)}`,
            at,
        );
    }
}

/**
 * Whether two pattern keys have the same text and the same types in the same order.
 *
 * @param {Value[]} left
 * @param {Value[]} right
 * @returns {boolean}
 */
function samePattern(left, right) {
    return (
        left.length === right.length &&
        left.every((part, index) => {
            const other = right[index];
            if (typeof part === "string" || typeof other === "string") {
                return part === other;
            }
            return (
                part instanceof BlockValue && other instanceof BlockValue && sameType(part, other)
            );
        })
    );
}

/**
 * Whether two types have the same type data. The order of the keys of a block does not matter.
 *
 * @param {Value} left
 * @param {Value} right
 * @returns {boolean}
 */
function sameType(left, right) {
    if (left === right) {
        return true;
    }

    if (!(left instanceof BlockValue) || !(right instanceof BlockValue)) {
        return false;
    }

    const kind = kindOf(left);
    if (kind !== kindOf(right)) {
        return false;
    }

    if (isScalarKind(kind)) {
        return (
            sameValue(left.entries.get("min"), right.entries.get("min")) &&
            sameValue(left.entries.get("max"), right.entries.get("max")) &&
            sameList(left.entries.get("values"), right.entries.get("values"), (a, b) =>
                constrainedEqual(a, b),
            )
        );
    }

    if (kind === "any") {
        return sameList(left.entries.get("values"), right.entries.get("values"), sameType);
    }

    if (kind === "array") {
        return (
            sameValue(left.entries.get("min"), right.entries.get("min")) &&
            sameValue(left.entries.get("max"), right.entries.get("max")) &&
            sameList(left.entries.get("items"), right.entries.get("items"), sameType) &&
            sameTypeValue(left.entries.get("rest"), right.entries.get("rest"))
        );
    }

    if (kind === "block") {
        const leftKeys = blockEntry(left, "keys");
        const rightKeys = blockEntry(right, "keys");
        return (
            leftKeys.entries.size === rightKeys.entries.size &&
            [...leftKeys.entries].every(([name, type]) => {
                const other = rightKeys.entries.get(name);
                return other instanceof BlockValue && sameType(type, other);
            }) &&
            sameOptional(left.entries.get("optional"), right.entries.get("optional")) &&
            sameList(left.entries.get("patterns"), right.entries.get("patterns"), (a, b) => {
                if (!(a instanceof BlockValue) || !(b instanceof BlockValue)) {
                    return a === b;
                }
                const leftKey = a.entries.get("key");
                const rightKey = b.entries.get("key");
                return (
                    leftKey instanceof ArrayValue &&
                    rightKey instanceof ArrayValue &&
                    samePattern(leftKey.items, rightKey.items) &&
                    sameTypeValue(a.entries.get("type"), b.entries.get("type"))
                );
            })
        );
    }

    if (isFunctionKind(kind)) {
        return (
            left.entries.get("name") === right.entries.get("name") &&
            left.entries.get("desc") === right.entries.get("desc") &&
            left.entries.get("discardable") === right.entries.get("discardable") &&
            sameList(left.entries.get("params"), right.entries.get("params"), sameParam) &&
            sameParam(left.entries.get("rest"), right.entries.get("rest")) &&
            sameTypeValue(left.entries.get("returns"), right.entries.get("returns"))
        );
    }

    return true;
}

/**
 * @param {Value | undefined} left
 * @param {Value | undefined} right
 * @returns {boolean}
 */
function sameOptional(left, right) {
    if (!(left instanceof ArrayValue) || !(right instanceof ArrayValue)) {
        return left === right;
    }

    return (
        left.items.length === right.items.length &&
        left.items.every((name) => right.items.includes(name))
    );
}

/**
 * @param {Value | undefined} left
 * @param {Value | undefined} right
 * @returns {boolean}
 */
function sameTypeValue(left, right) {
    return left instanceof BlockValue ? sameType(left, right ?? null) : left === right;
}

/**
 * @param {Value | null | undefined} left
 * @param {Value | null | undefined} right
 * @returns {boolean}
 */
function sameValue(left, right) {
    if (left === null || left === undefined || right === null || right === undefined) {
        return left === right;
    }

    return constrainedEqual(left, right);
}

/**
 * @param {Value | undefined} left
 * @param {Value | undefined} right
 * @param {(left: Value, right: Value) => boolean} same
 * @returns {boolean}
 */
function sameList(left, right, same) {
    if (!(left instanceof ArrayValue) || !(right instanceof ArrayValue)) {
        return left === right;
    }

    return (
        left.items.length === right.items.length &&
        left.items.every((item, index) => {
            const other = right.items[index];
            return other !== undefined && same(item, other);
        })
    );
}

/**
 * @param {Value | null | undefined} left
 * @param {Value | null | undefined} right
 * @returns {boolean}
 */
function sameParam(left, right) {
    if (!(left instanceof BlockValue) || !(right instanceof BlockValue)) {
        return left === right;
    }

    return (
        left.entries.get("name") === right.entries.get("name") &&
        left.entries.get("desc") === right.entries.get("desc") &&
        left.entries.get("optional") === right.entries.get("optional") &&
        sameTypeValue(left.entries.get("type"), right.entries.get("type"))
    );
}

/**
 * @param {Value} pattern
 * @returns {Value[]}
 */
function patternKeyParts(pattern) {
    const key = pattern instanceof BlockValue ? pattern.entries.get("key") : undefined;
    return key instanceof ArrayValue ? key.items : [];
}

/**
 * The default entries of a type, before they are validated and frozen.
 *
 * @param {TypeKind} kind
 * @returns {Map<string, Value>}
 */
function defaultEntries(kind) {
    /** @type {Map<string, Value>} */
    const entries = new Map([["kind", kind]]);

    switch (kind) {
        case "any":
            entries.set("values", null);
            break;
        case "string":
        case "number":
        case "int":
        case "float":
            entries.set("min", null);
            entries.set("max", null);
            entries.set("values", null);
            break;
        case "boolean":
            entries.set("values", null);
            break;
        case "array":
            entries.set("min", null);
            entries.set("max", null);
            entries.set("items", new ArrayValue());
            entries.set("rest", ANY_DATA);
            break;
        case "block":
            entries.set("keys", new BlockValue());
            entries.set("optional", new ArrayValue());
            entries.set("patterns", new ArrayValue());
            break;
        case "modifier":
        case "directive":
            entries.set("name", null);
            entries.set("desc", null);
            entries.set("params", new ArrayValue());
            entries.set("rest", null);
            entries.set("returns", ANY_DATA);
            if (kind === "directive") {
                entries.set("discardable", false);
            }
            break;
        default:
            break;
    }

    return entries;
}

/**
 * @param {TypeKind} kind
 * @returns {BlockValue}
 */
function defaultCandidate(kind) {
    return new BlockValue(defaultEntries(kind));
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

    const data = freeze(new BlockValue(defaultEntries(kind)));
    validated.add(data);
    DEFAULTS.set(kind, data);
    return data;
}

/**
 * @param {BlockValue} data
 * @returns {TypeKind}
 */
function kindOf(data) {
    return /** @type {TypeKind} */ (data.entries.get("kind"));
}

/**
 * @param {BlockValue} data
 * @param {string} name
 * @returns {BlockValue}
 */
function blockEntry(data, name) {
    return /** @type {BlockValue} */ (data.entries.get(name));
}

/**
 * @param {BlockValue} data
 * @param {string} name
 * @returns {ArrayValue}
 */
function arrayEntry(data, name) {
    return /** @type {ArrayValue} */ (data.entries.get(name));
}

/**
 * @param {BlockValue} data
 * @param {string} name
 * @returns {NumberValue | null}
 */
function numberLimit(data, name) {
    const value = data.entries.get(name);
    return value === undefined || value === null ? null : /** @type {NumberValue} */ (value);
}

/**
 * @param {string} name
 * @returns {name is TypeKind}
 */
function isKind(name) {
    return DETAILS.has(name);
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
 * Whether a type lists its allowed values and has no limits, so that its values can be merged.
 *
 * @param {BlockValue} type
 * @returns {boolean}
 */
function isValueList(type) {
    return (
        isScalarKind(kindOf(type)) &&
        type.entries.get("values") instanceof ArrayValue &&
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
    switch (kind) {
        case "string":
            return typeof value === "string";
        case "boolean":
            return typeof value === "boolean";
        case "int":
            return typeof value === "number" || typeof value === "bigint";
        case "float":
            return value instanceof FloatValue;
        default:
            return (
                typeof value === "number" ||
                typeof value === "bigint" ||
                value instanceof FloatValue
            );
    }
}

/**
 * Whether the length of a string or the value of a number is within the limits of a type.
 *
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

    const measured =
        typeof value === "string"
            ? codePointLength(value)
            : value instanceof FloatValue
              ? value.value
              : value;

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
    return value instanceof FloatValue ? value.value : value;
}

/**
 * Describes a value with its text, if it has one.
 *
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
 * The text of a string in a type, which cannot have embedded values.
 *
 * @param {StringLiteralNode} node
 * @param {Call} call
 * @returns {string}
 */
function plainText(node, call) {
    let text = "";

    for (const chunk of node.chunks) {
        if (chunk.type === "textChunk") {
            text += chunk.text;
        } else if (chunk.type === "escapeSequenceChunk") {
            text += chunk.value;
        } else {
            throw invalidType(
                call,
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
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {BconfError}
 */
function unknownDetail(kind, name, call, at) {
    return invalidType(
        call,
        `Expected a detail of the type ${quoteLiteral(kind)} but found ${quoteLiteral(name)}`,
        at,
    );
}

/**
 * @param {Call} call
 * @param {string} reason
 * @param {{ start: number }} [at]
 * @returns {BconfError}
 */
function invalidType(call, reason, at = call.node) {
    return new BconfError("eval.invalid-type", reason, { loc: call.scope.at(at) });
}
