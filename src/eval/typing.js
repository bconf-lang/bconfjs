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
 *   Call,
 *   Mismatch,
 *   NumberValue,
 *   TypeKind,
 *   TypePosition
 * } from "./internal.d.ts"
 * @import {Value} from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { toInteger } from "../lexer/utils.js";
import { evaluate, evaluateStatements } from "./evaluate.js";
import { Scope } from "./scope.js";
import {
    codePointLength,
    compareCodePoints,
    constrainedEqual,
    describeValue,
    primitiveToString,
} from "./operations.js";
import { ArrayValue, BlockValue, FloatValue, freeze } from "./values.js";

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
    array: { min: null, max: null, items: () => new ArrayValue(), rest: ANY_DATA },
    block: {
        keys: () => new BlockValue(),
        optional: () => new ArrayValue(),
        patterns: () => new ArrayValue(),
    },
    modifier: {
        name: null,
        desc: null,
        params: () => new ArrayValue(),
        rest: null,
        returns: ANY_DATA,
    },
    directive: {
        name: null,
        desc: null,
        params: () => new ArrayValue(),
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
 * @param {Call} call
 * @returns {Promise<BlockValue>}
 */
export async function typeDirective(args, call) {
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
 * @param {(WordNode | Expression)[]} args
 * @param {Call} call
 * @returns {Promise<undefined>}
 */
export async function schemaDirective(args, call) {
    const { scope } = call;
    const { type, used } = await readTypeArgs(args, call);
    const [options, extra] = args.slice(used);
    let strict = false;
    if (options !== undefined) {
        if (options.type !== "block" || extra !== undefined) {
            const found = extra ?? options;
            throw new BconfError(
                "eval.invalid-argument",
                `@schema: expected a block of options after the type but found ${describeArgument(found)}`,
                { loc: scope.at(found) },
            );
        }
        const value = await evaluate(options, scope);
        for (const [name, entry] of value instanceof BlockValue ? value.entries : []) {
            if (name !== "strict" || typeof entry !== "boolean") {
                throw new BconfError(
                    "eval.invalid-argument",
                    name === "strict"
                        ? `@schema: expected \`strict\` to be a boolean but found ${describeValue(entry)}`
                        : `@schema: expected the option \`strict\` but found ${quoteLiteral(name)}`,
                    { loc: scope.at(options) },
                );
            }
            strict = entry;
        }
    }
    const [at] = args;
    checkPosition(type, "value", call, at);
    if (hasUnboundSelf(type)) {
        throw invalidType(call, "Expected `self` inside a block type but found it outside one", at);
    }
    scope.block.checked = true;
    scope.source.after.push(() => checkSchema(scope.block, type, strict, call));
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
            const values = type.entries.get("values");
            return (
                values instanceof ArrayValue &&
                values.items.some((item) => item instanceof BlockValue && hasUnboundSelf(item))
            );
        }
        case "array":
            return (
                arrayEntry(type, "items").items.some(
                    (item) => item instanceof BlockValue && hasUnboundSelf(item),
                ) || hasUnboundSelf(blockEntry(type, "rest"))
            );
        default:
            return false;
    }
}

/**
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
    if (layout?.type === "block") {
        candidate =
            kind === "block"
                ? await readBlockLayout(type, layout, call, scope)
                : await readLayout(
                      layout,
                      new Scope(new BlockValue(), scope, scope.source),
                      call,
                      kind,
                      new Map(type.entries),
                      false,
                      false,
                  );
    } else if (layout?.type === "resolver") {
        candidate = await readValuesShortForm(type, layout, call, scope);
    } else if (layout?.type === "array") {
        if (kind !== "array") {
            throw invalidType(
                call,
                `Expected a block or resolver as the layout of ${describeKind(kind)} but found an array`,
                layout,
            );
        }
        candidate = await readItemsShortForm(type, layout, call, scope);
    } else {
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
        case "string":
        case "int":
        case "float":
        case "boolean": {
            const entries = defaultEntries(node.type);
            entries.set(
                "values",
                new ArrayValue([
                    node.type === "string" ? plainText(node, call) : await evaluate(node, scope),
                ]),
            );
            type = new BlockValue(entries);
            break;
        }
        case "null":
            type = new BlockValue(defaultEntries("null"));
            break;
        case "block":
            type = await readBlockLayout(
                new BlockValue(defaultEntries("block")),
                node,
                call,
                scope,
            );
            break;
        case "array":
            type = await readItemsShortForm(
                new BlockValue(defaultEntries("array")),
                node,
                call,
                scope,
            );
            break;
        case "resolver": {
            const types = await readBranches(node, call, scope);
            const [single] = types;
            type = types.length === 1 && single !== undefined ? single : union(types);
            break;
        }
        default:
            return validateTypeData(await evaluate(node, scope), position, call, node);
    }
    return validateTypeData(type, position, call, node);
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
 * @param {BlockValue} base
 * @param {BlockLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockValue>}
 */
