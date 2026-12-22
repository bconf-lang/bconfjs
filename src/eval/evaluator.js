/* oxlint-disable no-await-in-loop -- evaluation is intentionally sequential to preserve document order */
/**
 * @import {
 *   ErrorCode,
 *   RelatedInformation,
 *   SourceLocation
 * } from "../diagnostics/types.d.ts"
 * @import {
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
 *   VariablePathNode,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   PathSegment,
 *   Session,
 *   Source
 * } from "./internal.d.ts"
 * @import {
 *   DirectiveDefinition,
 *   Evaluation,
 *   EvaluatorOpts,
 *   FileLoader,
 *   FunctionContext,
 *   ImportedFile,
 *   Logger,
 *   MaybePromise,
 *   ModifierFn,
 *   ResolvedObject,
 *   ScopedContext,
 *   Value,
 *   ValueInput
 * } from "./types.d.ts"
 */

import { defaultFileLoader } from "#default-loader";
import { attachFilename, BconfError, formatReason } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { literalKind, toInteger } from "../lexer/literals.js";
import { parseDocument, parseKeyPath } from "../parser/parser.js";
import { builtinDirectives, builtinModifiers } from "./builtins.js";
import {
    FloatValue,
    BlockValue,
    describeValue,
    freeze,
    own,
    primitiveToString,
    toPlain,
    toValue,
} from "./values.js";

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const DEFAULT_MAX_IMPORT_DEPTH = 20;

/** Evaluates documents with one set of options. It keeps the files it has parsed. */
export class Evaluator {
    /** @type {Map<string, ModifierFn>} */ modifiers;
    /** @type {Map<string, DirectiveDefinition>} */ directives;
    /** @type {Record<string, string | undefined>} */ env;
    /** @type {Record<string, unknown>} */ state;
    /** @type {Logger | undefined} */ logger;
    /** @type {string | undefined} */ #filename;
    /** @type {FileLoader | null} */ #loadFile;
    /** @type {number} */ #maxImportDepth;
    /** @type {Map<string, DocumentNode>} */ #documents = new Map();

    /** @param {EvaluatorOpts} [opts] */
    constructor(opts = {}) {
        this.modifiers = new Map(Object.entries({ ...builtinModifiers, ...opts.modifiers }));
        this.directives = new Map(Object.entries({ ...builtinDirectives, ...opts.directives }));
        this.env = opts.env ?? {};
        this.state = opts.state ?? {};
        this.logger = opts.logger;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
        this.#loadFile = opts.loadFile === undefined ? defaultFileLoader : opts.loadFile;
        this.#maxImportDepth = opts.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH;
    }

