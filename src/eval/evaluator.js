/* oxlint-disable no-await-in-loop -- evaluation is intentionally sequential to preserve document order */
/**
 * @import {
 *   ArrayLiteralNode,
 *   AssignmentOperator,
 *   BlockLiteralNode,
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   IdentifierNode,
 *   IndexKeyComponent,
 *   KeyComponent,
 *   ModifierNode,
 *   ResolverNode,
 *   SpreadNode,
 *   Statement,
 *   StringLiteralNode,
 *   VariableKeyComponent,
 *   VariablePathNode
 * } from "../ast/index.d.ts"
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {
 *   BuiltinContext,
 *   BuiltinDirectiveFn,
 *   BuiltinModifierFn,
 *   ImportedFile
 * } from "./internal.d.ts"
 * @import {
 *   DirectiveContext,
 *   DirectiveFn,
 *   EvaluatedValue,
 *   EvaluatorOpts,
 *   FileEvaluation,
 *   FileLoader,
 *   FunctionContext,
 *   MaybePromise,
 *   ModifierContext,
 *   ModifierFn,
 *   ResolvedObject,
 *   ResolvedValue
 * } from "./types.d.ts"
 * @import {Value} from "./values.js"
 */

import { Parser, parseKeyPath } from "../parser/parser.js";
import { createIdentifierNode, createVariableKeyComponent } from "../ast/builders.js";
import { builtinDirectives, builtinModifiers, isBuiltin } from "./builtins.js";
import { defaultFileLoader } from "#default-loader";
import { BconfError, attachFilename } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { describeValue as describeNode, quoteLiteral } from "../diagnostics/utils.js";
import {
    ArrayValue,
    BlockValue,
    FloatValue,
    describeValue,
    freeze,
    fromPlain,
    own,
    primitiveToString,
    toNode,
    toPlain,
} from "./values.js";

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * A key path segment whose name is known. Quoted keys are evaluated to an identifier.
 *
 * @typedef {IdentifierNode | VariableKeyComponent | IndexKeyComponent} PathSegment
 */

/**
 * `instanceof` alone narrows to `BconfError<any>`.
 *
 * @param {unknown} error
 * @returns {error is BconfError}
 */
