/* oxlint-disable no-await-in-loop -- evaluation is intentionally sequential to preserve document order */
/**
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {
 *   ArrayLiteralNode,
 *   BlockLiteralNode,
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   FloatLiteralNode,
 *   IntLiteralNode,
 *   KeyComponent,
 *   ModifierNode,
 *   ResolverNode,
 *   SpreadNode,
 *   Statement,
 *   StringLiteralNode,
 *   VariableKeyComponent,
 *   VariablePathNode,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   Call,
 *   InternalDirectiveFn,
 *   PathSegment,
 *   Value
 * } from "./internal.d.ts"
 * @import {MaybePromise} from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import {
    isFloatNumberSource,
    parseIntegerLiteral,
    parseNumericLiteral,
    toInteger,
    VALID_NUMBER_REGEX,
} from "../lexer/utils.js";
import { parseKeyPath } from "../parser/parser.js";
import { Scope, Source } from "./scope.js";
import {
    ArrayValue,
    BlockValue,
    FloatValue,
    describeValue,
    freeze,
    own,
    primitiveToString,
} from "./values.js";

/**
 * @param {Statement[]} statements
 * @param {Scope} scope
 * @returns {Promise<void>}
 */
export async function evaluateStatements(statements, scope) {
    const { block } = scope;

    for (const statement of statements) {
        switch (statement.type) {
            case "keyValue": {
                let path = resolvePath(statement.path.segments, scope);
                if (path instanceof Promise) {
                    path = await path;
                }

                const { op, value: node } = statement;
                if (op === "?=" && findValue(block, path) !== undefined) {
                    break;
                }

                let value = node === null ? true : evaluate(node, scope);
                if (value instanceof Promise) {
                    value = await value;
                }

                assign(scope, path, value);
                break;
            }
            case "spread": {
                const value = await evaluate(statement.source, scope);
                if (!(value instanceof BlockValue)) {
                    throw typeMismatch(statement.source, "Spread source", "a block", value, scope);
                }

                for (const [name, entry] of freeze(value).entries) {
                    block.entries.set(name, entry);
                }
                break;
            }
            case "directive":
                await evaluateDirectiveStatement(statement, scope);
                break;
            case "badStatement":
                throw invalidSyntax(statement, scope);
        }
    }
}

/**
 * Evaluates an expression. The result is only a promise if something in it can wait, because a
 * promise for every value would make evaluation several times slower.
 *
 * @param {Expression | WordNode} node
 * @param {Scope} scope
 * @returns {MaybePromise<Value>}
 */
export function evaluate(node, scope) {
    switch (node.type) {
        case "word":
            return evaluateWord(node, scope);
        case "string":
            // Most strings are only text. Returning it directly avoids a promise for each one.
            return node.chunks.length === 1 && node.chunks[0]?.type === "textChunk"
                ? node.chunks[0].text
                : evaluateString(node, scope);
        case "int":
        case "float":
            return evaluateNumber(node, scope);
        case "boolean":
            return node.value;
        case "null":
            return null;
        case "array":
        case "block":
            return evaluateContainer(node, scope);
        case "variable":
            return evaluateVariable(node, scope);
        case "modifier":
            return evaluateModifier(node, scope);
        case "resolver":
            return evaluateResolver(node, scope);
        case "directive":
            return evaluateDirective(node, scope);
        case "badExpression":
            throw invalidSyntax(node, scope);
        default:
            throw unsupportedType("unsupported type", node, scope);
    }
}

/**
 * Gives a word its value when its text is a valid number, boolean, or null.
 *
 * @param {WordNode} node
 * @param {Scope} scope
 * @returns {Value}
 */