async function readBlockLayout(base, node, call, scope) {
    const keys = new Map(blockEntry(base, "keys").entries);
    const optional = new Set(
        arrayEntry(base, "optional").items.filter((name) => typeof name === "string"),
    );
    /** @type {Value[]} */
    const patterns = arrayEntry(base, "patterns").items.slice();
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
            throw invalidType(
                call,
                `Expected a single key and its type in a block layout but found ${found}`,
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
            const index = patterns.findIndex((existing) => {
                const parts =
                    existing instanceof BlockValue ? existing.entries.get("key") : undefined;
                return samePattern(parts instanceof ArrayValue ? parts.items : [], pattern);
            });
            /** @type {Map<string, Value>} */
            const entries = new Map();
            entries.set("key", new ArrayValue(pattern));
            entries.set("type", type);
            const block = new BlockValue(entries);
            if (index === -1) {
                patterns.push(block);
            } else {
                patterns[index] = block;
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
    entries.set("optional", new ArrayValue([...optional]));
    entries.set("patterns", new ArrayValue(patterns));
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
 * @param {BlockLiteralNode} node
 * @param {Scope} scope
 * @param {Call} call
 * @param {TypeKind} kind
 * @param {Map<string, Value>} entries
 * @param {boolean} param
 * @param {boolean} canBeOptional
 * @returns {Promise<BlockValue>}
 */
async function readLayout(node, scope, call, kind, entries, param, canBeOptional) {
    /** @type {Map<string | number, { start: number }>} */
    const sources = new Map();
    const assigned = new Set();
    const details = param ? new Map() : (KIND_DETAILS.get(kind) ?? new Map());
    const names = `\`name\`, \`desc\`, \`type\`${canBeOptional ? " or `optional`" : ""}`;
    for (const statement of node.body) {
        if (statement.type === "spread") {
            const value = await evaluate(statement.source, scope);
            if (!(value instanceof BlockValue)) {
                throw invalidType(
                    call,
                    `Expected ${param ? "a parameter block" : "a block to spread into a layout"} but found ${describeValue(value)}`,
                    statement,
                );
            }
            for (const [name, entry] of (param ? value : freeze(value)).entries) {
                if (!param && !details.has(name)) {
                    throw unknownDetail(kind, name, call, statement);
                }
                entries.set(name, entry);
                sources.set(name, statement);
                assigned.add(name);
            }
            continue;
        }
        const [key] = statement.type === "keyValue" ? statement.path.segments : [];
        if (statement.type === "keyValue" && key?.type === "variableKey") {
            await evaluateStatements([statement], scope);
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
            (key?.type !== "identifier" && key?.type !== "string")
        ) {
            throw invalidType(
                call,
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
                throw invalidType(
                    call,
                    `Expected ${names} in a parameter but found ${quoteLiteral(name)}`,
                    statement,
                );
            }
        } else if (!details.has(name)) {
            throw unknownDetail(kind, name, call, key);
        }
        if (statement.op === "?=" && assigned.has(name)) {
            continue;
        }
        assigned.add(name);
        const { value } = statement;
        entries.set(
            name,
            value === null ? true : await readDetail(name, value, kind, param, call, scope),
        );
        sources.set(name, value ?? statement);
    }
    const data = new BlockValue(entries);
    sourceNodes.set(data, sources);
    return data;
}

/**
 * @param {string} name
 * @param {Expression} value
 * @param {TypeKind} kind
 * @param {boolean} param
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<Value>}
 */
async function readDetail(name, value, kind, param, call, scope) {
    if (param) {
        return name === "type"
            ? readTypeExpression(value, kind === "directive" ? "param" : "value", call, scope)
            : evaluate(value, scope);
    }
    if (
        value.type === "array" &&
        (name === "items" || name === "params" || (name === "values" && kind === "any"))
    ) {
        return readListDetail(kind, name, value, call, scope);
    }
    if (name === "returns" && isFunctionKind(kind)) {
        return readTypeExpression(value, kind === "directive" ? "returns" : "value", call, scope);
    }
    if (name === "rest" && kind === "array") {
        return readTypeExpression(value, "rest", call, scope);
    }
    if (name === "rest" && isFunctionKind(kind) && value.type === "block") {
        return readLayout(
            value,
            new Scope(new BlockValue(), scope, scope.source),
            call,
            kind,
            new Map(),
            true,
            false,
        );
    }
    return evaluate(value, scope);
}

/**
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
    /** @type {Map<string | number, { start: number }>} */
    const sources = new Map();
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
            for (const entry of freeze(value).items) {
                sources.set(values.length, item);
                values.push(entry);
            }
            continue;
        }
        sources.set(values.length, item);
        values.push(
            !params
                ? await readTypeExpression(item, "value", call, scope)
                : item.type === "block"
                  ? await readLayout(
                        item,
                        new Scope(new BlockValue(), scope, scope.source),
                        call,
                        kind,
                        new Map(),
                        true,
                        true,
                    )
                  : await evaluate(item, scope),
        );
    }
    const list = new ArrayValue(values);
    sourceNodes.set(list, sources);
    return list;
}