    /**
     * Evaluates a parsed document. Each call starts from an empty scope.
     *
     * @template {object} [T=ResolvedObject]
     * @param {DocumentNode} document
     * @returns {Promise<Evaluation<T>>}
     */
    async evaluate(document) {
        const filename = this.#filename ?? document.filename;
        // The chain always starts with the document, so that its length is the import depth.
        const chain = [filename ?? "<document>"];
        const source = createSource(this.#createSession(), document.source, filename, chain);
        return finish(source, () => evaluateDocument(document, source));
    }

    /**
     * Loads, parses and evaluates a file through the configured file loader.
     *
     * @template {object} [T=ResolvedObject]
     * @param {string | URL} specifier
     * @returns {Promise<Evaluation<T>>}
     */
    async load(specifier) {
        const source = createSource(this.#createSession(), "", this.#filename, []);
        return finish(
            source,
            async () =>
                /** @type {ImportedFile} */ (await this.loadFrom(String(specifier), source)),
        );
    }

    /**
     * Loads and evaluates a file that keeps runtime values. Resolves to `undefined` only when
     * `optional` is set and the loader fails; any other error is still thrown.
     *
     * @param {string} specifier
     * @param {Source} from Where the file is loaded from
     * @param {{ start: number }} [node] Node to report if it cannot be loaded
     * @param {boolean} [optional]
     * @returns {Promise<ImportedFile | undefined>}
     */
    async loadFrom(specifier, { session, filename, locate, chain: outer }, node, optional) {
        /**
         * @param {ErrorCode} code
         * @param {string} reason
         * @param {unknown} [cause]
         * @returns {BconfError}
         */
        const failure = (code, reason, cause) =>
            new BconfError(code, reason, { loc: node && locate(node.start), filename, cause });

        if (this.#loadFile === null) {
            throw failure(
                "eval.no-file-loader",
                `No file loader is configured${specifier ? ` for ${quoteLiteral(specifier)}` : ""}`,
            );
        }

        if (outer.length > this.#maxImportDepth) {
            throw failure(
                "eval.too-deep",
                `Imports are nested deeper than ${this.#maxImportDepth} files`,
            );
        }

        let file;
        try {
            file = await this.#loadFile(specifier, filename);
        } catch (error) {
            if (error instanceof BconfError) {
                throw error;
            }

            if (optional) {
                return undefined;
            }

            const place = filename ? ` from ${quoteLiteral(filename)}` : "";
            throw failure(
                "eval.file-load-failed",
                `Failed to load ${quoteLiteral(specifier)}${place}: ${messageOf(error)}`,
                error,
            );
        }

        let text;
        try {
            text = typeof file.source === "string" ? file.source : decoder.decode(file.source);
        } catch (error) {
            throw failure("syntax.unexpected", "Invalid UTF-8", error);
        }

        const chain = [...outer, file.id];
        if (outer.includes(file.id)) {
            throw new BconfError(
                "eval.circular-file",
                `Circular file evaluation: ${chain.join(" -> ")}`,
                { filename: file.id },
            );
        }

        let document = this.#documents.get(file.id);
        if (document?.source !== text) {
            document = parseDocument(text, { filename: file.id });
            this.#documents.set(file.id, document);
        }

        return evaluateDocument(document, createSource(session, text, file.id, chain));
    }

    /** @returns {Session} */
    #createSession() {
        return { evaluator: this, warned: new Set(), after: [] };
    }
}

/**
 * Creates the state of a document that has its own root and exports.
 *
 * @param {Session} session
 * @param {string} text
 * @param {string | undefined} filename
 * @param {readonly string[]} chain
 * @returns {Source}
 */
function createSource(session, text, filename, chain) {
    return {
        session,
        filename,
        locate: locator(text),
        chain,
        root: new BlockValue(),
        exports: new Map(),
    };
}

/**
 * @param {string} text
 * @returns {Source["locate"]}
 */
function locator(text) {
    const lines = new LineIndex(text);
    return (offset) => lines.locationAt(offset);
}

/**
 * @param {DocumentNode} document
 * @param {Source} source
 * @returns {Promise<ImportedFile>}
 */
async function evaluateDocument(document, source) {
    const { root, exports } = source;
    await attribute(source, () => evaluateStatements(document.body, new Scope(root, null, source)));
    return { block: root, exports };
}

/**
 * Runs an evaluation for an entry point, then the callbacks that wait for it to finish.
 *
 * @template {object} T
 * @param {Source} source
 * @param {() => Promise<ImportedFile>} evaluateEntry
 * @returns {Promise<Evaluation<T>>}
 */
function finish(source, evaluateEntry) {
    return attribute(source, async () => {
        const { block, exports } = await evaluateEntry();
        for (const callback of source.session.after) {
            await callback();
        }

        return {
            result: /** @type {T} */ (/** @type {unknown} */ (block.toPlain())),
            exports: new Map(Array.from(exports, ([name, value]) => [name, toPlain(value)])),
        };
    });
}

/**
 * Runs something and adds the filename to the errors it throws. What is not a `BconfError`, such as
 * a stack overflow, becomes one.
 *
 * @template T
 * @param {Source} source
 * @param {() => T | Promise<T>} run
 * @returns {Promise<T>}
 */
async function attribute({ filename }, run) {
    try {
        return await run();
    } catch (error) {
        if (error instanceof BconfError) {
            throw attachFilename(error, filename);
        }

        if (isStackOverflow(error)) {
            throw new BconfError("eval.too-deep", "Value is nested too deeply", {
                filename,
                cause: error,
            });
        }

        const message = messageOf(error);
        throw new BconfError(
            "eval.internal",
            `Internal evaluation error${message ? `: ${message}` : ""}`,
            { filename, cause: error },
        );
    }
}

/**
 * Whether the engine ran out of stack. V8 and Safari throw a `RangeError` and Firefox an
 * `InternalError`, so the message tells it apart from other errors of those types.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function isStackOverflow(error) {
    return (
        error instanceof Error &&
        (error.name === "RangeError" || error.name === "InternalError") &&
        /call stack|too much recursion/i.test(error.message)
    );
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}

/** A block that names are looked up in, and the source of the nodes evaluated in it. */
class Scope {
    /** @type {BlockValue} */ block;
    /** @type {Scope | null} */ parent;
    /** @type {Source} */ source;

