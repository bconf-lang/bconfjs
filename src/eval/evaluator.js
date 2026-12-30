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
 *   Received,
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
 * @import {Item} from "./values.js"
 */

import { BconfError, formatReason } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { literalType } from "../lexer/literals.js";
import { parseDocument, parseKeyPath } from "../parser/parser.js";
import {
    FloatValue,
    BlockValue,
    MarkedValue,
    convertItem,
    freeze,
    fromPlain,
    hasMarks,
    own,
    primitiveToString,
    readItem,
    shownText,
    toPlain,
    typeOf,
    unmark,
    writeItem,
    writeValue,
} from "./values.js";

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const DEFAULT_MAX_IMPORT_DEPTH = 20;

/**
 * Evaluates documents with one set of options. The only functions are the ones in the options. It
 * keeps the files it has parsed.
 */
export class Evaluator {
    /** @type {Record<string, ModifierFn>} */ modifiers;
    /** @type {Record<string, DirectiveDefinition>} */ directives;
    /** @type {Record<string, string | undefined>} */ env;
    /** @type {Record<string, unknown>} */ state;
    /** @type {Logger | undefined} */ logger;
    /** @type {string | undefined} */ #filename;
    /** @type {FileLoader | undefined} */ #loadFile;
    /** @type {number} */ #maxImportDepth;
    /** @type {Map<string, DocumentNode>} */ #documents = new Map();

