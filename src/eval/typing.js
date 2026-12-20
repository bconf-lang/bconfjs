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
 *   ArrayType,
 *   BlockType,
 *   Call,
 *   FunctionType,
 *   InternalDirectiveFn,
 *   NumberValue,
 *   Param,
 *   PatternKey,
 *   ScalarType,
 *   TypeDesc,
 *   TypeKind,
 *   TypePosition,
 *   Value
 * } from "./internal.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { evaluate, evaluateStatements } from "./evaluate.js";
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

/** @type {TypeDesc} */
const ANY = { kind: "any", values: null };

/** @type {TypeDesc} */
const VOID = { kind: "void" };

/**
 * Types read from type data. Only frozen blocks are added, because they never change.
 *
 * @type {WeakMap<BlockValue, TypeDesc>}
 */
const described = new WeakMap();

/** @type {WeakMap<TypeDesc, BlockValue>} */
const dataOf = new WeakMap();

/**
 * `@type <type> [: layout]`
 *
 * @type {InternalDirectiveFn}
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

    return toData(type);
}

/**
 * Reads `<type> [: layout]` from the start of the arguments of `@type` or `@schema`.
 *
 * @param {(WordNode | Expression)[]} args
 * @param {Call} call
 * @returns {Promise<{ type: TypeDesc; used: number }>}
 */
