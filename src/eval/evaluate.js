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
 * @import {PathSegment} from "./internal.d.ts"
 * @import {
 *   FunctionContext,
 *   MaybePromise,
 *   Value
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { literalKind, toInteger } from "../lexer/literals.js";
import { parseKeyPath } from "../parser/parser.js";
import { FunctionContextImpl } from "./functions.js";
import { isStackOverflow, Scope, Source } from "./scope.js";
import { describeValue, primitiveToString } from "./operations.js";
import { FloatValue, BlockValue, freeze, own, toValue } from "./values.js";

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

                for (const [name, entry] of freeze(value)) {
                    block.set(name, entry);
                }
                break;
            }
            case "directive":
                await evaluateDirective(statement, scope, true);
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
 * Evaluates a word's parsed value.
 *
 * @param {WordNode} node
 * @param {Scope} scope
 * @returns {MaybePromise<Value>}
 */
function evaluateWord(node, scope) {
    const { value } = node;

    if (value !== null && value !== undefined) {
        return evaluate(value, scope);
    }

    // A number in range has a value, so this one is out of range.
    const kind = literalKind(node.text);
    if (kind === "int" || kind === "float") {
        throw new BconfError(
            "syntax.number-out-of-range",
            `Numeric word ${quoteLiteral(node.text)} is out of range`,
            { loc: scope.at(node) },
        );
    }

    throw new BconfError(
        "eval.type-mismatch",
        `Expected a value but found word ${quoteLiteral(node.text)}`,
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
        return new FloatValue(node.value);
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
 * Evaluates a block literal.
 *
 * @param {BlockLiteralNode} node
 * @param {Scope} scope
 * @returns {Promise<BlockValue>}
 */
async function evaluateBlock(node, scope) {
    const container = new BlockValue();
    await evaluateStatements(node.body, new Scope(container, scope, scope.source));
    return container;
}

/**
 * @param {ArrayLiteralNode | BlockLiteralNode} node
 * @param {Scope} scope
 * @returns {Promise<Value[] | BlockValue>}
 */
async function evaluateContainer(node, scope) {
    if (node.type === "array") {
        return evaluateList(node.values, scope);
    }

    return evaluateBlock(node, scope);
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

        if (!Array.isArray(value)) {
            throw typeMismatch(node.source, "Spread source", "an array", value, scope);
        }

        for (const item of freeze(value)) {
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
    const modifier = scope.source.session.evaluator.modifiers.get(name);
    if (modifier === undefined) {
        throw new BconfError("eval.unknown-modifier", `Unknown modifier ${quoteLiteral(name)}`, {
            loc: scope.at(node),
        });
    }

    let result = invoke(modifier, await evaluateList(node.args, scope), node, scope);
    if (result instanceof Promise) {
        result = await result;
    }

    return convertResult(result, node, scope);
}

/**
 * Calls a modifier or directive. Anything it throws that is not a bconf error is reported at the
 * call. The result is only a promise if the function returned one, because a promise for every call
 * would slow evaluation down.
 *
 * @template T
 * @param {(args: T, ctx: FunctionContext) => unknown} run
 * @param {T} args
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @returns {unknown}
 */
function invoke(run, args, node, scope) {
    /**
     * @param {unknown} error
     * @returns {never}
     */
    const fail = (error) => {
        // A stack overflow is the evaluator's limit rather than the function's fault.
        if (error instanceof BconfError || isStackOverflow(error)) {
            throw error;
        }

        const message = error instanceof Error ? error.message : String(error);
        throw new BconfError(
            "eval.function-failed",
            `${describeCall(node)} threw during evaluation: ${message}`,
            { loc: scope.at(node), cause: error },
        );
    };

    try {
        const result = run(args, new FunctionContextImpl(node, scope));
        const isThenable =
            typeof (/** @type {{ then?: unknown } | null | undefined} */ (result)?.then) ===
            "function";
        return isThenable ? Promise.resolve(result).catch(fail) : result;
    } catch (error) {
        return fail(error);
    }
}

/**
 * @param {unknown} result
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @returns {Value}
 */
function convertResult(result, node, scope) {
    return toValue(
        result,
        (found) =>
            new BconfError(
                "eval.function-failed",
                `${describeCall(node)} must return a value but returned ${found}`,
                { loc: scope.at(node) },
            ),
    );
}

/**
 * @param {ModifierNode | DirectiveNode} node
 * @returns {string}
 */
function describeCall({ type, name }) {
    return `${type === "modifier" ? "Modifier" : "Directive"} ${quoteLiteral(name)}`;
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
 * Calls a directive. One used as a statement must produce no result unless it is discardable,
 * because nothing would use it.
 *
 * @param {DirectiveNode} node
 * @param {Scope} scope
 * @param {boolean} [statement]
 * @returns {Promise<Value>}
 */
async function evaluateDirective(node, scope, statement = false) {
    const { name } = node;
    const directive = scope.source.session.evaluator.directives.get(name.replace(/^@/, ""));
    if (directive === undefined) {
        throw new BconfError("eval.unknown-directive", `Unknown directive ${quoteLiteral(name)}`, {
            loc: scope.at(node),
        });
    }

    let result = invoke(directive.run, node.args, node, scope);
    if (result instanceof Promise) {
        result = await result;
    }

    if (result === undefined) {
        return null;
    }

    const value = convertResult(result, node, scope);
    if (statement && !directive.discardable) {
        throw new BconfError(
            "eval.function-failed",
            `${describeCall(node)} must produce no result as a statement but produced ${describeValue(value)}`,
            { loc: scope.at(node) },
        );
    }

    return value;
}

/**
 * Evaluates a node for a custom function. A document becomes a block.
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
 * Evaluates a document for a custom function. One with a filename reports errors and resolves
 * imports as that file. The offsets of one without a filename mean nothing to the reader, so its
 * errors point at the call.
 *
 * @param {DocumentNode} document
 * @param {ModifierNode | DirectiveNode} call
 * @param {Scope} scope
 * @returns {Promise<void>}
 */
function evaluateCustomDocument({ body, source: text, filename }, call, { block, parent, source }) {
    const { session, chain, locate, root, exports } = source;
    const lines = new LineIndex(text);
    const returned =
        filename === undefined
            ? new Source(session, source.filename, () => locate(call.start), chain, root, exports)
            : new Source(
                  session,
                  filename,
                  (offset) => lines.locationAt(offset),
                  [...chain, filename],
                  root,
                  exports,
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
    /** @type {BlockValue} */
    let block = scope.block;
    /** @type {Value[] | undefined} */
    let array;

    for (const [position, segment] of path.entries()) {
        const next = path[position + 1];
        /** @type {Value[] | null} */
        let items = null;
        /** @type {Map<string, Value> | null} */
        let map = null;
        /** @type {number} */
        let index = 0;
        /** @type {number} */
        let length = 0;
        /** @type {string} */
        let name = "";

        if (segment.type === "indexKey") {
            if (array === undefined) {
                throw new BconfError(
                    "eval.invalid-node",
                    "Invalid node: a key path cannot start with an index",
                    { loc: scope.at(segment) },
                );
            }

            length = array.length;
            const slot = segment.index < 0 ? length + segment.index : segment.index;
            if (slot < 0 || slot >= length) {
                throw outOfBounds(segment, length, scope);
            }
            items = array;
            index = slot;
        } else {
            if (segment.type === "variableKey") {
                block.variables ??= new Map();
                map = block.variables;
            } else {
                map = block;
            }
            name = segment.name;
        }

        if (next === undefined) {
            if (items !== null) {
                items[index] = value;
            } else if (map !== null) {
                map.set(name, value);
            }
            return;
        }

        /** @type {Value | undefined} */
        let existing;
        if (items !== null) {
            existing = items[index];
        } else if (map !== null) {
            existing = map.get(name);
        }

        /** @type {Value[] | undefined} */
        let nextArray;
        /** @type {BlockValue | undefined} */
        let nextBlock;
        /** @type {Value[] | BlockValue} */
        let child;

        if (existing === undefined) {
            if (segment.type === "indexKey") {
                throw outOfBounds(segment, length, scope);
            }
            if (next.type === "indexKey") {
                throw segment.type === "variableKey"
                    ? undefinedVariable(segment, scope)
                    : new BconfError(
                          "eval.undefined-key",
                          `Undefined key ${quoteLiteral(segment.name)}`,
                          { loc: scope.at(segment) },
                      );
            }
            child = new BlockValue();
            nextBlock = child;
        } else if (next.type === "indexKey") {
            if (!Array.isArray(existing)) {
                throw typeMismatch(
                    next,
                    `Value indexed with \`${next.index}\``,
                    "an array",
                    existing,
                    scope,
                );
            }
            child = own(existing);
            nextArray = child;
        } else if (existing instanceof BlockValue) {
            child = own(existing);
            nextBlock = child;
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
            if (items !== null) {
                items[index] = child;
            } else if (map !== null) {
                map.set(name, child);
            }
        }

        if (nextArray !== undefined) {
            array = nextArray;
        } else if (nextBlock !== undefined) {
            block = nextBlock;
        }
    }
}

/**
 * @param {Value} value
 * @param {PathSegment} segment
 * @returns {Value | undefined}
 */
function readSegment(value, segment) {
    if (segment.type === "indexKey") {
        return Array.isArray(value) ? value.at(segment.index) : undefined;
    }

    if (!(value instanceof BlockValue)) {
        return undefined;
    }

    return segment.type === "variableKey"
        ? value.variables?.get(segment.name)
        : value.get(segment.name);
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
        return Array.isArray(value)
            ? outOfBounds(segment, value.length, scope)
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
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @param {Expression | SpreadNode | WordNode} [written] Argument the path came from. If it is a
 *   string literal, an error points at the invalid character in it.
 * @returns {Promise<Value | undefined>}
 */
export async function lookup(text, node, scope, written) {
    const { session, filename, locate, chain, root, exports } = scope.source;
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

    const source = new Source(session, filename, locateInPath, chain, root, exports);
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