function evaluateWord(node, scope) {
    const { text } = node;

    switch (text) {
        case "true":
            return true;
        case "false":
            return false;
        case "null":
            return null;
    }

    if (!VALID_NUMBER_REGEX.test(text)) {
        throw new BconfError(
            "eval.type-mismatch",
            `Expected a value but found word ${quoteLiteral(text)}`,
            { loc: scope.at(node) },
        );
    }

    if (isFloatNumberSource(text)) {
        const value = parseNumericLiteral(text);
        if (Number.isFinite(value)) {
            return new FloatValue(value);
        }
    } else {
        const value = parseIntegerLiteral(text);
        if (value !== undefined) {
            return value;
        }
    }

    throw new BconfError(
        "syntax.number-out-of-range",
        `Numeric word ${quoteLiteral(text)} is out of range`,
        { loc: scope.at(node) },
    );
}

/**
 * The parser only creates valid numbers, but nodes can also come from a custom directive.
 *
 * @param {IntLiteralNode | FloatLiteralNode} node
 * @param {Scope} scope
 * @returns {Value}
 */
function evaluateNumber(node, scope) {
    if (node.type === "float" && Number.isFinite(node.value)) {
        return new FloatValue(node.value + 0);
    }

    const integer = node.type === "int" ? toInteger(node.value) : undefined;
    if (integer !== undefined) {
        return integer;
    }

    throw new BconfError(
        "eval.invalid-node",
        `Invalid node: \`${node.value}\` is not a valid ${node.type}`,
        { loc: scope.at(node) },
    );
}

/**
 * @param {ArrayLiteralNode | BlockLiteralNode} node
 * @param {Scope} scope
 * @returns {Promise<ArrayValue | BlockValue>}
 */
async function evaluateContainer(node, scope) {
    if (node.type === "array") {
        const container = new ArrayValue();
        await evaluateList(node.values, scope, container.items);
        return container;
    }

    const container = new BlockValue();
    await evaluateStatements(node.body, new Scope(container, scope, scope.source));
    return container;
}

/**
 * Evaluates the items of an array or the arguments of a modifier.
 *
 * @param {(Expression | SpreadNode)[]} nodes
 * @param {Scope} scope
 * @param {Value[]} [values] Array to add them to
 * @returns {Promise<Value[]>}
 */
async function evaluateList(nodes, scope, values = []) {
    for (const node of nodes) {
        let value = evaluate(node.type === "spread" ? node.source : node, scope);
        if (value instanceof Promise) {
            value = await value;
        }

        if (node.type !== "spread") {
            values.push(value);
            continue;
        }

        if (!(value instanceof ArrayValue)) {
            throw typeMismatch(node.source, "Spread source", "an array", value, scope);
        }

        for (const item of freeze(value).items) {
            values.push(item);
        }
    }

    return values;
}

/**
 * @param {StringLiteralNode} node
 * @param {Scope} scope
 * @returns {Promise<string>}
 */
async function evaluateString(node, scope) {
    let text = "";

    for (const chunk of node.chunks) {
        switch (chunk.type) {
            case "textChunk":
                text += chunk.text;
                break;
            case "escapeSequenceChunk":
                text += chunk.value;
                break;
            case "embeddedValueChunk": {
                let value = evaluate(chunk.value, scope);
                if (value instanceof Promise) {
                    value = await value;
                }

                const embedded = primitiveToString(value);
                if (embedded === undefined) {
                    throw typeMismatch(chunk, "Embedded value", "a primitive value", value, scope);
                }

                text += embedded;
                break;
            }
            case "badExpression":
                throw invalidSyntax(chunk, scope);
        }
    }

    return text;
}

/**
 * @param {ModifierNode} node
 * @param {Scope} scope
 * @returns {Promise<Value>}
 */
async function evaluateModifier(node, scope) {
    const { name } = node;
    const modifier = scope.source.evaluator.modifiers.get(name);
    if (modifier === undefined) {
        throw new BconfError("eval.unknown-modifier", `Unknown modifier ${quoteLiteral(name)}`, {
            loc: scope.at(node),
        });
    }

    return modifier(await evaluateList(node.args, scope), { node, scope });
}

/**
 * @param {ResolverNode} node
 * @param {Scope} scope
 * @returns {Promise<Value>}
 */