async function readTypeArgs(args, call) {
    const [base, colon, layout] = args;
    const { scope } = call;
    /** @type {TypeDesc} */
    let type;

    if (base?.type === "word" && isKind(base.text)) {
        type = defaultType(base.text);
    } else if (base?.type === "variable") {
        type = readTypeData(await evaluate(base, scope), "type", call, base);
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

    switch (layout?.type) {
        case "block":
            type =
                type.kind === "block"
                    ? await readBlockLayout(type, layout, call, scope)
                    : await readDetailsLayout(type, layout, call);
            break;
        case "resolver":
            type = await readValuesShortForm(type, layout, call, scope);
            break;
        case "array":
            if (type.kind !== "array") {
                throw invalidType(
                    call,
                    `Expected a block or resolver as the layout of ${describeKind(type.kind)} but found an array`,
                    layout,
                );
            }
            type = await readItemsShortForm(type, layout, call, scope);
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

    validate(type, call, layout);
    return { type, used: 3 };
}

/**
 * Reads a type where one is expected inside another type. A literal describes itself, and anything
 * else is evaluated and has to be type data.
 *
 * @param {Expression} node
 * @param {TypePosition} position
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<TypeDesc>}
 */
async function readTypeExpression(node, position, call, scope) {
    /** @type {TypeDesc} */
    let type;

    switch (node.type) {
        case "string":
            type = { kind: "string", min: null, max: null, values: [plainText(node, call)] };
            break;
        case "int":
        case "float":
        case "boolean":
            type = { kind: node.type, min: null, max: null, values: [await evaluate(node, scope)] };
            break;
        case "null":
            type = { kind: "null" };
            break;
        case "block":
            type = await readBlockLayout(
                { kind: "block", keys: new Map(), optional: new Set(), patterns: [] },
                node,
                call,
                scope,
            );
            break;
        case "array":
            type = await readItemsShortForm(
                { kind: "array", min: null, max: null, items: [], rest: ANY },
                node,
                call,
                scope,
            );
            break;
        case "resolver": {
            const types = await readBranches(node, call, scope);
            type = types.length === 1 ? /** @type {TypeDesc} */ (types[0]) : union(types);
            break;
        }
        default:
            return readTypeData(await evaluate(node, scope), position, call, node);
    }

    validate(type, call, node);
    checkPosition(type, position, call, node);
    return type;
}

/**
 * The most specific type that matches what any of the types match.
 *
 * @param {TypeDesc[]} types
 * @returns {TypeDesc}
 */
function union(types) {
    if (types.every(isValueList)) {
        const kinds = new Set(types.map(({ kind }) => kind));
        const [kind] = kinds;
        const merged =
            kinds.size === 1
                ? kind
                : [...kinds].every((k) => NUMBER_KINDS.has(k))
                  ? "number"
                  : undefined;

        if (merged !== undefined) {
            return {
                kind: merged,
                min: null,
                max: null,
                values: types.flatMap(({ values }) => values ?? []),
            };
        }
    }

    return { kind: "any", values: types };
}

/**
 * @param {ResolverNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<TypeDesc[]>}
 */
async function readBranches(node, call, scope) {
    /** @type {TypeDesc[]} */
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
 * @param {TypeDesc} base
 * @param {ResolverNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<TypeDesc>}
 */
async function readValuesShortForm(base, node, call, scope) {
    const types = await readBranches(node, call, scope);

    if (base.kind === "any") {
        return { kind: "any", values: types };
    }

    if (!isScalar(base)) {
        throw invalidType(
            call,
            `Expected a block as the layout of ${describeKind(base.kind)} but found a resolver`,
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

        values.push(...(type.values ?? []));
    }

    return { ...base, values };
}

/**
 * `@type array : [@type int, ...@type string]`
 *
 * @param {ArrayType} base
 * @param {ArrayLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<ArrayType>}
 */
async function readItemsShortForm(base, node, call, scope) {
    /** @type {TypeDesc[]} */
    const items = [];
    let rest = VOID;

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

    return { ...base, items, rest };
}

/**
 * Reads the layout of a block type, which describes its keys.
 *
 * @param {BlockType} base
 * @param {BlockLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<BlockType>}
 */
async function readBlockLayout(base, node, call, scope) {
    const keys = new Map(base.keys);
    const optional = new Set(base.optional);
    const patterns = base.patterns.slice();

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
            const index = patterns.findIndex((existing) => samePattern(existing.key, pattern));

            if (index === -1) {
                patterns.push({ key: pattern, type });
            } else {
                patterns[index] = { key: pattern, type };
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

    return { kind: "block", keys, optional, patterns };
}

/**
 * @param {StringLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<PatternKey["key"]>}
 */
async function readPattern(node, call, scope) {
    /** @type {PatternKey["key"]} */
    const parts = [];
    let text = "";

    for (const chunk of node.chunks) {
        if (chunk.type === "textChunk") {
            text += chunk.text;
        } else if (chunk.type === "escapeSequenceChunk") {
            text += chunk.value;
        } else if (chunk.type === "embeddedValueChunk") {
            const type = await readTypeExpression(chunk.value, "value", call, scope);
            if (type.kind !== "string") {
                throw invalidType(
                    call,
                    `Expected a type of the kind \`string\` in a pattern key but found ${describeKind(type.kind)}`,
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
 * @param {TypeDesc} base
 * @param {BlockLiteralNode} node
 * @param {Call} call
 * @returns {Promise<TypeDesc>}
 */
async function readDetailsLayout(base, node, call) {
    const type = { ...base };
    const details = DETAILS.get(type.kind) ?? [];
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
                    throw unknownDetail(type.kind, name, call, statement);
                }

                setDetail(type, name, entry, call, statement);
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
            throw unknownDetail(type.kind, name, call, key);
        }

        if (statement.op === "?=" && assigned.has(name)) {
            continue;
        }
        assigned.add(name);

        const { value } = statement;
        if (value === null) {
            setDetail(type, name, true, call, key);
        } else if (
            value.type === "array" &&
            (name === "items" || name === "params" || (name === "values" && type.kind === "any"))
        ) {
            await readListDetail(type, name, value, call, scope);
        } else if (name === "returns" && isFunction(type)) {
            type.returns = await readTypeExpression(
                value,
                type.kind === "directive" ? "returns" : "value",
                call,
                scope,
            );
        } else if (name === "rest" && type.kind === "array") {
            type.rest = await readTypeExpression(value, "rest", call, scope);
        } else if (name === "rest" && isFunction(type) && value.type === "block") {
            type.rest = await readParamLayout(value, type.kind, false, call, scope);
        } else {
            setDetail(type, name, await evaluate(value, scope), call, value);
        }
    }

    return type;
}

/**
 * Reads `items`, `params`, or the `values` of `any` from an array literal, whose items are types or
 * parameters written in place.
 *
 * @param {TypeDesc} type
 * @param {string} name
 * @param {ArrayLiteralNode} node
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<void>}
 */
async function readListDetail(type, name, node, call, scope) {
    /** @type {TypeDesc[]} */
    const types = [];
    /** @type {Param[]} */
    const params = [];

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
                if (isFunction(type)) {
                    params.push(readParamData(entry, type.kind, true, call, item));
                } else {
                    types.push(readTypeData(entry, "value", call, item));
                }
            }
        } else if (isFunction(type)) {
            params.push(
                item.type === "block"
                    ? await readParamLayout(item, type.kind, true, call, scope)
                    : readParamData(await evaluate(item, scope), type.kind, true, call, item),
            );
        } else {
            types.push(await readTypeExpression(item, "value", call, scope));
        }
    }

    if (isFunction(type)) {
        type.params = params;
    } else if (type.kind === "array") {
        type.items = types;
    } else if (type.kind === "any") {
        type.values = types;
    }
}

/**
 * Reads a parameter written as a block literal, whose `type` is a type written in place.
 *
 * @param {BlockLiteralNode} node
 * @param {FunctionType["kind"]} kind
 * @param {boolean} canBeOptional `false` for `rest`
 * @param {Call} call
 * @param {Scope} scope
 * @returns {Promise<Param>}
 */
async function readParamLayout(node, kind, canBeOptional, call, scope) {
    /** @type {Param} */
    const param = { name: null, desc: null, type: ANY, optional: false };
    const inner = new Scope(new BlockValue(), scope, scope.source);
    /** @type {Set<string>} */
    const assigned = new Set();

    for (const statement of node.body) {
        if (statement.type === "spread") {
            const value = await evaluate(statement.source, inner);
            readParamData(value, kind, canBeOptional, call, statement, param, assigned);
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
            param.type = await readTypeExpression(
                value,
                kind === "directive" ? "param" : "value",
                call,
                inner,
            );
        } else {
            setParamDetail(
                param,
                name,
                value === null ? true : await evaluate(value, inner),
                kind,
                call,
                value ?? statement,
            );
        }
    }

    return param;
}

/**
 * Reads a type from type data, which can come from `@type` or be written out by hand.
 *
 * @param {Value} value
 * @param {TypePosition} position
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {TypeDesc}
 */
function readTypeData(value, position, call, at) {
    if (!(value instanceof BlockValue)) {
        throw invalidType(call, `Expected a type but found ${describeValue(value)}`, at);
    }

    let type = described.get(value);
    if (type === undefined) {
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
        type = defaultType(kind);

        for (const [name, entry] of value.entries) {
            if (name === "kind") {
                continue;
            }

            if (!details.includes(name)) {
                throw unknownDetail(kind, name, call, at);
            }

            setDetail(type, name, entry, call, at);
        }

        validate(type, call, at);
        if (value.frozen) {
            described.set(value, type);
        }
    }

    checkPosition(type, position, call, at);
    return type;
}

/**
 * Sets a detail from its value in type data.
 *
 * @param {TypeDesc} type
 * @param {string} name
 * @param {Value} value
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {void}
 */
function setDetail(type, name, value, call, at) {
    /**
     * @param {string} expected
     * @returns {BconfError}
     */
    const wrong = (expected) =>
        invalidType(
            call,
            `Expected \`${name}\` to be ${expected} but found ${describeValue(value)}`,
            at,
        );

    switch (name) {
        case "min":
        case "max": {
            if (type.kind !== "array" && !isScalar(type)) {
                return;
            }

            const counts = type.kind === "array" || type.kind === "string";
            const number = value instanceof FloatValue ? value.value : value;
            const valid =
                value === null ||
                (counts
                    ? (typeof value === "number" || typeof value === "bigint") && value >= 0
                    : typeof number === "number" || typeof number === "bigint");

            if (!valid) {
                throw wrong(counts ? "null or an integer of at least 0" : "null or a number");
            }

            type[name] = /** @type {NumberValue | null} */ (value);
            return;
        }
        case "values":
            if (value !== null && !(value instanceof ArrayValue)) {
                throw wrong(type.kind === "any" ? "null or an array of types" : "null or an array");
            }

            if (type.kind === "any") {
                type.values =
                    value === null
                        ? null
                        : value.items.map((item) => readTypeData(item, "value", call, at));
            } else if (isScalar(type)) {
                type.values = value === null ? null : value.items.slice();
            }
            return;
        case "items":
            if (!(value instanceof ArrayValue)) {
                throw wrong("an array of types");
            }

            if (type.kind === "array") {
                type.items = value.items.map((item) => readTypeData(item, "value", call, at));
            }
            return;
        case "rest":
            if (type.kind === "array") {
                type.rest = readTypeData(value, "rest", call, at);
            } else if (isFunction(type)) {
                type.rest =
                    value === null ? null : readParamData(value, type.kind, false, call, at);
            }
            return;
        case "keys":
            if (!(value instanceof BlockValue)) {
                throw wrong("a block of types");
            }

            if (type.kind === "block") {
                type.keys = new Map(
                    Array.from(value.entries, ([key, entry]) => [
                        key,
                        readTypeData(entry, "value", call, at),
                    ]),
                );
            }
            return;
        case "optional":
            if (
                !(value instanceof ArrayValue) ||
                !value.items.every((item) => typeof item === "string")
            ) {
                throw wrong("an array of strings");
            }

            if (type.kind === "block") {
                type.optional = new Set(value.items);
            }
            return;
        case "patterns":
            if (!(value instanceof ArrayValue)) {
                throw wrong("an array of pattern keys");
            }

            if (type.kind === "block") {
                type.patterns = value.items.map((item) => readPatternData(item, call, at));
            }
            return;
        case "name":
        case "desc":
            if (value !== null && typeof value !== "string") {
                throw wrong("null or a string");
            }

            if (isFunction(type)) {
                type[name] = value;
            }
            return;
        case "params":
            if (!(value instanceof ArrayValue)) {
                throw wrong("an array of parameters");
            }

            if (isFunction(type)) {
                const { kind } = type;
                type.params = value.items.map((item) => readParamData(item, kind, true, call, at));
            }
            return;
        case "returns":
            if (isFunction(type)) {
                type.returns = readTypeData(
                    value,
                    type.kind === "directive" ? "returns" : "value",
                    call,
                    at,
                );
            }
            return;
        case "discardable":
            if (typeof value !== "boolean") {
                throw wrong("a boolean");
            }

            if (isFunction(type)) {
                type.discardable = value;
            }
    }
}

/**
 * Reads a parameter from its data, into `param` when given, and adds the fields it sets to
 * `assigned`.
 *
 * @param {Value} value
 * @param {FunctionType["kind"]} kind
 * @param {boolean} canBeOptional
 * @param {Call} call
 * @param {{ start: number }} at
 * @param {Param} [param]
 * @param {Set<string>} [assigned]
 * @returns {Param}
 */
function readParamData(
    value,
    kind,
    canBeOptional,
    call,
    at,
    param = { name: null, desc: null, type: ANY, optional: false },
    assigned = new Set(),
) {
    if (!(value instanceof BlockValue)) {
        throw invalidType(call, `Expected a parameter block but found ${describeValue(value)}`, at);
    }

    for (const [name, entry] of value.entries) {
        if (
            name === "name" ||
            name === "desc" ||
            name === "type" ||
            (name === "optional" && canBeOptional)
        ) {
            setParamDetail(param, name, entry, kind, call, at);
            assigned.add(name);
        } else {
            throw invalidType(
                call,
                `Expected \`name\`, \`desc\`, \`type\`${canBeOptional ? " or `optional`" : ""} in a parameter but found ${quoteLiteral(name)}`,
                at,
            );
        }
    }

    return param;
}

/**
 * @param {Param} param
 * @param {string} name `name`, `desc`, `type` or `optional`
 * @param {Value} value
 * @param {FunctionType["kind"]} kind
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {void}
 */
function setParamDetail(param, name, value, kind, call, at) {
    if (name === "type") {
        param.type = readTypeData(value, kind === "directive" ? "param" : "value", call, at);
    } else if (name === "optional") {
        if (typeof value !== "boolean") {
            throw invalidType(
                call,
                `Expected \`optional\` to be a boolean but found ${describeValue(value)}`,
                at,
            );
        }
        param.optional = value;
    } else if (name === "name" || name === "desc") {
        if (value !== null && typeof value !== "string") {
            throw invalidType(
                call,
                `Expected \`${name}\` to be null or a string but found ${describeValue(value)}`,
                at,
            );
        }
        param[name] = value;
    }
}

/**
 * @param {Value} value
 * @param {Call} call
 * @param {{ start: number }} at
 * @returns {PatternKey}
 */
function readPatternData(value, call, at) {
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

    /** @type {PatternKey["key"]} */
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

        const partType = readTypeData(part, "value", call, at);
        if (partType.kind !== "string") {
            throw invalidType(
                call,
                `Expected a type of the kind \`string\` in a pattern key but found ${describeKind(partType.kind)}`,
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

    return { key: parts, type: readTypeData(type, "value", call, at) };
}

/**
 * Checks the rules that apply to a type as a whole, after all of its details are known.
 *
 * @param {TypeDesc} type
 * @param {Call} call
 * @param {{ start: number } | undefined} at
 * @returns {void}
 */
function validate(type, call, at) {
    if (isScalar(type) || type.kind === "array") {
        const { min, max } = type;
        if (min !== null && max !== null && toNumber(min) > toNumber(max)) {
            throw invalidType(
                call,
                `Expected \`min\` to be at most \`max\` (${primitiveToString(max)}) but found ${primitiveToString(min)}`,
                at,
            );
        }
    }

    if (isScalar(type)) {
        for (const value of type.values ?? []) {
            if (!isOfKind(value, type.kind)) {
                throw invalidType(
                    call,
                    `Expected allowed values that are ${describeKind(type.kind)} but found ${describeValue(value)}`,
                    at,
                );
            }

            if (!isWithinLimits(value, type)) {
                throw invalidType(
                    call,
                    `Expected allowed values within \`min\` and \`max\` but found ${showValue(value)}`,
                    at,
                );
            }
        }
    }

    if (type.kind === "array") {
        const { min, max, items, rest } = type;
        if (max !== null && toNumber(max) < items.length) {
            throw invalidType(
                call,
                `Expected \`max\` to be at least the number of items (${items.length}) but found ${primitiveToString(max)}`,
                at,
            );
        }

        if (rest.kind === "void" && min !== null && toNumber(min) > items.length) {
            throw invalidType(
                call,
                `Expected \`min\` to be at most the number of items (${items.length}) but found ${primitiveToString(min)}`,
                at,
            );
        }
    }

    if (type.kind === "block") {
        for (const name of type.optional) {
            if (!type.keys.has(name)) {
                throw invalidType(
                    call,
                    `Expected the optional keys to have a type but found ${quoteLiteral(name)} without one`,
                    at,
                );
            }
        }
    }

    if (isFunction(type)) {
        let optional = false;
        for (const param of type.params) {
            if (optional && !param.optional) {
                throw invalidType(
                    call,
                    `Expected the required parameters before the optional ones but found ${
                        param.name === null ? "a parameter" : quoteLiteral(param.name)
                    } after one`,
                    at,
                );
            }
            optional = param.optional;
        }
    }
}

/**
 * @param {TypeDesc} type
 * @param {TypePosition} position
 * @param {Call} call
 * @param {{ start: number } | undefined} at
 * @returns {void}
 */
function checkPosition(type, position, call, at) {
    const { kind } = type;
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
 * Converts a type to type data. The data is frozen, so it can be shared between types.
 *
 * @param {TypeDesc} type
 * @returns {BlockValue}
 */
function toData(type) {
    const existing = dataOf.get(type);
    if (existing !== undefined) {
        return existing;
    }

    /** @type {Map<string, Value>} */
    const entries = new Map([["kind", type.kind]]);

    switch (type.kind) {
        case "any":
            entries.set(
                "values",
                type.values === null ? null : new ArrayValue(type.values.map(toData)),
            );
            break;
        case "string":
        case "number":
        case "int":
        case "float":
        case "boolean":
            if (type.kind !== "boolean") {
                entries.set("min", type.min);
                entries.set("max", type.max);
            }
            entries.set(
                "values",
                type.values === null ? null : new ArrayValue(type.values.slice()),
            );
            break;
        case "array":
            entries.set("min", type.min);
            entries.set("max", type.max);
            entries.set("items", new ArrayValue(type.items.map(toData)));
            entries.set("rest", toData(type.rest));
            break;
        case "block":
            entries.set(
                "keys",
                new BlockValue(
                    new Map(Array.from(type.keys, ([name, key]) => [name, toData(key)])),
                ),
            );
            const optional = [...type.optional];
            optional.sort(compareCodePoints);
            entries.set("optional", new ArrayValue(optional));
            entries.set(
                "patterns",
                new ArrayValue(
                    type.patterns.map(({ key, type: matched }) => {
                        /** @type {Map<string, Value>} */
                        const pattern = new Map();
                        pattern.set(
                            "key",
                            new ArrayValue(
                                key.map((part) => (typeof part === "string" ? part : toData(part))),
                            ),
                        );
                        pattern.set("type", toData(matched));
                        return new BlockValue(pattern);
                    }),
                ),
            );
            break;
        case "modifier":
        case "directive":
            entries.set("name", type.name);
            entries.set("desc", type.desc);
            entries.set(
                "params",
                new ArrayValue(type.params.map((param) => paramData(param, true))),
            );
            entries.set("rest", type.rest === null ? null : paramData(type.rest, false));
            entries.set("returns", toData(type.returns));
            if (type.kind === "directive") {
                entries.set("discardable", type.discardable);
            }
            break;
        default:
            break;
    }

    const data = freeze(new BlockValue(entries));
    dataOf.set(type, data);
    described.set(data, type);
    return data;
}

/**
 * @param {Param} param
 * @param {boolean} withOptional
 * @returns {BlockValue}
 */
function paramData({ name, desc, type, optional }, withOptional) {
    /** @type {Map<string, Value>} */
    const entries = new Map();
    entries.set("name", name);
    entries.set("desc", desc);
    entries.set("type", toData(type));

    if (withOptional) {
        entries.set("optional", optional);
    }

    return new BlockValue(entries);
}

/**
 * Whether two pattern keys have the same text and the same types in the same order.
 *
 * @param {PatternKey["key"]} left
 * @param {PatternKey["key"]} right
 * @returns {boolean}
 */
function samePattern(left, right) {
    return (
        left.length === right.length &&
        left.every((part, index) => {
            const other = right[index];
            return typeof part === "string" || typeof other === "string"
                ? part === other
                : sameType(part, other);
        })
    );
}

/**
 * Whether two types have the same type data. The order of the keys of a block does not matter.
 *
 * @param {TypeDesc} left
 * @param {TypeDesc | undefined} right
 * @returns {boolean}
 */
function sameType(left, right) {
    if (left === right) {
        return true;
    }

    if (right === undefined || left.kind !== right.kind) {
        return false;
    }

    /**
     * @param {Param | null} a
     * @param {Param | null} b
     * @returns {boolean}
     */
    const sameParam = (a, b) =>
        a === null || b === null
            ? a === b
            : a.name === b.name &&
              a.desc === b.desc &&
              a.optional === b.optional &&
              sameType(a.type, b.type);

    if (isScalar(left) && isScalar(right)) {
        return (
            constrainedEqual(left.min, right.min) &&
            constrainedEqual(left.max, right.max) &&
            sameList(left.values, right.values, constrainedEqual)
        );
    }

    if (left.kind === "any" && right.kind === "any") {
        return sameList(left.values, right.values, sameType);
    }

    if (left.kind === "array" && right.kind === "array") {
        return (
            constrainedEqual(left.min, right.min) &&
            constrainedEqual(left.max, right.max) &&
            sameList(left.items, right.items, sameType) &&
            sameType(left.rest, right.rest)
        );
    }

    if (left.kind === "block" && right.kind === "block") {
        return (
            left.keys.size === right.keys.size &&
            [...left.keys].every(([name, type]) => sameType(type, right.keys.get(name))) &&
            left.optional.size === right.optional.size &&
            [...left.optional].every((name) => right.optional.has(name)) &&
            sameList(
                left.patterns,
                right.patterns,
                (a, b) => samePattern(a.key, b.key) && sameType(a.type, b.type),
            )
        );
    }

    if (isFunction(left) && isFunction(right)) {
        return (
            left.name === right.name &&
            left.desc === right.desc &&
            left.discardable === right.discardable &&
            sameList(left.params, right.params, sameParam) &&
            sameParam(left.rest, right.rest) &&
            sameType(left.returns, right.returns)
        );
    }

    return true;
}

/**
 * @template T
 * @param {T[] | null} left
 * @param {T[] | null} right
 * @param {(left: T, right: T) => boolean} same
 * @returns {boolean}
 */
function sameList(left, right, same) {
    if (left === null || right === null) {
        return left === right;
    }

    return (
        left.length === right.length &&
        left.every((item, index) => same(item, /** @type {T} */ (right[index])))
    );
}

/**
 * @param {TypeKind} kind
 * @returns {TypeDesc}
 */
function defaultType(kind) {
    switch (kind) {
        case "any":
            return { kind, values: null };
        case "string":
        case "number":
        case "int":
        case "float":
        case "boolean":
            return { kind, min: null, max: null, values: null };
        case "array":
            return { kind, min: null, max: null, items: [], rest: ANY };
        case "block":
            return { kind, keys: new Map(), optional: new Set(), patterns: [] };
        case "modifier":
        case "directive":
            return {
                kind,
                name: null,
                desc: null,
                params: [],
                rest: null,
                returns: ANY,
                discardable: false,
            };
        default:
            return { kind };
    }
}

/**
 * @param {string} name
 * @returns {name is TypeKind}
 */
function isKind(name) {
    return DETAILS.has(name);
}

/**
 * @param {TypeDesc} type
 * @returns {type is ScalarType}
 */
function isScalar(type) {
    const { kind } = type;
    return kind === "string" || kind === "boolean" || NUMBER_KINDS.has(kind);
}

/**
 * @param {TypeDesc} type
 * @returns {type is FunctionType}
 */
function isFunction(type) {
    return type.kind === "modifier" || type.kind === "directive";
}

/**
 * Whether a type lists its allowed values and has no limits, so that its values can be merged.
 *
 * @param {TypeDesc} type
 * @returns {type is ScalarType}
 */
function isValueList(type) {
    return isScalar(type) && type.values !== null && type.min === null && type.max === null;
}

/**
 * @param {Value} value
 * @param {ScalarType["kind"]} kind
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
 * @param {ScalarType} type
 * @returns {boolean}
 */
function isWithinLimits(value, { min, max }) {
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