    /** @param {EvaluatorOpts} [opts] */
    constructor(opts = {}) {
        this.modifiers = opts.modifiers ?? {};
        this.directives = opts.directives ?? {};
        this.env = opts.env ?? {};
        this.state = opts.state ?? {};
        this.logger = opts.logger;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
        this.#loadFile = opts.loadFile ?? undefined;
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
     * @param {string | MarkedValue} path
     * @param {Source} from Where the file is loaded from
     * @param {{ start: number }} [node] Node to report if it cannot be loaded
     * @param {boolean} [optional]
     * @returns {Promise<ImportedFile | undefined>}
     */
    async loadFrom(path, { session, filename, locate, chain: outer }, node, optional) {
        /**
         * @param {ErrorCode} code
         * @param {string} reason
         * @param {unknown} [cause]
         * @returns {BconfError}
         */
        const failure = (code, reason, cause) =>
            new BconfError(code, reason, { loc: node && locate(node.start), filename, cause });

        const specifier = /** @type {string} */ (unmark(path));
        const name = quoteLiteral(shownText(path));
        if (this.#loadFile === undefined) {
            throw failure(
                "eval.no-file-loader",
                `No file loader is configured${specifier ? ` for ${name}` : ""}`,
            );
        }

        if (outer.length > this.#maxImportDepth) {
            throw failure(
                "eval.too-deep",
                `Imports are nested deeper than ${this.#maxImportDepth} file${this.#maxImportDepth === 1 ? "" : "s"}`,
            );
        }

        let file;
        try {
            file = await this.#loadFile(specifier, filename);
        } catch (error) {
            if (error instanceof BconfError) {
                // Without a place of its own, it is about this file, so it is reported at the import.
                throw error.loc || error.filename
                    ? error
                    : failure(error.code, error.reason, error);
            }

            if (optional) {
                return undefined;
            }

            throw failure(
                "eval.file-load-failed",
                // The loader's message can have the path in it, and is still in the cause.
                `Cannot load ${name}${path === specifier ? `: ${messageOf(error)}` : ""}`,
                error,
            );
        }

        let text;
        try {
            text = typeof file.source === "string" ? file.source : decoder.decode(file.source);
        } catch (error) {
            const reason = `File ${name} is not valid UTF-8`;
            throw failure("syntax.unexpected", reason, error);
        }

        const chain = [...outer, file.id];
        if (outer.includes(file.id)) {
            const cycle = chain.slice(chain.indexOf(file.id)).map(quoteLiteral);
            throw new BconfError("eval.circular-file", `Circular import: ${cycle.join(" -> ")}`, {
                filename: file.id,
            });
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
        return { evaluator: this, after: [] };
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
    await evaluateStatements(document.body, new Scope(root, null, source));
    return { block: root, exports };
}

/**
 * Runs an evaluation for an entry point, then the callbacks that wait for it to finish. Every error
 * is a `BconfError`, also when the evaluator itself fails, such as by running out of stack.
 *
 * @template {object} T
 * @param {Source} source
 * @param {() => Promise<ImportedFile>} evaluateEntry
 * @returns {Promise<Evaluation<T>>}
 */
async function finish({ filename, session }, evaluateEntry) {
    try {
        const { block, exports } = await evaluateEntry();
        for (const callback of session.after) {
            await callback();
        }

        return {
            result: /** @type {T} */ (/** @type {unknown} */ (block.toPlain())),
            exports: new Map(Array.from(exports, ([name, value]) => [name, toPlain(value)])),
        };
    } catch (error) {
        throw error instanceof BconfError
            ? error
            : new BconfError("eval.internal", `Evaluation failed: ${messageOf(error)}`, {
                  filename,
                  cause: error,
              });
    }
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
     * @returns {Item | undefined}
     */
    get(name) {
        /** @type {Scope | null} */
        let scope = this;

        while (scope !== null) {
            const { variables } = scope.block;
            if (variables?.has(name)) {
                return readItem(variables, name);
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
     * @param {{ related?: RelatedInformation[]; cause?: unknown }} [opts]
     * @returns {BconfError}
     */
    error(code, reason, node, opts) {
        const { filename, locate } = this.source;
        return new BconfError(code, reason, { ...opts, loc: locate(node.start), filename });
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
                const item = await evaluate(statement.source, scope);
                const value = unmark(item);
                if (!(value instanceof BlockValue)) {
                    throw typeMismatch(statement.source, "`block`", item, scope);
                }

                const frozen = freeze(value);
                for (const name of frozen.keys()) {
                    writeItem(block, name, itemInside(item, frozen, name));
                }
                break;
            }
            case "directive":
                await evaluateDirective(statement, scope, true);
                break;
            case "badStatement":
                throw invalidNode(statement, scope);
        }
    }
}

/**
 * Evaluates an expression. The result is only a promise if something in it can wait, because a
 * promise for every value would make evaluation several times slower.
 *
 * @param {Expression | WordNode} node
 * @param {Scope} scope
 * @returns {MaybePromise<Item>}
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
        case "float":
            return new FloatValue(node.value);
        case "int":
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
        default:
            throw invalidNode(node, scope);
    }
}

/**
 * Evaluates a word's parsed value.
 *
 * @param {WordNode} node
 * @param {Scope} scope
 * @returns {MaybePromise<Item>}
 */
function evaluateWord(node, scope) {
    const { value } = node;

    if (value !== null && value !== undefined) {
        return evaluate(value, scope);
    }

    // A number in range has a value, so this one is out of range.
    const type = literalType(node.text);
    if (type === "Integer" || type === "Float") {
        throw scope.error(
            "syntax.number-out-of-range",
            `Number ${quoteLiteral(node.text)} is out of range`,
            node,
        );
    }

    throw scope.error(
        "eval.type-mismatch",
        `Expected a value, found word ${quoteLiteral(node.text)}`,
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
            if (value instanceof MarkedValue) {
                writeItem(values, values.length, value);
            } else {
                values.push(value);
            }
            continue;
        }

        const items = unmark(value);
        if (!Array.isArray(items)) {
            throw typeMismatch(node.source, "`array`", value, scope);
        }

        const frozen = freeze(items);
        for (const index of frozen.keys()) {
            writeItem(values, values.length, itemInside(value, frozen, index));
        }
    }

    return values;
}

/**
 * Reads a value inside another one. Everything in a sensitive value is sensitive.
 *
 * @param {Item} outer
 * @param {Value[] | Map<string, Value>} container What `outer` holds
 * @param {string | number} key
 * @returns {Item}
 */
function itemInside(outer, container, key) {
    const item = readItem(container, key) ?? null;
    return outer instanceof MarkedValue && !(item instanceof MarkedValue)
        ? new MarkedValue(item)
        : item;
}

/**
 * @param {StringLiteralNode} node
 * @param {Scope} scope
 * @returns {Promise<Item>}
 */
async function evaluateString(node, scope) {
    let text = "";
    /** @type {string | null} The same text as a message shows it, if a part is sensitive */
    let shown = null;

    for (const chunk of node.chunks) {
        switch (chunk.type) {
            case "textChunk":
                text += chunk.text;
                shown = shown === null ? null : shown + chunk.text;
                break;
            case "escapeSequenceChunk":
                text += chunk.value;
                shown = shown === null ? null : shown + chunk.value;
                break;
            case "embeddedValueChunk": {
                let value = evaluate(chunk.value, scope);
                if (value instanceof Promise) {
                    value = await value;
                }

                const embedded = primitiveToString(unmark(value));
                if (embedded === undefined) {
                    const expected = "`string | number | boolean | null`";
                    throw typeMismatch(chunk, expected, value, scope);
                }

                if (shown !== null || value instanceof MarkedValue) {
                    shown = (shown ?? text) + shownText(value);
                }
                text += embedded;
                break;
            }
            case "badExpression":
                throw invalidNode(chunk, scope);
        }
    }

    return shown === null ? text : new MarkedValue(text, true, shown);
}

/**
 * @param {ModifierNode} node
 * @param {Scope} scope
 * @returns {Promise<Item>}
 */
async function evaluateModifier(node, scope) {
    const { name } = node;
    const { modifiers } = scope.evaluator;
    const modifier = Object.hasOwn(modifiers, name) ? modifiers[name] : undefined;
    if (modifier === undefined) {
        throw scope.error("eval.unknown-modifier", `Unknown modifier ${quoteLiteral(name)}`, node);
    }

    const args = await evaluateList(node.args, scope);
    /** @type {Received} */
    const received = { isSensitive: false, containers: null };
    if (hasMarks(args)) {
        for (const index of args.keys()) {
            receive(readItem(args, index) ?? null, received);
        }
    }
    // `undefined` is only a result for directives.
    return /** @type {Item} */ (await call(modifier, args, node, scope, received));
}

/**
 * Notes that a call gets a value.
 *
 * @param {Item} item
 * @param {Received} received
 * @returns {Value}
 */
function receive(item, received) {
    const value = unmark(item);
    if (item instanceof MarkedValue) {
        received.isSensitive = true;
    } else if (hasMarks(value)) {
        (received.containers ??= []).push(value);
    }
    return value;
}

/**
 * Marks what a call returns or exports if it got something sensitive, unless the function says what
 * it is. An array or block that it got and passes on has its own marks.
 *
 * @param {Item} item
 * @param {Received} received
 * @returns {Item}
 */
function markResult(item, { isSensitive, containers }) {
    if (item instanceof MarkedValue) {
        return item.isSensitive ? item : item.value;
    }
    return isSensitive || (containers !== null && !containers.includes(item))
        ? new MarkedValue(item)
        : item;
}

/**
 * Calls a modifier or directive and converts its result. Anything it throws that is not a bconf
 * error is reported at the call.
 *
 * @template T
 * @param {(args: T, ctx: FunctionContext) => unknown} run
 * @param {T} args
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @param {Received} received
 * @returns {Promise<Item | undefined>} `undefined` if a directive has no result
 */
async function call(run, args, node, scope, received) {
    const isDirective = node.type === "directive";

    try {
        const result = await run(args, new FunctionContextImpl(node, scope, received));
        return result === undefined && isDirective
            ? undefined
            : markResult(convertItem(result), received);
    } catch (error) {
        throw error instanceof BconfError
            ? error
            : scope.error(
                  "eval.function-failed",
                  `${isDirective ? "Directive" : "Modifier"} ${quoteLiteral(node.name)} failed: ${messageOf(error)}`,
                  node,
                  { cause: error },
              );
    }
}

/**
 * @param {ResolverNode} node
 * @param {Scope} scope
 * @returns {Promise<Item>}
 */
async function evaluateResolver(node, scope) {
    for (const { condition, value } of node.branches) {
        if (condition !== undefined) {
            const item = await evaluate(condition, scope);
            const matches = unmark(item);
            if (typeof matches !== "boolean") {
                throw typeMismatch(condition, "`boolean`", item, scope);
            }

            if (!matches) {
                continue;
            }
        }

        return evaluate(value, scope);
    }

    throw scope.error("eval.resolver-no-match", "Every condition is `false`", node);
}

/**
 * Calls a directive. One used as a statement must produce no result unless it is discardable,
 * because nothing would use it.
 *
 * @param {DirectiveNode} node
 * @param {Scope} scope
 * @param {boolean} [statement]
 * @returns {Promise<Item>}
 */
async function evaluateDirective(node, scope, statement = false) {
    const { name } = node;
    const { directives } = scope.evaluator;
    const key = name.slice(1);
    const directive = Object.hasOwn(directives, key) ? directives[key] : undefined;
    if (directive === undefined) {
        throw scope.error(
            "eval.unknown-directive",
            `Unknown directive ${quoteLiteral(name)}`,
            node,
        );
    }

    const { run, discardable = false } =
        typeof directive === "function" ? { run: directive } : directive;
    const value = await call(run, node.args, node, scope, {
        isSensitive: false,
        containers: null,
    });

    if (value !== undefined && statement && !discardable) {
        throw scope.error(
            "eval.function-failed",
            `The result of ${quoteLiteral(name)} is not used`,
            node,
        );
    }

    return value ?? null;
}

/**
 * Evaluates the quoted keys in a path.
 *
 * @param {KeyComponent[]} segments
 * @param {Scope} scope
 * @returns {MaybePromise<PathSegment[]>}
 */
function resolvePath(segments, scope) {
    return segments.every(isPathSegment) ? segments : resolveQuotedKeys(segments, scope);
}

/**
 * @param {KeyComponent[]} segments
 * @param {Scope} scope
 * @returns {Promise<PathSegment[]>}
 */
async function resolveQuotedKeys(segments, scope) {
    /** @type {PathSegment[]} */
    const path = [];

    for (const segment of segments) {
        if (isPathSegment(segment)) {
            path.push(segment);
            continue;
        }

        if (segment.type !== "string") {
            throw invalidNode(segment, scope);
        }

        const item = await evaluateString(segment, scope);
        const name = /** @type {string} */ (unmark(item));
        if (name === "") {
            throw scope.error("eval.invalid-key", "A key cannot be an empty string", segment);
        }

        path.push({ type: "identifier", name, shown: shownText(item), start: segment.start });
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
 * @param {Item} value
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

        const item = readSegment(container, segment);
        const existing = item === undefined ? undefined : unmark(item);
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
            const marked = item instanceof MarkedValue ? new MarkedValue(child) : child;
            writeSegment(container, segment, marked, scope);
        }
        container = child;
    }
}

/**
 * @param {Value[] | BlockValue} container
 * @param {PathSegment} segment
 * @param {Item} item
 * @param {Scope} scope
 * @returns {void}
 */
function writeSegment(container, segment, item, scope) {
    if (Array.isArray(container)) {
        const index = segment.type === "indexKey" ? segment.index : Number.NaN;
        const slot = index < 0 ? container.length + index : index;
        if (!(slot >= 0 && slot < container.length)) {
            throw missing(container, segment, scope);
        }
        writeItem(container, slot, item);
        return;
    }

    if (segment.type === "variableKey") {
        container.variables ??= new Map();
        writeItem(container.variables, segment.name, item);
    } else if (segment.type === "identifier") {
        writeItem(container, segment.name, item);
    }
}

/**
 * @param {Item} outer
 * @param {PathSegment} segment
 * @returns {Item | undefined}
 */
function readSegment(outer, segment) {
    const value = unmark(outer);
    /** @type {Value[] | Map<string, Value> | null} */
    let container = null;
    /** @type {string | number} */
    let key;
    if (segment.type === "indexKey") {
        container = Array.isArray(value) ? value : null;
        key = segment.index < 0 ? (container?.length ?? 0) + segment.index : segment.index;
    } else {
        key = segment.name;
        if (value instanceof BlockValue) {
            container = segment.type === "variableKey" ? value.variables : value;
        }
    }

    const item = container === null ? undefined : readItem(container, key);
    return item === undefined || outer === value || item instanceof MarkedValue
        ? item
        : new MarkedValue(item);
}

/**
 * @param {Value} start
 * @param {PathSegment[]} path
 * @returns {Item | undefined}
 */
function findValue(start, path) {
    /** @type {Item | undefined} */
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
 * @returns {MaybePromise<Item>}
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
 * @returns {Item}
 */
function readVariable(node, path, scope) {
    const first = path[0];
    if (first?.type !== "variableKey") {
        throw invalidNode(node, scope);
    }

    let value = scope.get(first.name);
    if (value === undefined) {
        throw missing(scope.block, first, scope);
    }

    for (const segment of path.slice(1)) {
        const next = readSegment(value, segment);
        if (next === undefined) {
            throw missing(unmark(value), segment, scope);
        }
        value = next;
    }

    return freezeItem(value);
}

/**
 * @param {Item} item
 * @returns {Item}
 */
function freezeItem(item) {
    return item instanceof MarkedValue
        ? new MarkedValue(freeze(item.value), true, item.shown)
        : freeze(item);
}

/**
 * @param {KeyComponent} segment
 * @returns {segment is PathSegment}
 */
function isPathSegment(segment) {
    return segment.type !== "string" && segment.type !== "badExpression";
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
        if (!Array.isArray(value)) {
            const reason = `Cannot read item \`${index}\` of \`${typeOf(value)}\``;
            return scope.error("eval.type-mismatch", reason, segment);
        }
        const items = value.length === 1 ? "item" : "items";
        return scope.error(
            "eval.undefined-key",
            `Undefined item \`${index}\`: the array has ${value.length} ${items}`,
            segment,
        );
    }

    const name = "shown" in segment ? segment.shown : segment.name;
    const kind = segment.type === "variableKey" ? "variable" : "key";
    if (!(value instanceof BlockValue)) {
        const reason = `Cannot read ${kind} ${quoteLiteral(name)} of \`${typeOf(value)}\``;
        return scope.error("eval.type-mismatch", reason, segment);
    }

    return scope.error(
        kind === "variable" ? "eval.undefined-variable" : "eval.undefined-key",
        `Undefined ${kind} ${quoteLiteral(name)}`,
        segment,
    );
}

/**
 * @param {{ start: number }} node
 * @param {string} expected
 * @param {Item} found
 * @param {Scope} scope
 * @returns {BconfError}
 */
function typeMismatch(node, expected, found, scope) {
    return scope.error(
        "eval.type-mismatch",
        `Expected ${expected}, found ${writeValue(found)}`,
        node,
    );
}

/**
 * Only reachable with a document that was parsed with `recover`, or nodes built by hand.
 *
 * @param {{ start: number }} node
 * @param {Scope} scope
 * @returns {BconfError}
 */
function invalidNode(node, scope) {
    return scope.error(
        "eval.invalid-syntax",
        "Cannot evaluate a document containing invalid syntax",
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
    /** @type {Received} */
    #received;
    /** @type {ModifierNode | DirectiveNode} */
    node;

    /**
     * Everything else is read from the scope when it is used, so a call only allocates three
     * fields.
     *
     * @param {ModifierNode | DirectiveNode} node
     * @param {Scope} scope
     * @param {Received} received
     */
    constructor(node, scope, received) {
        this.node = node;
        this.#scope = scope;
        this.#received = received;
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
    fail(message, { code = "eval.custom", at = this.node, ...opts } = {}) {
        throw this.#scope.error(code, message, at, opts);
    }

    /**
     * @param {ValueInput} value
     * @param {boolean} [isSensitive]
     * @returns {MarkedValue}
     */
    sensitive(value, isSensitive) {
        return new MarkedValue(fromPlain(value), isSensitive);
    }

    /**
     * @param {string} path
     * @returns {Promise<Value | undefined>}
     */
    async lookup(path) {
        const { source } = this.#scope;
        let segments;
        try {
            ({ segments } = parseKeyPath(path));
        } catch (error) {
            const shown = shownText(this.#received.isSensitive ? new MarkedValue(path) : path);
            return this.fail(`Invalid key path ${quoteLiteral(shown)}`, {
                code: "eval.invalid-key",
                cause: error,
            });
        }

        // Offsets in the path mean nothing in the document, so its errors point at the call.
        const scope = new Scope(source.root, null, { ...source, locate: () => this.loc });
        const value = findValue(source.root, await resolvePath(segments, scope));
        // Frozen like every other read, so a function that returns it cannot share live state.
        return value === undefined ? undefined : receive(freezeItem(value), this.#received);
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
            return receive(await evaluate(node, scope), this.#received);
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
        await evaluateStatements(node.body, new Scope(block, scope, inner));
        return receive(block, this.#received);
    }

    /**
     * @overload
     * @param {string | MarkedValue} specifier
     * @returns {Promise<ImportedFile>}
     */
    /**
     * @overload
     * @param {string | MarkedValue} specifier
     * @param {{ optional?: boolean }} opts
     * @returns {Promise<ImportedFile | undefined>}
     */
    /**
     * @param {string | MarkedValue} specifier
     * @param {{ optional?: boolean }} [opts]
     * @returns {Promise<ImportedFile | undefined>}
     */
    async load(specifier, opts) {
        const { evaluator, source } = this.#scope;
        const file = await evaluator.loadFrom(specifier, source, this.node, opts?.optional);
        if (file === undefined) {
            return undefined;
        }

        const block = freeze(file.block);
        receive(block, this.#received);
        return { block, exports: file.exports };
    }

    /**
     * @param {string} message
     * @returns {void}
     */
    warn(message) {
        const { evaluator, source } = this.#scope;
        evaluator.logger?.warn?.(formatReason(message, this.loc, source.filename));
    }

    /**
     * @param {string} name
     * @param {ValueInput} value
     * @returns {void}
     */
    export(name, value) {
        if (!name.startsWith("$")) {
            throw new TypeError(
                `Expected a name that starts with \`$\`, found ${quoteLiteral(name)}`,
            );
        }

        const item = markResult(convertItem(value), this.#received);
        writeItem(this.#scope.source.exports, name, freezeItem(item));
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
        source.session.after.push(() => callback(block));
    }

    /** @returns {ScopedContext} */
    scoped() {
        const scope = new Scope(new BlockValue(), this.#scope, this.#scope.source);
        return Object.assign(new FunctionContextImpl(this.node, scope, this.#received), {
            /**
             * @param {Statement[]} statements
             * @returns {Promise<void>}
             */
            run: (statements) => evaluateStatements(statements, scope),
        });
    }
}