/**
 * @param {BlockValue | ArrayValue} container
 * @param {string | number} key
 * @param {{ start: number }} fallback
 * @returns {{ start: number }}
 */
function sourceAt(container, key, fallback) {
    return sourceNodes.get(container)?.get(key) ?? fallback;
}

/**
 * @param {Call} call
 * @param {string} name
 * @param {string} expected
 * @param {Value} value
 * @param {{ start: number }} at
 * @returns {BconfError}
 */
function detailError(call, name, expected, value, at) {
    return invalidType(
        call,
        `Expected \`${name}\` to be ${expected} but found ${describeValue(value)}`,
        at,
    );
}

/**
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
    const details = KIND_DETAILS.get(kind) ?? new Map();
    const entries = defaultEntries(kind);
    for (const [name, entry] of value.entries) {
        if (name === "kind") {
            continue;
        }
        const node = sourceAt(value, name, at);
        if (!details.has(name)) {
            throw unknownDetail(kind, name, call, node);
        }
        entries.set(name, normalizeDetail(kind, name, entry, call, node));
    }
    const data = freeze(new BlockValue(entries));
    validateRules(data, kind, call, at);
    checkPosition(data, position, call, at);
    validated.add(data);
    return data;
}

/**
 * @param {Value} value
 * @param {string} name
 * @param {string} expected
 * @param {Call} call
 * @param {{ start: number }} at
 * @param {(item: Value, at: { start: number }) => Value} map
 * @returns {ArrayValue}
 */
function detailList(value, name, expected, call, at, map) {
    if (!(value instanceof ArrayValue)) {
        throw detailError(call, name, expected, value, at);
    }
    return new ArrayValue(value.items.map((item, index) => map(item, sourceAt(value, index, at))));
}