async function evaluateResolver(node, scope) {
    for (const { condition, value } of node.branches) {
        if (condition !== undefined) {
            const matches = await evaluate(condition, scope);
            if (typeof matches !== "boolean") {
                throw typeMismatch(condition, "Resolver condition", "a boolean", matches, scope);
            }

            if (!matches) {
                continue;
            }
        }

        return evaluate(value, scope);
    }

    throw new BconfError("eval.resolver-no-match", "Resolver did not match any branch", {
        loc: scope.at(node),
    });
}

/**
 * @param {DirectiveNode} node
 * @param {Scope} scope
 * @returns {ReturnType<InternalDirectiveFn>}
 */
function callDirective(node, scope) {
    const { name } = node;
    const directive = scope.source.evaluator.directives.get(name.replace(/^@/, ""));
    if (directive === undefined) {
        throw new BconfError("eval.unknown-directive", `Unknown directive ${quoteLiteral(name)}`, {
            loc: scope.at(node),
        });
    }

    return directive(node.args, { node, scope });
}

/**
 * @param {DirectiveNode} node
 * @param {Scope} scope
 * @returns {Promise<Value>}
 */
async function evaluateDirective(node, scope) {
    const result = await callDirective(node, scope);

    if (result === undefined) {
        return null;
    }

    if (result instanceof BlockValue) {
        return result;
    }

    return evaluateCustomNode(result, node, scope);
}

/**
 * Merges the block a directive returned into the block it is called in.
 *
 * @param {DirectiveNode} node
 * @param {Scope} scope
 * @returns {Promise<void>}
 */
async function evaluateDirectiveStatement(node, scope) {
    const result = await callDirective(node, scope);

    if (result === undefined) {
        return undefined;
    }

    if (result instanceof BlockValue) {
        for (const [name, value] of result.entries) {
            scope.block.entries.set(name, value);
        }

        for (const [name, value] of result.variables ?? []) {
            assign(scope, [{ type: "variableKey", name, start: node.start }], value);
        }

        return undefined;
    }

    if (result.type === "doc") {
        return evaluateCustomDocument(result, node, scope);
    }

    if (result.type === "block") {
        return evaluateStatements(result.body, scope);
    }

    throw invalidResult(node, "a block or nothing", result.type, scope);
}

/**
 * Evaluates a node that comes from a custom function. A document becomes a block.
 *
 * @param {Expression | WordNode | DocumentNode} node
 * @param {ModifierNode | DirectiveNode} call
 * @param {Scope} scope
 * @returns {Promise<Value>}
 */
export async function evaluateCustomNode(node, call, scope) {
    if (node.type !== "doc") {
        return evaluate(node, scope);
    }

    const block = new BlockValue();
    await evaluateCustomDocument(node, call, new Scope(block, scope, scope.source));
    return block;
}

/**
 * Evaluates a document that comes from a custom function. One with a filename reports errors and
 * resolves imports as that file. The offsets of one without a filename mean nothing to the reader,
 * so its errors point at the call.
 *
 * @param {DocumentNode} document
 * @param {ModifierNode | DirectiveNode} call
 * @param {Scope} scope
 * @returns {Promise<void>}
 */
function evaluateCustomDocument({ body, source: text, filename }, call, { block, parent, source }) {
    const { evaluator, chain, locate } = source;
    const lines = new LineIndex(text);
    const returned =
        filename === undefined
            ? new Source(evaluator, source.filename, () => locate(call.start), chain, source)
            : new Source(
                  evaluator,
                  filename,
                  (offset) => lines.locationAt(offset),
                  [...chain, filename],
                  source,
              );

    return returned.attribute(() => evaluateStatements(body, new Scope(block, parent, returned)));
}

/**
 * Evaluates the quoted keys in a path.
 *
 * @param {KeyComponent[]} segments
 * @param {Scope} scope
 * @returns {MaybePromise<PathSegment[]>}
 */
function resolvePath(segments, scope) {
    return segments.length > 0 && segments.every(isPathSegment)
        ? segments
        : resolveQuotedKeys(segments, scope);
}