    /**
     * @param {BlockValue} block
     * @param {Scope | null} parent
     * @param {Source} source
     */
    constructor(block, parent, source) {
        this.block = block;
        this.parent = parent;
        this.source = source;
    }

    /** @returns {Evaluator} */
    get evaluator() {
        return this.source.session.evaluator;
    }

    /**
     * @param {string} name
     * @returns {Value | undefined}
     */
    get(name) {
        /** @type {Scope | null} */
        let scope = this;

        while (scope !== null) {
            const value = scope.block.variables?.get(name);
            if (value !== undefined) {
                return value;
            }
            scope = scope.parent;
        }

        return undefined;
    }

    /**
     * Creates an error at a node. Its location is only computed here, never for valid input.
     *
     * @param {ErrorCode} code
     * @param {string} reason
     * @param {{ start: number }} node
     * @param {unknown} [cause]
     * @returns {BconfError}
     */
    error(code, reason, node, cause) {
        return new BconfError(code, reason, { loc: this.source.locate(node.start), cause });
    }
}

/**
 * @param {Statement[]} statements
 * @param {Scope} scope
 * @returns {Promise<void>}
 */
async function evaluateStatements(statements, scope) {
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
function evaluate(node, scope) {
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
            return evaluateList(node.values, scope);
        case "block":
            return evaluateBlock(node, scope);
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
        throw scope.error(
            "syntax.number-out-of-range",
            `Numeric word ${quoteLiteral(node.text)} is out of range`,
            node,
        );
    }

    throw scope.error(
        "eval.type-mismatch",
        `Expected a value but found word ${quoteLiteral(node.text)}`,
        node,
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

    throw scope.error(
        "eval.invalid-node",
        `Invalid node: \`${node.value}\` is not a valid ${node.type}`,
        node,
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
 * Evaluates the items of an array or the arguments of a modifier.
 *
 * @param {(Expression | SpreadNode)[]} nodes
 * @param {Scope} scope
 * @returns {Promise<Value[]>}
 */
async function evaluateList(nodes, scope) {
    /** @type {Value[]} */
    const values = [];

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
    const modifier = scope.evaluator.modifiers.get(name);
    if (modifier === undefined) {
        throw scope.error("eval.unknown-modifier", `Unknown modifier ${quoteLiteral(name)}`, node);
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

        throw scope.error(
            "eval.function-failed",
            `${describeCall(node)} threw during evaluation: ${messageOf(error)}`,
            node,
            error,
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
    return toValue(result, (found) =>
        scope.error(
            "eval.function-failed",
            `${describeCall(node)} must return a value but returned ${found}`,
            node,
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

    throw scope.error("eval.resolver-no-match", "Resolver did not match any branch", node);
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
    const directive = scope.evaluator.directives.get(name.replace(/^@/, ""));
    if (directive === undefined) {
        throw scope.error(
            "eval.unknown-directive",
            `Unknown directive ${quoteLiteral(name)}`,
            node,
        );
    }

    const { run, discardable = false } =
        typeof directive === "function" ? { run: directive } : directive;
    let result = invoke(run, node.args, node, scope);
    if (result instanceof Promise) {
        result = await result;
    }

    if (result === undefined) {
        return null;
    }

    const value = convertResult(result, node, scope);
    if (statement && !discardable) {
        throw scope.error(
            "eval.function-failed",
            `${describeCall(node)} must produce no result as a statement but produced ${describeValue(value)}`,
            node,
        );
    }

    return value;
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
            throw scope.error(
                "eval.invalid-key",
                "Quoted key cannot resolve to an empty string",
                segment,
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
    /** @type {Value[] | BlockValue} */
    let container = scope.block;

    for (const [position, segment] of path.entries()) {
        const next = path[position + 1];
        if (next === undefined) {
            writeSegment(container, segment, value, scope);
            return;
        }

        const existing = readSegment(container, segment);
        /** @type {Value[] | BlockValue} */
        let child;

        if (existing === undefined) {
            if (segment.type === "indexKey" || next.type === "indexKey") {
                throw missing(container, segment, scope);
            }
            child = new BlockValue();
        } else if (
            next.type === "indexKey" ? Array.isArray(existing) : existing instanceof BlockValue
        ) {
            child = own(/** @type {Value[] | BlockValue} */ (existing));
        } else {
            throw missing(existing, next, scope);
        }

        if (child !== existing) {
            writeSegment(container, segment, child, scope);
        }
        container = child;
    }
}

/**
 * @param {Value[] | BlockValue} container
 * @param {PathSegment} segment
 * @param {Value} value
 * @param {Scope} scope
 * @returns {void}
 */
function writeSegment(container, segment, value, scope) {
    if (Array.isArray(container)) {
        const index = segment.type === "indexKey" ? segment.index : Number.NaN;
        const slot = index < 0 ? container.length + index : index;
        if (!(slot >= 0 && slot < container.length)) {
            throw missing(container, segment, scope);
        }
        container[slot] = value;
        return;
    }

    switch (segment.type) {
        case "indexKey":
            throw scope.error(
                "eval.invalid-node",
                "Invalid node: a key path cannot start with an index",
                segment,
            );
        case "variableKey":
            container.variables ??= new Map();
            container.variables.set(segment.name, value);
            break;
        case "identifier":
            container.set(segment.name, value);
            break;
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
        throw scope.error("eval.invalid-node", "Invalid node: invalid variable path", node);
    }

    let value = scope.get(first.name);
    if (value === undefined) {
        throw missing(scope.block, first, scope);
    }

    for (const segment of path.slice(1)) {
        const next = readSegment(value, segment);
        if (next === undefined) {
            throw missing(value, segment, scope);
        }
        value = next;
    }

    return freeze(value);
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
 * Explains why `segment` cannot be read from `value`.
 *
 * @param {Value} value
 * @param {PathSegment} segment
 * @param {Scope} scope
 * @returns {BconfError}
 */
function missing(value, segment, scope) {
    if (segment.type === "indexKey") {
        const { index } = segment;
        return Array.isArray(value)
            ? scope.error(
                  "eval.undefined-key",
                  `Array index ${index} is out of bounds for an array of length ${value.length}`,
                  segment,
              )
            : typeMismatch(segment, `Value indexed with \`${index}\``, "an array", value, scope);
    }

    const { name } = segment;
    if (!(value instanceof BlockValue)) {
        return typeMismatch(segment, `Value accessed with \`${name}\``, "a block", value, scope);
    }

    return segment.type === "variableKey"
        ? scope.error(
              "eval.undefined-variable",
              `Undefined variable ${quoteLiteral(name)}`,
              segment,
          )
        : scope.error("eval.undefined-key", `Undefined key ${quoteLiteral(name)}`, segment);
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
    return scope.error(
        "eval.type-mismatch",
        `${subject} must be ${expected} but found ${describeValue(actual)}`,
        node,
    );
}

/**
 * @param {{ start: number }} node
 * @param {Scope} scope
 * @returns {BconfError}
 */
function invalidSyntax(node, scope) {
    return scope.error(
        "eval.invalid-syntax",
        "Cannot evaluate a document containing invalid syntax",
        node,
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
    return scope.error(
        "eval.invalid-node",
        `Invalid node: ${problem} ${quoteLiteral(node.type)}`,
        node,
    );
}

/**
 * The context passed to every modifier and directive.
 *
 * @implements {FunctionContext}
 */
class FunctionContextImpl {
    /** @type {Scope} */
    #scope;
    /** @type {ModifierNode | DirectiveNode} */
    node;

    /**
     * Everything else is read from the scope when it is used, so a call only allocates two fields.
     *
     * @param {ModifierNode | DirectiveNode} node
     * @param {Scope} scope
     */
    constructor(node, scope) {
        this.node = node;
        this.#scope = scope;
    }

    /** @returns {Record<string, string | undefined>} */
    get env() {
        return this.#scope.evaluator.env;
    }

    /** @returns {Record<string, unknown>} */
    get state() {
        return this.#scope.evaluator.state;
    }

    /** @returns {string | undefined} */
    get filename() {
        return this.#scope.source.filename;
    }

    /** @returns {SourceLocation} */
    get loc() {
        return this.#scope.source.locate(this.node.start);
    }

    /**
     * @param {string} message
     * @param {{
     *     code?: ErrorCode;
     *     at?: { start: number };
     *     related?: RelatedInformation[];
     *     cause?: unknown;
     * }} [opts]
     * @returns {never}
     */
    fail(message, { code = "eval.custom", at = this.node, related, cause } = {}) {
        const loc = this.#scope.source.locate(at.start);
        throw new BconfError(code, message, { loc, related, cause });
    }

    /**
     * @param {string} path
     * @param {{ at?: Expression | SpreadNode | WordNode }} [opts]
     * @returns {Promise<Value | undefined>}
     */
    async lookup(path, { at } = {}) {
        const { source } = this.#scope;
        /**
         * If the path was written as a string literal, errors point at the character in it.
         *
         * @param {number} offset Offset in the path
         * @returns {SourceLocation}
         */
        const locate = (offset) =>
            source.locate(
                (at?.type === "string" ? sourceOffset(at, offset) : undefined) ?? this.node.start,
            );

        let segments;
        try {
            ({ segments } = parseKeyPath(path));
        } catch (error) {
            const known = error instanceof BconfError ? error : undefined;
            throw new BconfError(
                "eval.invalid-key",
                `Invalid key path ${quoteLiteral(path)}: ${known?.reason ?? messageOf(error)}`,
                { loc: locate(known?.loc?.offset ?? 0), cause: error },
            );
        }

        const scope = new Scope(source.root, null, { ...source, locate });
        const value = findValue(source.root, await resolvePath(segments, scope));
        // Frozen like every other read, so a function that returns it cannot share live state.
        return value === undefined ? undefined : freeze(value);
    }

    /**
     * Evaluates a node in the calling scope. A document becomes a block. One with a filename
     * reports errors and resolves imports as that file. The offsets of one without a filename mean
     * nothing to the reader, so its errors point at the call.
     *
     * @param {Expression | WordNode | DocumentNode} node
     * @returns {Promise<Value>}
     */
    async resolve(node) {
        const scope = this.#scope;
        if (node.type !== "doc") {
            return evaluate(node, scope);
        }

        const { source } = scope;
        const { filename } = node;
        const inner =
            filename === undefined
                ? { ...source, locate: () => source.locate(this.node.start) }
                : {
                      ...source,
                      filename,
                      locate: locator(node.source),
                      chain: [...source.chain, filename],
                  };
        const block = new BlockValue();
        await attribute(inner, () => evaluateStatements(node.body, new Scope(block, scope, inner)));
        return block;
    }

    /**
     * @overload
     * @param {string} specifier
     * @returns {Promise<ImportedFile>}
     */
    /**
     * @overload
     * @param {string} specifier
     * @param {{ optional?: boolean }} opts
     * @returns {Promise<ImportedFile | undefined>}
     */
    /**
     * @param {string} specifier
     * @param {{ optional?: boolean }} [opts]
     * @returns {Promise<ImportedFile | undefined>}
     */
    async load(specifier, opts) {
        const { evaluator, source } = this.#scope;
        const file = await evaluator.loadFrom(specifier, source, this.node, opts?.optional);
        return file && { block: freeze(file.block), exports: file.exports };
    }

    /**
     * @param {string} message
     * @param {{ once?: boolean }} [opts]
     * @returns {void}
     */
    warn(message, opts) {
        const { evaluator, source } = this.#scope;
        const { warned } = source.session;
        if (opts?.once && warned.has(message)) {
            return;
        }

        if (opts?.once) {
            warned.add(message);
        }
        evaluator.logger?.warn?.(formatReason(message, this.loc, source.filename));
    }

    /**
     * @param {string} name
     * @param {ValueInput} value
     * @returns {void}
     */
    export(name, value) {
        const scope = this.#scope;
        if (!name.startsWith("$")) {
            throw scope.error(
                "eval.function-failed",
                `Expected an export name starting with \`$\` but found ${quoteLiteral(name)}`,
                this.node,
            );
        }

        const exported = toValue(value, (found) =>
            scope.error(
                "eval.function-failed",
                `Cannot export ${found} as ${quoteLiteral(name)}`,
                this.node,
            ),
        );
        scope.source.exports.set(name, freeze(exported));
    }

    /**
     * @param {(block: BlockValue) => void} callback
     * @returns {void}
     */
    after(callback) {
        const { block, source } = this.#scope;
        // A block with variables is always copied instead of frozen, so a copy of this one cannot
        // stop the document from changing it.
        block.variables ??= new Map();
        source.session.after.push(() => attribute(source, () => callback(block)));
    }

    /** @returns {ScopedContext} */
    scoped() {
        const scope = new Scope(new BlockValue(), this.#scope, this.#scope.source);
        return Object.assign(new FunctionContextImpl(this.node, scope), {
            /**
             * @param {Statement[]} statements
             * @returns {Promise<void>}
             */
            run: (statements) => evaluateStatements(statements, scope),
        });
    }
}