function isBconfError(error) {
    return error instanceof BconfError;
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

class Scope {
    /** @type {BlockValue} */ block;
    /** @type {Scope | null} */ parent;

    /**
     * @param {BlockValue} block
     * @param {Scope | null} parent
     */
    constructor(block, parent) {
        this.block = block;
        this.parent = parent;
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
}

export class Evaluator {
    /** @type {Map<string, ModifierFn | BuiltinModifierFn>} */ #modifiers;
    /** @type {Map<string, DirectiveFn | BuiltinDirectiveFn>} */ #directives;
    /** @type {FileLoader | null} */ #loadFile;
    /** @type {Record<string, string | undefined>} */ #env;
    /** @type {Record<string, unknown>} */ #state;
    /** @type {Map<string, DocumentNode>} */ #documents;
    /** @type {string | undefined} */ #filename;

    // Each document is evaluated by its own child evaluator, so one evaluator can run several at
    // once. The fields below belong to the document.
    /** @type {readonly string[]} Files being evaluated, ending with this one */ #chain = [];
    /** @type {LineIndex} */ #lines = new LineIndex("");
    /** @type {number | undefined} Offset to report instead of the offsets of nodes */ #callStart;
    /** @type {BlockValue} */ #root = new BlockValue();
    /** @type {Map<string, Value>} */ #exports = new Map();

    /** @type {ReadonlyMap<string, ResolvedValue>} */ exports = new Map();

    /**
     * @param {EvaluatorOpts} [opts]
     * @param {Evaluator} [parent] Evaluator to share everything but the filename with
     */
    constructor(opts = {}, parent) {
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);

        if (parent !== undefined) {
            this.#modifiers = parent.#modifiers;
            this.#directives = parent.#directives;
            this.#loadFile = parent.#loadFile;
            this.#env = parent.#env;
            this.#state = parent.#state;
            this.#documents = parent.#documents;
            return;
        }

        this.#modifiers = new Map(
            Object.entries({
                ...builtinModifiers,
                .../** @type {Record<string, ModifierFn>} */ (opts.modifiers),
            }),
        );
        this.#directives = new Map(
            Object.entries({
                ...builtinDirectives,
                .../** @type {Record<string, DirectiveFn>} */ (opts.directives),
            }),
        );
        this.#loadFile = opts.loadFile === undefined ? defaultFileLoader : opts.loadFile;
        this.#env = opts.env ?? {};
        this.#state = opts.state ?? {};
        this.#documents = new Map();
    }

    /**
     * Evaluates a document parsed from source. Each call starts from an empty scope.
     *
     * @template {object} [T=ResolvedObject]
     * @param {DocumentNode} document
     * @returns {Promise<T>}
     */
    async evaluate(document) {
        const evaluator = new Evaluator({}, this);
        evaluator.#filename = this.#filename ?? document.filename;
        evaluator.#chain = evaluator.#filename === undefined ? [] : [evaluator.#filename];
        /** @type {T} */
        const result = evaluator.#finish(await evaluator.#evaluateDocument(document));
        this.exports = evaluator.exports;
        return result;
    }

    /**
     * Loads, parses and evaluates a file through the configured file loader.
     *
     * @template {object} [T=ResolvedObject]
     * @param {string | URL} specifier
     * @returns {Promise<T>}
     */
    async load(specifier) {
        return this.#finish(await this.#evaluateFile(String(specifier)));
    }

    /**
     * Loads and parses a bconf file, then returns its evaluated root and exports.
     *
     * @param {string} specifier
     * @returns {Promise<FileEvaluation>}
     */
    async evaluateFile(specifier) {
        const { block, exports } = await this.#evaluateFile(specifier);
        // A block value always becomes a block node.
        const root = /** @type {BlockLiteralNode} */ (toNode(block, 0));
        return { root, exports: plainExports(exports) };
    }

    /**
     * @template {object} T
     * @param {ImportedFile} file
     * @returns {T}
     */
    #finish({ block, exports }) {
        try {
            this.exports = plainExports(exports);
            return /** @type {T} */ (/** @type {unknown} */ (toPlain(block)));
        } catch (error) {
            throw this.#attributeError(error);
        }
    }

    /**
     * @param {DocumentNode} document
     * @returns {Promise<ImportedFile>}
     */
    async #evaluateDocument(document) {
        try {
            this.#lines = new LineIndex(document.source);
            await this.#evaluateStatements(document.body, new Scope(this.#root, null));
            return { block: this.#root, exports: this.#exports };
        } catch (error) {
            throw this.#attributeError(error);
        }
    }

    /**
     * @param {string} specifier
     * @param {{ start: number }} [node] Node that loads the file, to locate errors
     * @returns {Promise<ImportedFile>}
     */
    async #evaluateFile(specifier, node) {
        const from = this.#filename;
        const loc = () => node && this.#at(node);

        if (this.#loadFile === null) {
            throw new BconfError(
                "eval.no-file-loader",
                { specifier },
                { loc: loc(), filename: from },
            );
        }

        let file;
        let source;
        try {
            file = await this.#loadFile(specifier, from);
            source = typeof file.source === "string" ? file.source : decoder.decode(file.source);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new BconfError(
                "eval.file-load-failed",
                { specifier, from, message },
                { loc: loc(), filename: from, cause: error },
            );
        }

        const chain = [...this.#chain, file.id];
        if (this.#chain.includes(file.id)) {
            throw new BconfError("eval.circular-file", { chain }, { filename: file.id });
        }

        let document = this.#documents.get(file.id);
        if (document?.source !== source) {
            document = new Parser(source, { filename: file.id }).parseDocument();
            this.#documents.set(file.id, document);
        }

        const evaluator = new Evaluator({ filename: file.id }, this);
        evaluator.#chain = chain;
        return evaluator.#evaluateDocument(document);
    }

    /**
     * Location of a node, built only when an error needs it.
     *
     * @param {{ start: number }} node
     * @returns {SourceLocation}
     */
    #at(node) {
        return this.#lines.locationAt(this.#callStart ?? node.start);
    }

    /**
     * Adds the current file to errors that only carry a location, and normalizes non-bconf throws
     * coming from user-provided modifiers/directives/loaders.
     *
     * @param {unknown} error
     * @returns {BconfError}
     */
    #attributeError(error) {
        if (isBconfError(error)) {
            return attachFilename(error, this.#filename);
        }

        if (isStackOverflow(error)) {
            return new BconfError("eval.too-deep", {}, { filename: this.#filename, cause: error });
        }

        return new BconfError(
            "eval.internal",
            { message: error instanceof Error ? error.message : String(error) },
            { filename: this.#filename, cause: error },
        );
    }

    /**
     * @param {Statement[]} statements
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateStatements(statements, scope) {
        const { block } = scope;

        for (const statement of statements) {
            switch (statement.type) {
                case "keyValue": {
                    let path = this.#resolvePath(statement.path.segments, scope);
                    if (path instanceof Promise) {
                        path = await path;
                    }

                    if (statement.op === "?=" && findValue(block, path) !== undefined) {
                        break;
                    }

                    const { op, value: node } = statement;
                    if (
                        (node?.type === "block" || node?.type === "array") &&
                        op !== "<<" &&
                        !path.some((segment) => segment.type === "variableKey")
                    ) {
                        await this.#evaluateContainer(node, scope, path);
                        break;
                    }

                    let value = node === null ? true : this.#evaluate(node, scope);
                    if (value instanceof Promise) {
                        value = await value;
                    }

                    this.#assign(block, path, op, value);
                    break;
                }
                case "spread": {
                    const value = await this.#evaluate(statement.source, scope);
                    if (!(value instanceof BlockValue)) {
                        throw this.#typeMismatch(
                            statement.source,
                            "Spread source",
                            "a block",
                            value,
                        );
                    }

                    for (const [name, entry] of freeze(value).entries) {
                        block.entries.set(name, entry);
                    }
                    break;
                }
                case "directive":
                    await this.#evaluateDirectiveStatement(statement, scope);
                    break;
                case "badStatement":
                    throw new BconfError("eval.invalid-syntax", {}, { loc: this.#at(statement) });
            }
        }
    }

    /**
     * Writes a value through a key path. Missing containers are created on the way, and frozen ones
     * are replaced by a copy.
     *
     * @param {BlockValue} block Block the statement is in
     * @param {PathSegment[]} path
     * @param {AssignmentOperator | null} op
     * @param {Value} value
     * @returns {void}
     */
    #assign(block, path, op, value) {
        /** @type {Value} */
        let container = block;

        for (const [position, segment] of path.entries()) {
            const next = path[position + 1];
            let stored;

            if (segment.type === "indexKey" && container instanceof ArrayValue) {
                const { items } = container;
                const index = segment.index < 0 ? items.length + segment.index : segment.index;

                if (index < 0) {
                    /** @type {Value[]} */
                    const padding = Array.from({ length: -index }, () => null);
                    container.items = padding.concat(items);
                }
                while (items.length < index) {
                    items.push(null);
                }

                const slot = Math.max(index, 0);
                stored = storedValue(container.items[slot], next, op, value);
                container.items[slot] = stored;
            } else if (segment.type === "variableKey" && container instanceof BlockValue) {
                const { name } = segment;
                const existing = container.variables?.get(name);

                // Only the block a statement is in declares variables.
                if (existing === undefined && position > 0) {
                    throw this.#undefinedVariable(segment);
                }
                if (existing !== undefined && name.startsWith("$$")) {
                    throw new BconfError(
                        "eval.constant-assignment",
                        { name },
                        { loc: this.#at(segment) },
                    );
                }

                stored = storedValue(existing, next, op, value);
                container.variables ??= new Map();
                container.variables.set(name, stored);
            } else if (segment.type === "identifier" && container instanceof BlockValue) {
                stored = storedValue(container.entries.get(segment.name), next, op, value);
                container.entries.set(segment.name, stored);
            } else {
                throw new BconfError(
                    "eval.invalid-node",
                    { detail: "a key path cannot start with an index" },
                    { loc: this.#at(segment) },
                );
            }

            container = stored;
        }
    }

    /**
     * Evaluates an expression. The result is only a promise if something in it can wait, because a
     * promise for every value would make evaluation several times slower.
     *
     * @param {Expression} node
     * @param {Scope} scope
     * @returns {MaybePromise<Value>}
     */
    #evaluate(node, scope) {
        switch (node.type) {
            case "string":
                return this.#evaluateString(node, scope);
            case "float":
                return new FloatValue(node.value);
            case "int":
            case "boolean":
                return node.value;
            case "null":
                return null;
            case "array":
            case "block":
                return this.#evaluateContainer(node, scope);
            case "variable":
                return this.#evaluateVariable(node, scope);
            case "modifier":
                return this.#evaluateModifier(node, scope);
            case "resolver":
                return this.#evaluateResolver(node, scope);
            case "directive":
                return this.#evaluateDirectiveValue(node, scope);
            case "badExpression":
                throw new BconfError("eval.invalid-syntax", {}, { loc: this.#at(node) });
            default:
                throw this.#unsupportedType("unsupported type", node);
        }
    }

    /**
     * @param {ArrayLiteralNode | BlockLiteralNode} node
     * @param {Scope} scope
     * @param {PathSegment[]} [path] Where to store the container before it is filled in, so that
     *   `ref()` can read the part that is done
     * @returns {Promise<ArrayValue | BlockValue>}
     */
    async #evaluateContainer(node, scope, path) {
        const container = node.type === "array" ? new ArrayValue() : new BlockValue();
        container.filling = true;

        if (path !== undefined) {
            this.#assign(scope.block, path, "=", container);
        }

        if (node.type === "array" && container instanceof ArrayValue) {
            await this.#evaluateList(node.values, scope, container.items);
        } else if (node.type === "block" && container instanceof BlockValue) {
            await this.#evaluateStatements(node.body, new Scope(container, scope));
        }

        container.filling = false;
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
    async #evaluateList(nodes, scope, values = []) {
        for (const node of nodes) {
            let value = this.#evaluate(node.type === "spread" ? node.source : node, scope);
            if (value instanceof Promise) {
                value = await value;
            }

            if (node.type !== "spread") {
                values.push(value);
                continue;
            }

            if (!(value instanceof ArrayValue)) {
                throw this.#typeMismatch(node.source, "Spread source", "an array", value);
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
     * @returns {MaybePromise<string>}
     */
    #evaluateString(node, scope) {
        let text = "";

        for (const chunk of node.chunks) {
            if (chunk.type === "textChunk") {
                text += chunk.text;
            } else if (chunk.type === "escapeSequenceChunk") {
                text += chunk.value;
            } else {
                return this.#evaluateTemplate(node, scope);
            }
        }

        return text;
    }

    /**
     * Evaluates a string with embedded values.
     *
     * @param {StringLiteralNode} node
     * @param {Scope} scope
     * @returns {Promise<string>}
     */
    async #evaluateTemplate(node, scope) {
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
                    let value = this.#evaluate(chunk.value, scope);
                    if (value instanceof Promise) {
                        value = await value;
                    }

                    const embedded = primitiveToString(value);
                    if (embedded === undefined) {
                        throw this.#typeMismatch(
                            chunk,
                            "Embedded value",
                            "a primitive value",
                            value,
                        );
                    }

                    text += embedded;
                    break;
                }
                case "badExpression":
                    throw new BconfError("eval.invalid-syntax", {}, { loc: this.#at(chunk) });
            }
        }

        return text;
    }

    /**
     * Evaluates the quoted keys in a path.
     *
     * @param {KeyComponent[]} segments
     * @param {Scope} scope
     * @returns {MaybePromise<PathSegment[]>}
     */
    #resolvePath(segments, scope) {
        return segments.length > 0 && segments.every(isPathSegment)
            ? segments
            : this.#resolveQuotedKeys(segments, scope);
    }

    /**
     * @param {KeyComponent[]} segments
     * @param {Scope} scope
     * @returns {Promise<PathSegment[]>}
     */
    async #resolveQuotedKeys(segments, scope) {
        if (segments.length === 0) {
            throw new BconfError("eval.invalid-node", { detail: "empty key path" });
        }

        /** @type {PathSegment[]} */
        const path = [];

        for (const segment of segments) {
            if (isPathSegment(segment)) {
                path.push(segment);
                continue;
            }

            if (segment.type === "badExpression") {
                throw new BconfError("eval.invalid-syntax", {}, { loc: this.#at(segment) });
            }

            if (segment.type !== "string") {
                throw this.#unsupportedType("invalid key component of type", segment);
            }

            const name = await this.#evaluateString(segment, scope);
            if (name === "") {
                throw new BconfError("eval.empty-key", {}, { loc: this.#at(segment) });
            }

            path.push(createIdentifierNode(name, segment.start));
        }

        return path;
    }

    /**
     * @param {VariablePathNode} node
     * @param {Scope} scope
     * @returns {MaybePromise<Value>}
     */
    #evaluateVariable(node, scope) {
        const path = this.#resolvePath(node.segments, scope);

        return path instanceof Promise
            ? path.then((resolved) => this.#readVariable(node, resolved, scope))
            : this.#readVariable(node, path, scope);
    }

    /**
     * @param {VariablePathNode} node
     * @param {PathSegment[]} path
     * @param {Scope} scope
     * @returns {Value}
     */
    #readVariable(node, path, scope) {
        const first = path[0];
        if (first?.type !== "variableKey") {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "invalid variable path" },
                { loc: this.#at(node) },
            );
        }

        let value = scope.get(first.name);
        if (value === undefined) {
            throw this.#undefinedVariable(first);
        }

        for (const segment of path.slice(1)) {
            const next = readSegment(value, segment);
            if (next === undefined) {
                throw this.#missingSegment(value, segment);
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
     * @returns {BconfError}
     */
    #missingSegment(value, segment) {
        if (segment.type === "indexKey") {
            const { index } = segment;
            return value instanceof ArrayValue
                ? new BconfError(
                      "eval.index-out-of-bounds",
                      { index, length: value.items.length },
                      { loc: this.#at(segment) },
                  )
                : this.#typeMismatch(segment, `Value indexed with \`${index}\``, "an array", value);
        }

        const { name } = segment;
        if (!(value instanceof BlockValue)) {
            return this.#typeMismatch(segment, `Value accessed with \`${name}\``, "a block", value);
        }

        return segment.type === "variableKey"
            ? this.#undefinedVariable(segment)
            : new BconfError("eval.undefined-key", { path: name }, { loc: this.#at(segment) });
    }

    /**
     * @param {ModifierNode} node
     * @param {Scope} scope
     * @returns {Promise<Value>}
     */
    async #evaluateModifier(node, scope) {
        const modifier = this.#modifiers.get(node.name);
        if (modifier === undefined) {
            throw new BconfError(
                "eval.unknown-modifier",
                { name: node.name },
                { loc: this.#at(node) },
            );
        }

        const args = await this.#evaluateList(node.args, scope);

        if (isBuiltin(modifier)) {
            return /** @type {BuiltinModifierFn} */ (modifier)(
                args,
                this.#builtinContext(node, scope),
            );
        }

        const result = await this.#callCustom("modifier", node, () =>
            /** @type {ModifierFn} */ (modifier)(
                args.map(toPlain),
                this.#modifierContext(node, args),
            ),
        );

        return fromPlain(result, (actual) =>
            this.#invalidResult("modifier", node, "a plain value", actual),
        );
    }

    /**
     * @param {ResolverNode} node
     * @param {Scope} scope
     * @returns {Promise<Value>}
     */
    async #evaluateResolver(node, scope) {
        for (const { condition, value } of node.branches) {
            if (condition !== undefined) {
                const matches = await this.#evaluate(condition, scope);
                if (typeof matches !== "boolean") {
                    throw this.#typeMismatch(condition, "Resolver condition", "a boolean", matches);
                }

                if (!matches) {
                    continue;
                }
            }

            return this.#evaluate(value, scope);
        }

        throw new BconfError("eval.resolver-no-match", {}, { loc: this.#at(node) });
    }

    /**
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {Promise<Value>}
     */
    async #evaluateDirectiveValue(node, scope) {
        const result = await this.#callDirective(node, scope);

        if (result === undefined) {
            return null;
        }

        if (result instanceof BlockValue) {
            return result;
        }

        if (result.type === "doc") {
            const block = new BlockValue();
            await this.#evaluateReturnedDocument(result, node, new Scope(block, scope));
            return block;
        }

        return this.#evaluate(result, scope);
    }

    /**
     * Evaluates a document that a custom directive returned. One with a filename reports errors and
     * resolves imports as that file. The offsets of one without a filename mean nothing to the
     * reader, so its errors point at the call.
     *
     * @param {DocumentNode} document
     * @param {DirectiveNode} call
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateReturnedDocument({ body, source, filename }, call, scope) {
        const evaluator = new Evaluator({}, this);
        evaluator.#filename = filename ?? this.#filename;
        evaluator.#root = this.#root;
        evaluator.#exports = this.#exports;

        if (filename === undefined) {
            evaluator.#chain = this.#chain;
            evaluator.#lines = this.#lines;
            evaluator.#callStart = this.#callStart ?? call.start;
        } else {
            evaluator.#chain = [...this.#chain, filename];
            evaluator.#lines = new LineIndex(source);
        }

        try {
            await evaluator.#evaluateStatements(body, scope);
        } catch (error) {
            throw evaluator.#attributeError(error);
        }
    }

    /**
     * Merges the block a directive returned into the block it is called in.
     *
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateDirectiveStatement(node, scope) {
        const result = await this.#callDirective(node, scope);

        if (result === undefined) {
            return;
        }

        if (!(result instanceof BlockValue)) {
            if (result.type === "doc") {
                return this.#evaluateReturnedDocument(result, node, scope);
            }

            if (result.type !== "block") {
                throw this.#invalidResult("directive", node, "a block or nothing", result.type);
            }

            return this.#evaluateStatements(result.body, scope);
        }

        const { block } = scope;
        for (const [name, value] of result.entries) {
            block.entries.set(name, value);
        }

        for (const [name, value] of result.variables ?? []) {
            this.#assign(block, [createVariableKeyComponent(name, false, node.start)], "=", value);
        }
    }

    /**
     * Calls a directive. Built-in ones return a value. Custom ones return nothing, a literal node,
     * or a document, which counts as a block. A node is returned unevaluated, so its dynamic parts
     * are resolved in the scope of the call.
     *
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {Promise<BlockValue | EvaluatedValue | DocumentNode | undefined>}
     */
    async #callDirective(node, scope) {
        const name = node.name.startsWith("@") ? node.name.slice(1) : node.name;
        const directive = this.#directives.get(name);
        if (directive === undefined) {
            throw new BconfError(
                "eval.unknown-directive",
                { name: node.name },
                { loc: this.#at(node) },
            );
        }

        if (isBuiltin(directive)) {
            return /** @type {BuiltinDirectiveFn} */ (directive)(
                node.args,
                this.#builtinContext(node, scope),
            );
        }

        // Custom directives are plain JavaScript, so they can return anything.
        const returned = /** @type {Statement | Expression | DocumentNode | null | undefined} */ (
            await this.#callCustom("directive", node, () =>
                /** @type {DirectiveFn} */ (directive)(
                    node.args,
                    this.#directiveContext(node, scope),
                ),
            )
        );

        switch (returned?.type) {
            case "string":
            case "int":
            case "float":
            case "boolean":
            case "null":
            case "array":
            case "block":
            case "doc":
                return returned;
            default:
                if (returned === undefined) {
                    return undefined;
                }

                throw this.#invalidResult(
                    "directive",
                    node,
                    "a primitive, block, array, document, or nothing",
                    typeof returned?.type === "string" ? returned.type : describeNode(returned),
                );
        }
    }

    /**
     * Calls a custom function. Anything it throws that is not a bconf error, such as the one from
     * `ctx.fail`, is reported at the call.
     *
     * @template T
     * @param {"modifier" | "directive"} kind
     * @param {ModifierNode | DirectiveNode} node
     * @param {() => MaybePromise<T>} call
     * @returns {Promise<T>}
     */
    async #callCustom(kind, node, call) {
        try {
            return await call();
        } catch (error) {
            if (isBconfError(error)) {
                throw error;
            }

            const message = error instanceof Error ? error.message : String(error);
            throw new BconfError(
                "eval.function-threw",
                { kind, name: node.name, message },
                { loc: this.#at(node), cause: error },
            );
        }
    }

    /**
     * Context members shared by custom modifiers and directives, except for `loc`. That one is a
     * getter, so calls that never read it compute no location, and copying it would run it.
     *
     * @param {ModifierNode | DirectiveNode} node
     * @returns {Omit<FunctionContext, "loc">}
     */
    #functionContext(node) {
        return {
            env: this.#env,
            state: this.#state,
            filename: this.#filename,
            fail: (message, opts) => {
                throw new BconfError("eval.custom", { message }, { loc: this.#at(node), ...opts });
            },
            lookup: async (path) => {
                const value = await this.#lookup(path, node);
                return value === undefined ? undefined : toPlain(value);
            },
        };
    }

    /**
     * @param {ModifierNode} node
     * @param {Value[]} args
     * @returns {ModifierContext}
     */
    #modifierContext(node, args) {
        const at = () => this.#at(node);
        /** @type {EvaluatedValue[] | undefined} */
        let nodes;

        return {
            get loc() {
                return at();
            },
            ...this.#functionContext(node),
            get args() {
                return (nodes ??= args.map((value) => toNode(value, node.start)));
            },
        };
    }

    /**
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {DirectiveContext}
     */
    #directiveContext(node, scope) {
        const at = () => this.#at(node);

        return {
            get loc() {
                return at();
            },
            ...this.#functionContext(node),
            evaluate: async (expression) =>
                toNode(await this.#evaluate(expression, scope), node.start),
            resolve: async (expression) => toPlain(await this.#evaluate(expression, scope)),
            toNode: (value) =>
                toNode(
                    fromPlain(value, (actual) =>
                        this.#invalidResult("directive", node, "a plain value", actual),
                    ),
                    node.start,
                ),
        };
    }

    /**
     * @param {ModifierNode | DirectiveNode} node
     * @param {Scope} scope
     * @returns {BuiltinContext}
     */
    #builtinContext(node, scope) {
        const at = () => this.#at(node);

        return {
            get loc() {
                return at();
            },
            env: this.#env,
            evaluate: (expression) => this.#evaluate(expression, scope),
            evaluateFile: (specifier) => this.#evaluateFile(specifier, node),
            exportVariables: (block) => this.#exportVariables(block, scope, node),
            lookup: (path) => this.#lookup(path, node, node.args[0]),
        };
    }

    /**
     * Evaluates an `@export` block. A standalone `$name` exports the variable visible where
     * `@export` is called; an assignment declares a variable that only this block can see, so it
     * never changes or conflicts with one in the calling scope.
     *
     * @param {BlockLiteralNode} node
     * @param {Scope} scope
     * @param {{ start: number }} call The `@export` call
     * @returns {Promise<void>}
     */
    async #exportVariables(node, scope, call) {
        /**
         * @param {{ start: number }} at
         * @param {string} detail
         * @returns {BconfError}
         */
        const invalid = (at, detail) =>
            new BconfError(
                "eval.invalid-argument",
                { name: "@export", detail },
                { loc: this.#at(at) },
            );

        const exportScope = new Scope(new BlockValue(), scope);

        for (const statement of node.body) {
            if (statement.type !== "keyValue") {
                throw invalid(call, "only variables can be exported");
            }

            const { segments } = statement.path;
            const first = segments[0];
            if (first?.type !== "variableKey") {
                throw invalid(statement, "only variables can be exported");
            }

            if (statement.value !== null) {
                await this.#evaluateStatements([statement], exportScope);
            } else if (segments.length > 1) {
                throw invalid(statement, "a standalone export must be a single variable");
            }

            const { name } = first;
            const value = (statement.value === null ? scope : exportScope).get(name);
            if (value === undefined) {
                throw this.#undefinedVariable(first);
            }

            if (name.startsWith("$$") && this.#exports.has(name)) {
                throw new BconfError(
                    "eval.constant-assignment",
                    { name },
                    { loc: this.#at(first) },
                );
            }

            this.#exports.set(name, freeze(value));
        }
    }

    /**
     * Finds a key path from the document root. Returns `undefined` when it does not exist.
     *
     * @param {string} source
     * @param {{ start: number }} call Where to report an invalid path
     * @param {Expression | SpreadNode | IdentifierNode} [written] Argument the path came from. If
     *   it is a string literal, the error points at the invalid character in it.
     * @returns {Promise<Value | undefined>}
     */
    async #lookup(source, call, written) {
        /**
         * Finds where an error is in the document. Its own position is relative to the path.
         *
         * @param {unknown} error
         * @returns {SourceLocation}
         */
        const locate = (error) => {
            const offset =
                written?.type === "string" && isBconfError(error) && error.loc !== undefined
                    ? sourceOffset(written, error.loc.offset)
                    : undefined;
            return this.#at({ start: offset ?? call.start });
        };

        let segments;
        try {
            ({ segments } = parseKeyPath(source));
        } catch (error) {
            const detail = isBconfError(error) ? error.reason : String(error);
            throw new BconfError(
                "eval.invalid-key-path",
                { path: source, detail },
                { loc: locate(error), cause: error },
            );
        }

        let path;
        try {
            path = await this.#resolvePath(segments, new Scope(this.#root, null));
        } catch (error) {
            // Evaluating an embedded value failed. An error from another file is already right.
            if (!isBconfError(error) || (error.filename ?? this.#filename) !== this.#filename) {
                throw error;
            }

            const { code, params, filename, related, cause } = error;
            const loc = locate(error);
            throw new BconfError(code, params, { loc, filename, related, cause });
        }

        return findValue(this.#root, path);
    }

    /**
     * @param {{ start: number }} node
     * @param {string} subject
     * @param {string} expected
     * @param {Value} actual
     * @returns {BconfError}
     */
    #typeMismatch(node, subject, expected, actual) {
        return new BconfError(
            "eval.type-mismatch",
            { subject, expected, actual: describeValue(actual) },
            { loc: this.#at(node) },
        );
    }

    /**
     * @param {VariableKeyComponent} segment
     * @returns {BconfError}
     */
    #undefinedVariable(segment) {
        return new BconfError(
            "eval.undefined-variable",
            { name: segment.name },
            { loc: this.#at(segment) },
        );
    }

    /**
     * @param {"modifier" | "directive"} kind
     * @param {ModifierNode | DirectiveNode} node
     * @param {string} expected
     * @param {string} actual
     * @returns {BconfError}
     */
    #invalidResult(kind, node, expected, actual) {
        return new BconfError(
            "eval.invalid-result",
            { kind, name: node.name, expected, actual },
            { loc: this.#at(node) },
        );
    }

    /**
     * Only reachable with nodes built by hand, such as the result of a custom directive.
     *
     * @param {string} problem
     * @param {{ type?: string; start: number }} node
     * @returns {BconfError}
     */
    #unsupportedType(problem, node) {
        return new BconfError(
            "eval.invalid-node",
            { detail: `${problem} ${quoteLiteral(node.type)}` },
            { loc: this.#at(node) },
        );
    }
}

/**
 * @param {ReadonlyMap<string, Value>} exports
 * @returns {ReadonlyMap<string, ResolvedValue>}
 */
function plainExports(exports) {
    return new Map(Array.from(exports, ([name, value]) => [name, toPlain(value)]));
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
 * What an assignment stores for one segment of its path: the value at the last one, and a container
 * for the next segment before that. Appending stores an array at the last segment.
 *
 * @param {Value | undefined} existing
 * @param {PathSegment | undefined} next
 * @param {AssignmentOperator | null} op
 * @param {Value} value
 * @returns {Value}
 */
function storedValue(existing, next, op, value) {
    if (next === undefined && op !== "<<") {
        return value;
    }

    if (next === undefined || next.type === "indexKey") {
        const array = existing instanceof ArrayValue ? own(existing) : new ArrayValue([]);
        if (next === undefined) {
            array.items.push(value);
        }
        return array;
    }

    return existing instanceof BlockValue ? own(existing) : new BlockValue();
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