/**
 * @param {KeyComponent[]} segments
 * @param {Scope} scope
 * @returns {Promise<PathSegment[]>}
 */
async function resolveQuotedKeys(segments, scope) {
    if (segments.length === 0) {
        throw new BconfError("eval.invalid-node", "Invalid node: empty key path");
    }

    /** @type {PathSegment[]} */
    const path = [];

    for (const segment of segments) {
        if (isPathSegment(segment)) {
            path.push(segment);
            continue;
        }

        if (segment.type === "badExpression") {
            throw invalidSyntax(segment, scope);
        }

        if (segment.type !== "string") {
            throw unsupportedType("invalid key component of type", segment, scope);
        }

        const name = await evaluateString(segment, scope);
        if (name === "") {
            throw new BconfError(
                "eval.invalid-key",
                "Quoted key cannot resolve to an empty string",
                { loc: scope.at(segment) },
            );
        }

        path.push({ type: "identifier", name, start: segment.start });
    }

    return path;
}

/**
 * Writes a value through a key path. Missing blocks are created on the way, and frozen containers
 * are replaced by a copy. An index, or a path through a value that is not a container, is an
 * error.
 *
 * @param {Scope} scope Scope of the block the statement is in
 * @param {PathSegment[]} path
 * @param {Value} value
 * @returns {void}
 */
function assign(scope, path, value) {
    /** @type {Value} */
    let container = scope.block;

    for (const [position, segment] of path.entries()) {
        const next = path[position + 1];

        if (segment.type === "indexKey") {
            if (!(container instanceof ArrayValue)) {
                throw new BconfError(
                    "eval.invalid-node",
                    "Invalid node: a key path cannot start with an index",
                    { loc: scope.at(segment) },
                );
            }

            /** @type {number} */
            const length = container.items.length;
            /** @type {number} */
            const slot = segment.index < 0 ? length + segment.index : segment.index;
            if (slot < 0 || slot >= length) {
                throw outOfBounds(segment, length, scope);
            }

            if (next === undefined) {
                container.items[slot] = value;
                return;
            }

            /** @type {Value | undefined} */
            const existing = container.items[slot];
            if (existing === undefined) {
                throw outOfBounds(segment, length, scope);
            }
            /** @type {ArrayValue | BlockValue} */
            let child;

            if (next.type === "indexKey") {
                if (!(existing instanceof ArrayValue)) {
                    throw typeMismatch(
                        next,
                        `Value indexed with \`${next.index}\``,
                        "an array",
                        existing,
                        scope,
                    );
                }
                child = own(existing);
            } else {
                if (!(existing instanceof BlockValue)) {
                    throw typeMismatch(
                        next,
                        `Value accessed with \`${next.name}\``,
                        "a block",
                        existing,
                        scope,
                    );
                }
                child = own(existing);
            }

            if (child !== existing) {
                container.items[slot] = child;
            }
            container = child;
            continue;
        }

        if (!(container instanceof BlockValue)) {
            throw new BconfError(
                "eval.invalid-node",
                "Invalid node: a key path cannot start with an index",
                { loc: scope.at(segment) },
            );
        }

        /** @type {Map<string, Value>} */
        let map;
        if (segment.type === "variableKey") {
            container.variables ??= new Map();
            map = container.variables;
        } else {
            map = container.entries;
        }

        if (next === undefined) {
            map.set(segment.name, value);
            return;
        }

        /** @type {Value | undefined} */
        const existing = map.get(segment.name);
        /** @type {ArrayValue | BlockValue} */
        let child;

        if (next.type === "indexKey") {
            if (existing === undefined) {
                throw segment.type === "variableKey"
                    ? undefinedVariable(segment, scope)
                    : new BconfError(
                          "eval.undefined-key",
                          `Undefined key ${quoteLiteral(segment.name)}`,
                          { loc: scope.at(segment) },
                      );
            }

            if (!(existing instanceof ArrayValue)) {
                throw typeMismatch(
                    next,
                    `Value indexed with \`${next.index}\``,
                    "an array",
                    existing,
                    scope,
                );
            }
            child = own(existing);
        } else if (existing === undefined) {
            child = new BlockValue();
        } else if (existing instanceof BlockValue) {
            child = own(existing);
        } else {
            throw typeMismatch(
                next,
                `Value accessed with \`${next.name}\``,
                "a block",
                existing,
                scope,
            );
        }

        if (child !== existing) {
            map.set(segment.name, child);
        }
        container = child;
    }
}