/**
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
            if (
                value !== null &&
                !(counts
                    ? (typeof value === "number" || typeof value === "bigint") && value >= 0
                    : typeof number === "number" || typeof number === "bigint")
            ) {
                throw detailError(
                    call,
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
                if (!(value instanceof ArrayValue)) {
                    throw detailError(call, name, "null or an array", value, at);
                }
                return new ArrayValue(value.items.slice());
            }
            return detailList(value, name, "null or an array of types", call, at, (item, node) =>
                validateTypeData(item, "value", call, node),
            );
        case "items":
            return detailList(value, name, "an array of types", call, at, (item, node) =>
                validateTypeData(item, "value", call, node),
            );
        case "rest":
            if (kind === "array") {
                return validateTypeData(value, "rest", call, at);
            }
            if (kind === "modifier" || kind === "directive") {
                return value === null ? null : validateParamData(value, kind, false, call, at);
            }
            return value;
        case "keys":
            if (!(value instanceof BlockValue)) {
                throw detailError(call, name, "a block of types", value, at);
            }
            return new BlockValue(
                new Map(
                    Array.from(value.entries, ([key, entry]) => [
                        key,
                        validateTypeData(entry, "value", call, sourceAt(value, key, at)),
                    ]),
                ),
            );
        case "optional":
            if (
                !(value instanceof ArrayValue) ||
                !value.items.every((item) => typeof item === "string")
            ) {
                throw detailError(call, name, "an array of strings", value, at);
            }
            {
                const names = [...new Set(value.items)];
                names.sort(compareCodePoints);
                return new ArrayValue(names);
            }
        case "patterns":
            return detailList(value, name, "an array of pattern keys", call, at, (item, node) =>
                validatePatternData(item, call, node),
            );
        case "name":
        case "desc":
            if (value !== null && typeof value !== "string") {
                throw detailError(call, name, "null or a string", value, at);
            }
            return value;
        case "params":
            if (!(value instanceof ArrayValue)) {
                throw detailError(call, name, "an array of parameters", value, at);
            }
            if (kind !== "modifier" && kind !== "directive") {
                return value;
            }
            return detailList(value, name, "an array of parameters", call, at, (item, node) =>
                validateParamData(item, kind, true, call, node),
            );
        case "returns":
            return validateTypeData(value, kind === "directive" ? "returns" : "value", call, at);
        case "discardable":
            if (typeof value !== "boolean") {
                throw detailError(call, name, "a boolean", value, at);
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
        const node = sourceAt(value, name, at);
        if (
            name !== "name" &&
            name !== "desc" &&
            name !== "type" &&
            !(name === "optional" && canBeOptional)
        ) {
            throw invalidType(
                call,
                `Expected \`name\`, \`desc\`, \`type\`${canBeOptional ? " or `optional`" : ""} in a parameter but found ${quoteLiteral(name)}`,
                node,
            );
        }
        if (name === "type") {
            entries.set(
                "type",
                validateTypeData(entry, kind === "directive" ? "param" : "value", call, node),
            );
        } else if (name === "optional") {
            if (typeof entry !== "boolean") {
                throw detailError(call, name, "a boolean", entry, node);
            }
            entries.set("optional", entry);
        } else {
            if (entry !== null && typeof entry !== "string") {
                throw detailError(call, name, "null or a string", entry, node);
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
                : part === other || typeKey(part ?? null) === typeKey(other ?? null);
        })
    );
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function typeKey(value) {
    if (value === null) {
        return "n";
    }
    if (value === undefined) {
        return "u";
    }
    if (value instanceof BlockValue) {
        /** @type {[string, string][]} */
        const entries = [...value.entries].map(([name, entry]) => [
            JSON.stringify(name),
            typeKey(entry),
        ]);
        entries.sort(([left], [right]) => compareCodePoints(left, right));
        return `{${entries.map(([name, entry]) => `${name}:${entry}`).join(",")}}`;
    }
    if (value instanceof ArrayValue) {
        return `[${value.items.map(typeKey).join(",")}]`;
    }
    if (Array.isArray(value)) {
        return `[${value.map(typeKey).join(",")}]`;
    }
    if (value instanceof FloatValue) {
        const integer = Number.isInteger(value.value) ? toInteger(value.value) : undefined;
        if (typeof integer === "number") {
            return `#${integer}`;
        }
        if (typeof integer === "bigint") {
            return `b${integer}`;
        }
        return `f${value.value}`;
    }
    if (typeof value === "string") {
        return `s${JSON.stringify(value)}`;
    }
    if (typeof value === "number") {
        return `#${value}`;
    }
    if (typeof value === "bigint") {
        return `b${value}`;
    }
    if (typeof value === "boolean") {
        return value ? "t" : "F";
    }
    return "?";
}

/**
 * @param {TypeKind} kind
 * @returns {Map<string, Value>}
 */
function defaultEntries(kind) {
    /** @type {Map<string, Value>} */
    const entries = new Map([["kind", kind]]);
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
 * @param {BlockValue} block
 * @param {BlockValue} type
 * @param {boolean} strict
 * @param {Call} call
 * @returns {void}
 */
function checkSchema(block, type, strict, call) {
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
    throw new BconfError(
        "eval.schema-mismatch",
        `Expected ${expected}${place} but found ${found}`,
        { loc: call.scope.at(call.node), filename: call.scope.source.filename },
    );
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
            const values = type.entries.get("values");
            if (
                values === null ||
                (values instanceof ArrayValue &&
                    values.items.some(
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
            const values = type.entries.get("values");
            if (
                values instanceof ArrayValue &&
                !values.items.some((allowed) => constrainedEqual(allowed, value))
            ) {
                return {
                    path: [],
                    expected: `one of ${values.items.map((allowed) => quoteLiteral(primitiveToString(allowed))).join(", ")}`,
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
    if (!(value instanceof ArrayValue)) {
        return { path: [], expected: "an array", found: showValue(value) };
    }
    const { items } = value;
    const itemTypes = arrayEntry(type, "items").items;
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
    const patterns = arrayEntry(type, "patterns").items;
    for (const [name, keyType] of keys.entries) {
        const entry = value.entries.get(name);
        if (entry === undefined) {
            if (optional.items.includes(name)) {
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
    const describesKeys = keys.entries.size > 0 || patterns.length > 0;
    if (patterns.length === 0 && !(strict && describesKeys)) {
        return undefined;
    }
    for (const [name, entry] of value.entries) {
        if (keys.entries.has(name)) {
            continue;
        }
        let matched = false;
        for (const pattern of patterns) {
            if (!(pattern instanceof BlockValue)) {
                continue;
            }
            const key = pattern.entries.get("key");
            const patternType = pattern.entries.get("type");
            if (
                !(key instanceof ArrayValue) ||
                !(patternType instanceof BlockValue) ||
                !matchesPattern(name, key.items)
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