/**
 * @param {Value} value
 * @param {PathSegment} segment
 * @returns {Value | undefined}
 */
function readSegment(value, segment) {
    if (segment.type === "indexKey") {
        return value instanceof ArrayValue ? value.items.at(segment.index) : undefined;
    }

    if (!(value instanceof BlockValue)) {
        return undefined;
    }

    return segment.type === "variableKey"
        ? value.variables?.get(segment.name)
        : value.entries.get(segment.name);
}

/**
 * @param {Value} start
 * @param {PathSegment[]} path
 * @returns {Value | undefined}
 */
function findValue(start, path) {
    /** @type {Value | undefined} */
    let value = start;

    for (const segment of path) {
        value = readSegment(value, segment);
        if (value === undefined) {
            return undefined;
        }
    }

    return value;
}

/**
 * @param {VariablePathNode} node
 * @param {Scope} scope
 * @returns {MaybePromise<Value>}
 */
function evaluateVariable(node, scope) {
    const path = resolvePath(node.segments, scope);

    return path instanceof Promise
        ? path.then((resolved) => readVariable(node, resolved, scope))
        : readVariable(node, path, scope);
}

/**
 * @param {VariablePathNode} node
 * @param {PathSegment[]} path
 * @param {Scope} scope
 * @returns {Value}
 */
function readVariable(node, path, scope) {
    const first = path[0];
    if (first?.type !== "variableKey") {
        throw new BconfError("eval.invalid-node", "Invalid node: invalid variable path", {
            loc: scope.at(node),
        });
    }

    let value = scope.get(first.name);
    if (value === undefined) {
        throw undefinedVariable(first, scope);
    }

    for (const segment of path.slice(1)) {
        const next = readSegment(value, segment);
        if (next === undefined) {
            throw missingSegment(value, segment, scope);
        }
        value = next;
    }

    return freeze(value);
}

/**
 * Explains why `readSegment` found nothing.
 *
 * @param {Value} value
 * @param {PathSegment} segment
 * @param {Scope} scope
 * @returns {BconfError}
 */
function missingSegment(value, segment, scope) {
    if (segment.type === "indexKey") {
        const { index } = segment;
        return value instanceof ArrayValue
            ? outOfBounds(segment, value.items.length, scope)
            : typeMismatch(segment, `Value indexed with \`${index}\``, "an array", value, scope);
    }

    const { name } = segment;
    if (!(value instanceof BlockValue)) {
        return typeMismatch(segment, `Value accessed with \`${name}\``, "a block", value, scope);
    }

    return segment.type === "variableKey"
        ? undefinedVariable(segment, scope)
        : new BconfError("eval.undefined-key", `Undefined key ${quoteLiteral(name)}`, {
              loc: scope.at(segment),
          });
}

/**
 * Finds a key path from the document root. Returns `undefined` when it does not exist.
 *
 * @param {string} text
 * @param {Call} call
 * @param {Expression | SpreadNode | WordNode} [written] Argument the path came from. If it is a
 *   string literal, an error points at the invalid character in it.
 * @returns {Promise<Value | undefined>}
 */
export async function lookup(text, { node, scope }, written) {
    const { evaluator, filename, locate, chain, root } = scope.source;
    /**
     * @param {number} offset Offset in the path
     * @returns {SourceLocation}
     */
    const locateInPath = (offset) =>
        locate((written?.type === "string" ? sourceOffset(written, offset) : null) ?? node.start);

    let segments;
    try {
        ({ segments } = parseKeyPath(text));
    } catch (error) {
        const known = error instanceof BconfError ? error : undefined;
        const detail = known?.reason ?? String(error);
        throw new BconfError(
            "eval.invalid-key",
            `Invalid key path ${quoteLiteral(text)}${detail ? `: ${detail}` : ""}`,
            { loc: locateInPath(known?.loc?.offset ?? 0), cause: error },
        );
    }

    const source = new Source(evaluator, filename, locateInPath, chain, scope.source);
    return findValue(root, await resolvePath(segments, new Scope(root, null, source)));
}

/**
 * Finds where a character of a string's value was written in the document. Returns `undefined` when
 * an embedded value comes before it, since its length is only known after evaluation.
 *
 * @param {StringLiteralNode} node
 * @param {number} index
 * @returns {number | undefined}
 */
function sourceOffset(node, index) {
    let offset = node.start;
    let remaining = index;

    for (const chunk of node.chunks) {
        if (chunk.type === "textChunk") {
            offset = chunk.start + Math.min(remaining, chunk.text.length);
            remaining -= chunk.text.length;
        } else if (chunk.type === "escapeSequenceChunk") {
            offset = chunk.start;
            remaining -= chunk.value.length;
        } else {
            return undefined;
        }

        if (remaining < 0) {
            return offset;
        }
    }

    return offset;
}

/**
 * @param {KeyComponent} segment
 * @returns {segment is PathSegment}
 */
function isPathSegment(segment) {
    return (
        segment.type === "identifier" ||
        segment.type === "variableKey" ||
        segment.type === "indexKey"
    );
}

/**
 * @param {{ start: number; index: number }} segment
 * @param {number} length
 * @param {Scope} scope
 * @returns {BconfError}
 */
function outOfBounds(segment, length, scope) {
    return new BconfError(
        "eval.undefined-key",
        `Array index ${segment.index} is out of bounds for an array of length ${length}`,
        { loc: scope.at(segment) },
    );
}

/**
 * @param {{ start: number }} node
 * @param {string} subject
 * @param {string} expected
 * @param {Value} actual
 * @param {Scope} scope
 * @returns {BconfError}
 */
function typeMismatch(node, subject, expected, actual, scope) {
    return new BconfError(
        "eval.type-mismatch",
        `${subject} must be ${expected} but found ${describeValue(actual)}`,
        { loc: scope.at(node) },
    );
}

/**
 * @param {{ start: number }} node
 * @param {Scope} scope
 * @returns {BconfError}
 */
function invalidSyntax(node, scope) {
    return new BconfError(
        "eval.invalid-syntax",
        "Cannot evaluate a document containing invalid syntax",
        { loc: scope.at(node) },
    );
}

/**
 * Only reachable with nodes built by hand, such as the result of a custom directive.
 *
 * @param {string} problem
 * @param {{ type?: string; start: number }} node
 * @param {Scope} scope
 * @returns {BconfError}
 */
function unsupportedType(problem, node, scope) {
    return new BconfError(
        "eval.invalid-node",
        `Invalid node: ${problem} ${quoteLiteral(node.type)}`,
        { loc: scope.at(node) },
    );
}

/**
 * @param {VariableKeyComponent} segment
 * @param {Scope} scope
 * @returns {BconfError}
 */
export function undefinedVariable(segment, scope) {
    return new BconfError(
        "eval.undefined-variable",
        `Undefined variable ${quoteLiteral(segment.name)}`,
        { loc: scope.at(segment) },
    );
}

/**
 * @param {ModifierNode | DirectiveNode} node
 * @param {string} expected
 * @param {string} actual
 * @param {Scope} scope
 * @returns {BconfError}
 */
export function invalidResult(node, expected, actual, scope) {
    const kind = node.type === "modifier" ? "Modifier" : "Directive";
    return new BconfError(
        "eval.function-failed",
        `${kind} ${quoteLiteral(node.name)} must return ${expected} but returned ${actual}`,
        { loc: scope.at(node) },
    );
}
