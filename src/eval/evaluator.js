/* oxlint-disable no-await-in-loop -- evaluation is intentionally sequential to preserve document order */
/**
 * @import {
 *   ArrayLiteralNode,
 *   AssignmentOperator,
 *   BlockLiteralNode,
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   KeyComponent,
 *   KeyPathNode,
 *   KeyValueNode,
 *   ModifierNode,
 *   ResolverNode,
 *   SpreadNode,
 *   Statement,
 *   StringLiteralNode,
 *   VariableKeyComponent,
 *   VariablePathNode
 * } from "../ast/index.d.ts"
 * @import {
 *   RelatedInformation,
 *   SourceLocation
 * } from "../diagnostics/index.d.ts"
 * @import {
 *   BuiltinContext,
 *   BuiltinDirectiveFn,
 *   BuiltinModifierFn
 * } from "./internal.d.ts"
 * @import {
 *   DirectiveFn,
 *   DirectiveResult,
 *   EvaluatedValue,
 *   EvaluatorOpts,
 *   ExportedVariable,
 *   FileEvaluation,
 *   FileLoader,
 *   FunctionContext,
 *   LoadedFile,
 *   ModifierFn,
 *   ResolvedObject,
 *   ResolvedValue
 * } from "./types.d.ts"
 */

import { Parser, parseKeyPath } from "../parser/parser.js";
import {
    createArrayLiteralNode,
    createBlockLiteralNode,
    createBooleanLiteralNode,
    createIdentifierNode,
    createKeyPathNode,
    createKeyValueNode,
    createNullLiteralNode,
    createStringLiteralNode,
    createTextChunk,
} from "../ast/builders.js";
import { builtinDirectives, builtinModifiers, isBuiltin } from "./builtins.js";
import { defaultFileLoader } from "#default-loader";
import { BconfError, attachFilename } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { describeValue, quoteLiteral } from "../diagnostics/utils.js";
import { isResolvedString, keyComponentName, primitiveToString, stringValue } from "./utils.js";
import { toEvaluatedValue, toResolvedValue, unsupportedNode } from "./values.js";

/**
 * @typedef {object} Assignment
 * @property {KeyComponent[]} segments Path being assigned
 * @property {number} segmentIndex Index of the current path segment
 * @property {AssignmentOperator} op Assignment operator
 * @property {EvaluatedValue} value Evaluated assignment value
 * @property {Scope} scope Scope used for key name evaluation
 * @property {number} start Statement start offset
 */

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class Scope {
    /** @type {Scope | null} */ parent;
    /** @type {Map<string, ExportedVariable>} */ variables = new Map();

    /** @param {Scope | null} [parent] */
    constructor(parent = null) {
        this.parent = parent;
    }

    /**
     * @param {string} name
     * @returns {ExportedVariable | undefined}
     */
    get(name) {
        const own = this.variables.get(name);
        if (own !== undefined) {
            return own;
        }

        return this.parent?.get(name);
    }

    /**
     * @param {string} name
     * @param {EvaluatedValue} value
     * @param {boolean} isConstant
     */
    set(name, value, isConstant) {
        this.variables.set(name, { value, isConstant });
    }
}

/** @returns {BlockLiteralNode} */
function createRootBlock() {
    return createBlockLiteralNode([], 0);
}

/**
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

class EvaluationRuntime {
    /** @type {Record<string, ModifierFn | BuiltinModifierFn>} */ #modifiers;
    /** @type {Record<string, DirectiveFn | BuiltinDirectiveFn>} */ #directives;
    /** @type {FileLoader | null} */ #loadFile;
    /** @type {Record<string, string | undefined>} */ #env;
    /** @type {Record<string, unknown>} */ #state;
    /** @type {WeakMap<BlockLiteralNode, Scope>} */ #blockScopes = new WeakMap();
    /** @type {Map<string, DocumentNode>} */ #documentCache = new Map();
    /** @type {WeakSet<object>} */ #sealed = new WeakSet();
    /** @type {Map<DocumentNode, FileEvaluation>} */ #fileEvaluations = new Map();

    /** @param {EvaluatorOpts} [opts] */
    constructor(opts = {}) {
        this.#modifiers = {
            ...builtinModifiers,
            .../** @type {Record<string, ModifierFn>} */ (opts.modifiers),
        };
        this.#directives = {
            ...builtinDirectives,
            .../** @type {Record<string, DirectiveFn>} */ (opts.directives),
        };
        this.#loadFile = opts.loadFile === undefined ? defaultFileLoader : opts.loadFile;
        this.#env = opts.env ?? {};
        this.#state = opts.state ?? {};
    }

    /** @returns {Record<string, string | undefined>} */
    get env() {
        return this.#env;
    }

    /** @returns {Record<string, unknown>} */
    get state() {
        return this.#state;
    }

    /**
     * @param {string} name
     * @returns {ModifierFn | BuiltinModifierFn | undefined}
     */
    getModifier(name) {
        // Inherited names such as `toString` are not modifiers.
        return Object.hasOwn(this.#modifiers, name) ? this.#modifiers[name] : undefined;
    }

    /**
     * @param {string} name
     * @returns {DirectiveFn | BuiltinDirectiveFn | undefined}
     */
    getDirective(name) {
        return Object.hasOwn(this.#directives, name) ? this.#directives[name] : undefined;
    }

    /**
     * @param {BlockLiteralNode} block
     * @param {Scope} scope
     */
    setBlockScope(block, scope) {
        this.#blockScopes.set(block, scope);
    }

    /**
     * @param {BlockLiteralNode} block
     * @returns {Scope | undefined}
     */
    getBlockScope(block) {
        return this.#blockScopes.get(block);
    }

    /** @param {BlockLiteralNode} block */
    clearBlockScope(block) {
        this.#blockScopes.delete(block);
    }

    /**
     * @param {object} value
     * @returns {boolean}
     */
    isSealed(value) {
        return this.#sealed.has(value);
    }

    /**
     * Marks every container reachable from `root` as finished, so importers share it instead of
     * evaluating it again. Their block scopes go away, which hides private variables.
     *
     * @param {BlockLiteralNode} root
     */
    seal(root) {
        /** @type {EvaluatedValue[]} */
        const pending = [];

        for (const statement of root.body) {
            if (statement.type === "keyValue") {
                pending.push(/** @type {EvaluatedValue} */ (statement.value));
            }
        }

        while (pending.length > 0) {
            const value = /** @type {EvaluatedValue} */ (pending.pop());
            if (value.type !== "block" && value.type !== "array") {
                continue;
            }

            if (this.#sealed.has(value)) {
                continue;
            }

            this.#sealed.add(value);

            if (value.type === "block") {
                this.clearBlockScope(value);

                for (const statement of value.body) {
                    if (statement.type === "keyValue") {
                        pending.push(/** @type {EvaluatedValue} */ (statement.value));
                    }
                }

                continue;
            }

            for (const item of value.values) {
                pending.push(/** @type {EvaluatedValue} */ (item));
            }
        }
    }

    /** Drops completed file evaluations so the next top-level call starts fresh. */
    resetFileEvaluations() {
        this.#fileEvaluations.clear();
    }

    /**
     * @param {DocumentNode} document
     * @returns {FileEvaluation | undefined}
     */
    getFileEvaluation(document) {
        return this.#fileEvaluations.get(document);
    }

    /**
     * @param {DocumentNode} document
     * @param {FileEvaluation} evaluation
     */
    setFileEvaluation(document, evaluation) {
        this.#fileEvaluations.set(document, evaluation);
    }

    /**
     * @param {string} specifier
     * @param {string | undefined} from
     * @param {() => SourceLocation} [locate]
     * @returns {Promise<{ file: LoadedFile; document: DocumentNode }>}
     */
    async loadAndParse(specifier, from, locate) {
        if (this.#loadFile === null) {
            throw new BconfError(
                "eval.no-file-loader",
                { specifier },
                { loc: locate?.(), filename: from },
            );
        }

        let file;
        let source;
        try {
            file = await this.#loadFile(specifier, from);
            source = typeof file.source === "string" ? file.source : decoder.decode(file.source);
        } catch (error) {
            throw new BconfError(
                "eval.file-load-failed",
                {
                    specifier,
                    from,
                    message: error instanceof Error ? error.message : String(error),
                },
                { loc: locate?.(), filename: from, cause: error },
            );
        }

        const cached = this.#documentCache.get(file.id);

        if (cached !== undefined && cached.source === source) {
            return { file, document: cached };
        }

        const document = new Parser(source, { filename: file.id }).parseDocument();
        this.#documentCache.set(file.id, document);
        return { file, document };
    }
}

export class Evaluator {
    /** @type {EvaluationRuntime} */ #runtime;
    /** @type {string | undefined} */ #filename;
    /** @type {string | undefined} */ #optionFilename;
    /** @type {readonly string[]} */ #chain;
    /** @type {BlockLiteralNode} */ #root = createRootBlock();
    /** @type {Scope} */ #scope = new Scope();
    /** @type {Map<string, ExportedVariable>} */ #exports = new Map();
    /** @type {LineIndex} */ #lines = new LineIndex("");

    /**
     * @param {EvaluatorOpts} [opts]
     * @param {EvaluationRuntime} [runtime] Runtime shared with the importing evaluator
     * @param {readonly string[]} [chain] File ids being evaluated above this evaluator
     */
    constructor(opts = {}, runtime = new EvaluationRuntime(opts), chain = []) {
        this.#runtime = runtime;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
        this.#optionFilename = this.#filename;
        this.#chain = chain;
        this.#runtime.setBlockScope(this.#root, this.#scope);
    }

    /** @returns {ReadonlyMap<string, ExportedVariable>} */
    get exports() {
        return this.#exports;
    }

    /**
     * Location of a node, built only when an error needs it.
     *
     * @param {{ start: number }} node
     * @returns {SourceLocation}
     */
    #at(node) {
        return this.#lines.locationAt(node.start);
    }

    /** Discards the root block, scope and exports so the next evaluation starts clean. */
    #reset() {
        this.#root = createRootBlock();
        this.#scope = new Scope();
        this.#exports = new Map();
        this.#runtime.setBlockScope(this.#root, this.#scope);
    }

    /**
     * Evaluates a document parsed from source. Each call starts from an empty scope.
     *
     * @template {object} [T=ResolvedObject]
     * @param {DocumentNode} document
     * @returns {Promise<T>}
     */
    async evaluate(document) {
        this.#reset();
        this.#runtime.resetFileEvaluations();
        this.#filename = this.#optionFilename ?? document.filename;

        try {
            const root = await this.#evaluateDocument(document);
            return /** @type {T} */ (/** @type {unknown} */ (toResolvedValue(root)));
        } catch (error) {
            throw this.#attributeError(error);
        }
    }

    /**
     * Loads, parses and evaluates a file through the configured file loader.
     *
     * @template {object} [T=ResolvedObject]
     * @param {string | URL} specifier
     * @returns {Promise<T>}
     */
    async load(specifier) {
        this.#filename = this.#optionFilename;
        this.#runtime.resetFileEvaluations();
        const { root, exports } = await this.evaluateFile(String(specifier));
        this.#exports = new Map(exports);

        try {
            return /** @type {T} */ (/** @type {unknown} */ (toResolvedValue(root)));
        } catch (error) {
            throw this.#attributeError(error);
        }
    }

    /**
     * @param {DocumentNode} document
     * @returns {Promise<BlockLiteralNode>}
     */
    async #evaluateDocument(document) {
        try {
            this.#lines = new LineIndex(document.source);
            await this.#evaluateStatements(document.body, this.#root, this.#scope);
            return this.#root;
        } catch (error) {
            throw this.#attributeError(error);
        }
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
     * Wraps unexpected throws from user-provided modifiers/directives. Errors that are already
     * bconf errors (for example `ctx.fail`) pass through.
     *
     * @param {"modifier" | "directive"} kind
     * @param {string} name
     * @param {number} start
     * @param {unknown} error
     * @returns {BconfError}
     */
    #wrapThrown(kind, name, start, error) {
        if (isBconfError(error)) {
            return error;
        }

        return new BconfError(
            "eval.function-threw",
            { kind, name, message: error instanceof Error ? error.message : String(error) },
            { loc: this.#lines.locationAt(start), cause: error },
        );
    }

    /**
     * @param {string} specifier
     * @returns {Promise<FileEvaluation>}
     */
    async evaluateFile(specifier) {
        this.#runtime.resetFileEvaluations();
        return this.#evaluateFileIn(this.#chain, specifier);
    }

    /**
     * @param {readonly string[]} chain File ids being evaluated above the loaded file
     * @param {string} specifier
     * @param {() => SourceLocation} [locate]
     * @returns {Promise<FileEvaluation>}
     */
    async #evaluateFileIn(chain, specifier, locate) {
        const { file, document } = await this.#runtime.loadAndParse(
            specifier,
            this.#filename,
            locate,
        );

        if (chain.includes(file.id)) {
            throw new BconfError(
                "eval.circular-file",
                { chain: [...chain, file.id] },
                { filename: file.id },
            );
        }

        const cached = this.#runtime.getFileEvaluation(document);
        if (cached !== undefined) {
            return cached;
        }

        const evaluator = new Evaluator({ filename: file.id }, this.#runtime, chain);
        const root = await evaluator.#evaluateDocument(document);
        this.#runtime.seal(root);

        /** @type {FileEvaluation} */
        const evaluation = { root, exports: evaluator.exports };
        this.#runtime.setFileEvaluation(document, evaluation);
        return evaluation;
    }

    /**
     * @param {Statement[]} statements
     * @param {BlockLiteralNode} output
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateStatements(statements, output, scope) {
        for (const statement of statements) {
            switch (statement.type) {
                case "keyValue":
                    await this.#evaluateKeyValue(statement, output, scope);
                    break;
                case "directive":
                    await this.#evaluateDirectiveStatement(statement, output, scope);
                    break;
                case "spread":
                    await this.#evaluateSpreadStatement(statement, output, scope);
                    break;
                case "badStatement":
                    throw new BconfError("eval.invalid-syntax", {}, { loc: this.#at(statement) });
            }
        }
    }

    /**
     * @param {KeyValueNode} statement
     * @param {BlockLiteralNode} output
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateKeyValue(statement, output, scope) {
        const segments = statement.path.segments;
        const first = segments[0];
        if (first === undefined) {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "empty key path" },
                {
                    loc: this.#at(statement),
                },
            );
        }

        if (await this.#shouldSkipAssignment(statement, output, scope)) {
            return;
        }

        const value =
            statement.value === null
                ? createBooleanLiteralNode(true, statement.start)
                : await this.#evaluateExpression(statement.value, scope);
        /** @type {Assignment} */
        const assignment = {
            segments,
            segmentIndex: 0,
            op: statement.op ?? "=",
            value,
            scope,
            start: statement.start,
        };

        if (first.type === "variableKey") {
            await this.#assignVariable(assignment);
            return;
        }

        await this.#assignInBlock(output, assignment);
    }

    /**
     * Checks whether a `?=` assignment target already exists without evaluating the assigned value.
     * This makes fallback expressions lazy for every path shape.
     *
     * @param {KeyValueNode} statement
     * @param {BlockLiteralNode} output
     * @param {Scope} scope
     * @returns {Promise<boolean>}
     */
    async #shouldSkipAssignment(statement, output, scope) {
        if (statement.op !== "?=") {
            return false;
        }

        const segments = statement.path.segments;
        const first = segments[0];
        if (first === undefined) {
            return false;
        }

        if (first.type === "variableKey") {
            const entry = scope.get(first.name);
            if (entry === undefined) {
                return false;
            }

            return (await this.#findPathValue(entry.value, segments.slice(1), scope)) !== undefined;
        }

        return (await this.#findPathValue(output, segments, scope)) !== undefined;
    }

    /**
     * @param {SpreadNode} statement
     * @param {BlockLiteralNode} output
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateSpreadStatement(statement, output, scope) {
        const value = await this.#evaluateExpression(statement.source, scope);

        if (value.type !== "block") {
            throw new BconfError(
                "eval.type-mismatch",
                { subject: "Spread source", expected: "a block", actual: describeValue(value) },
                { loc: this.#at(statement.source) },
            );
        }

        await this.#mergeBlockValue(value, output, scope);
    }

    /**
     * Merges an already-evaluated block into another block. Evaluated statements are copied as
     * final values, so append (`<<`) and conditional (`?=`) assignments are not applied a second
     * time. Variables are never copied: spreads only contribute key-values.
     *
     * @param {BlockLiteralNode} source
     * @param {BlockLiteralNode} output
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #mergeBlockValue(source, output, scope) {
        for (const statement of source.body) {
            if (statement.type !== "keyValue") {
                continue;
            }

            const first = statement.path.segments[0];
            if (first === undefined || first.type === "variableKey") {
                continue;
            }

            /** @type {Assignment} */
            const assignment = {
                segments: cloneKeySegments(statement.path.segments),
                segmentIndex: 0,
                op: "=",
                value: this.#cloneValue(/** @type {EvaluatedValue} */ (statement.value)),
                scope,
                start: statement.start,
            };

            await this.#assignInBlock(output, assignment);
        }
    }

    /**
     * @param {DirectiveNode} statement
     * @param {BlockLiteralNode} output
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateDirectiveStatement(statement, output, scope) {
        const rawResult = /** @type {unknown} */ (await this.#callDirective(statement, scope));

        if (rawResult === undefined) {
            return;
        }

        if (rawResult === null || typeof rawResult !== "object") {
            throw new BconfError(
                "eval.invalid-result",
                {
                    kind: "directive",
                    name: statement.name,
                    expected: "a statement, block, document, or nothing",
                    actual: describeValue(rawResult),
                },
                { loc: this.#at(statement) },
            );
        }

        const result = /** @type {NonNullable<DirectiveResult>} */ (rawResult);

        if (result.type === "doc") {
            await this.#evaluateStatements(result.body, output, scope);
            return;
        }

        if (result.type === "block") {
            if (this.#runtime.getBlockScope(result) !== undefined) {
                await this.#mergeBlockValue(result, output, scope);
                return;
            }

            await this.#evaluateStatements(result.body, output, scope);
            return;
        }

        if (
            result.type === "keyValue" ||
            result.type === "directive" ||
            result.type === "spread" ||
            result.type === "badStatement"
        ) {
            await this.#evaluateStatements([result], output, scope);
            return;
        }

        throw new BconfError(
            "eval.invalid-result",
            {
                kind: "directive",
                name: statement.name,
                expected: "a statement, block, document, or nothing",
                actual: result.type,
            },
            { loc: this.#at(statement) },
        );
    }

    /**
     * @param {Expression} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateExpression(node, scope) {
        if (this.#runtime.isSealed(node)) {
            return /** @type {EvaluatedValue} */ (node);
        }

        switch (node.type) {
            case "string":
                return this.#evaluateString(node, scope);
            case "int":
            case "float":
            case "boolean":
            case "null":
                return { ...node };
            case "array":
                return this.#evaluateArray(node, scope);
            case "block":
                return this.#evaluateBlockValue(node, scope);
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
                throw unsupportedNode(node, this.#at(node));
        }
    }

    /**
     * @param {StringLiteralNode} node
     * @param {Scope} scope
     * @returns {Promise<StringLiteralNode>}
     */
    async #evaluateString(node, scope) {
        if (isResolvedString(node)) {
            return node;
        }

        let result = "";

        for (const chunk of node.chunks) {
            switch (chunk.type) {
                case "textChunk":
                    result += chunk.text;
                    break;
                case "escapeSequenceChunk":
                    result += chunk.value;
                    break;
                case "embeddedValueChunk": {
                    const value = await this.#evaluateExpression(chunk.value, scope);
                    const text = primitiveToString(value);
                    if (text === undefined) {
                        throw new BconfError(
                            "eval.type-mismatch",
                            {
                                subject: "Embedded value",
                                expected: "a primitive value",
                                actual: describeValue(value),
                            },
                            { loc: this.#at(chunk) },
                        );
                    }
                    result += text;
                    break;
                }
                case "badExpression":
                    throw new BconfError("eval.invalid-syntax", {}, { loc: this.#at(chunk) });
            }
        }

        return createStringLiteralNode(
            [createTextChunk(result, node.start)],
            node.isMulti,
            node.start,
        );
    }

    /**
     * @param {Expression} source
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue[]>}
     */
    async #spreadValues(source, scope) {
        const value = await this.#evaluateExpression(source, scope);
        if (value.type !== "array") {
            throw new BconfError(
                "eval.type-mismatch",
                { subject: "Spread source", expected: "an array", actual: describeValue(value) },
                { loc: this.#at(source) },
            );
        }

        return /** @type {EvaluatedValue[]} */ (value.values).map((item) => this.#cloneValue(item));
    }

    /**
     * @param {ArrayLiteralNode} node
     * @param {Scope} scope
     * @returns {Promise<ArrayLiteralNode>}
     */
    async #evaluateArray(node, scope) {
        /** @type {EvaluatedValue[]} */
        const values = [];

        for (const item of node.values) {
            if (item.type === "spread") {
                const spread = await this.#spreadValues(item.source, scope);
                for (const value of spread) {
                    values.push(value);
                }
                continue;
            }

            values.push(await this.#evaluateExpression(item, scope));
        }

        return createArrayLiteralNode(values, node.start);
    }

    /**
     * @param {BlockLiteralNode} node
     * @param {Scope} parent
     * @returns {Promise<BlockLiteralNode>}
     */
    async #evaluateBlockValue(node, parent) {
        if (this.#runtime.getBlockScope(node) !== undefined) {
            return /** @type {BlockLiteralNode} */ (this.#cloneValue(node));
        }

        const scope = new Scope(parent);
        const block = createBlockLiteralNode([], node.start);
        await this.#evaluateStatements(node.body, block, scope);
        this.#runtime.setBlockScope(block, scope);
        return block;
    }

    /**
     * @param {VariablePathNode} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateVariable(node, scope) {
        const first = node.segments[0];
        if (first?.type !== "variableKey") {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "invalid variable path" },
                { loc: this.#at(node) },
            );
        }

        const current = scope.get(first.name);
        if (current === undefined) {
            throw new BconfError(
                "eval.undefined-variable",
                { name: first.name },
                { loc: this.#at(first) },
            );
        }

        /** @type {EvaluatedValue} */
        let value = current.value;

        for (const segment of node.segments.slice(1)) {
            value = await this.#readSegment(value, segment, scope);
        }

        return this.#cloneValue(value);
    }

    /**
     * @param {EvaluatedValue} value
     * @param {KeyComponent} segment
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #readSegment(value, segment, scope) {
        if (segment.type === "indexKey") {
            if (value.type !== "array") {
                throw new BconfError(
                    "eval.type-mismatch",
                    {
                        subject: `Value indexed with \`${segment.index}\``,
                        expected: "an array",
                        actual: describeValue(value),
                    },
                    { loc: this.#at(segment) },
                );
            }

            const item = readArrayItem(value, segment.index);
            if (item === undefined) {
                throw new BconfError(
                    "eval.index-out-of-bounds",
                    { index: segment.index, length: value.values.length },
                    { loc: this.#at(segment) },
                );
            }

            return item;
        }

        const propertyName = "name" in segment ? segment.name : "property";

        if (value.type !== "block") {
            throw new BconfError(
                "eval.type-mismatch",
                {
                    subject: `Value accessed with \`${propertyName}\``,
                    expected: "a block",
                    actual: describeValue(value),
                },
                { loc: this.#at(segment) },
            );
        }

        if (segment.type === "variableKey") {
            const blockScope = this.#runtime.getBlockScope(value);
            const entry = blockScope?.variables.get(segment.name);
            if (entry === undefined) {
                throw new BconfError(
                    "eval.undefined-variable",
                    { name: segment.name },
                    { loc: this.#at(segment) },
                );
            }
            return entry.value;
        }

        const name = await this.#evaluateKeyName(segment, scope);
        const entry = findBlockEntry(value, name);
        if (entry === undefined) {
            throw new BconfError("eval.undefined-key", { path: name }, { loc: this.#at(segment) });
        }

        return /** @type {EvaluatedValue} */ (entry.value);
    }

    /**
     * @param {ModifierNode} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateModifier(node, scope) {
        const modifier = this.#runtime.getModifier(node.name);
        if (modifier === undefined) {
            throw new BconfError(
                "eval.unknown-modifier",
                { name: node.name },
                { loc: this.#at(node) },
            );
        }

        /** @type {EvaluatedValue[]} */
        const args = [];

        for (const arg of node.args) {
            if (arg.type === "spread") {
                const spread = await this.#spreadValues(arg.source, scope);
                for (const value of spread) {
                    args.push(value);
                }
            } else {
                args.push(await this.#evaluateExpression(arg, scope));
            }
        }

        let result;
        try {
            if (isBuiltin(modifier)) {
                return await /** @type {BuiltinModifierFn} */ (modifier)(
                    args,
                    this.#builtinContext(node.start, scope, node.args[0]),
                );
            }

            result = await /** @type {ModifierFn} */ (modifier)(
                args.map(toResolvedValue),
                this.#functionContext(node.start, { args }),
            );
        } catch (error) {
            throw this.#wrapThrown("modifier", node.name, node.start, error);
        }

        return this.#toNode(result, "modifier", node.name, node.start);
    }

    /**
     * @param {ResolverNode} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateResolver(node, scope) {
        for (const branch of node.branches) {
            if (branch.condition !== undefined) {
                const condition = await this.#evaluateExpression(branch.condition, scope);
                if (condition.type !== "boolean") {
                    throw new BconfError(
                        "eval.type-mismatch",
                        {
                            subject: "Resolver condition",
                            expected: "a boolean",
                            actual: describeValue(condition),
                        },
                        {
                            loc: this.#at(branch.condition),
                        },
                    );
                }

                if (!condition.value) {
                    continue;
                }
            }

            return this.#evaluateExpression(branch.value, scope);
        }

        throw new BconfError("eval.resolver-no-match", {}, { loc: this.#at(node) });
    }

    /**
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateDirectiveValue(node, scope) {
        const rawResult = /** @type {unknown} */ (await this.#callDirective(node, scope));

        if (rawResult === undefined) {
            return createNullLiteralNode(node.start);
        }

        if (rawResult === null || typeof rawResult !== "object") {
            throw new BconfError(
                "eval.invalid-result",
                {
                    kind: "directive",
                    name: node.name,
                    expected: "a value node",
                    actual: describeValue(rawResult),
                },
                { loc: this.#at(node) },
            );
        }

        const result = /** @type {NonNullable<DirectiveResult>} */ (rawResult);

        if (result.type === "doc") {
            return this.#evaluateBlockValue(
                createBlockLiteralNode(result.body, result.start),
                scope,
            );
        }

        if (result.type === "block" && this.#runtime.getBlockScope(result) !== undefined) {
            return this.#cloneBlockForOutput(result);
        }

        if (
            result.type === "keyValue" ||
            result.type === "spread" ||
            result.type === "badStatement"
        ) {
            throw new BconfError(
                "eval.invalid-result",
                {
                    kind: "directive",
                    name: node.name,
                    expected: "a value node",
                    actual: result.type,
                },
                { loc: this.#at(node) },
            );
        }

        return this.#evaluateExpression(result, scope);
    }

    /**
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {Promise<DirectiveResult>}
     */
    async #callDirective(node, scope) {
        const name = node.name.startsWith("@") ? node.name.slice(1) : node.name;
        const directive = this.#runtime.getDirective(name);
        if (directive === undefined) {
            throw new BconfError(
                "eval.unknown-directive",
                { name: node.name },
                { loc: this.#at(node) },
            );
        }

        try {
            if (isBuiltin(directive)) {
                return await /** @type {BuiltinDirectiveFn} */ (directive)(
                    node.args,
                    this.#builtinContext(node.start, scope),
                );
            }

            return await /** @type {DirectiveFn} */ (directive)(
                node.args,
                this.#functionContext(node.start, {
                    // Copied because the result can hold containers shared with other importers.
                    evaluate: async (expression) =>
                        this.#cloneValue(await this.#evaluateExpression(expression, scope)),
                    resolve: async (expression) =>
                        toResolvedValue(await this.#evaluateExpression(expression, scope)),
                    toNode: (value) => this.#toNode(value, "directive", node.name, node.start),
                }),
            );
        } catch (error) {
            throw this.#wrapThrown("directive", node.name, node.start, error);
        }
    }

    /**
     * Converts a plain value from a custom function to an evaluated node. Its blocks get a scope,
     * which marks them as evaluated so they are not evaluated again.
     *
     * @param {ResolvedValue} value
     * @param {"modifier" | "directive"} kind
     * @param {string} name
     * @param {number} start
     * @returns {EvaluatedValue}
     */
    #toNode(value, kind, name, start) {
        return toEvaluatedValue(value, start, {
            lines: this.#lines,
            kind,
            name,
            onBlock: (block) => {
                this.#runtime.setBlockScope(block, new Scope());
            },
        });
    }

    /**
     * Builds the context members shared by custom modifiers and directives. `loc` is a getter, so a
     * call that never reads it computes no location.
     *
     * @template {object} E
     * @param {number} start
     * @param {E} extras
     * @returns {FunctionContext & E}
     */
    #functionContext(start, extras) {
        const at = () => this.#lines.locationAt(start);
        /** @type {FunctionContext} */
        const context = {
            get loc() {
                return at();
            },
            env: this.#runtime.env,
            state: this.#runtime.state,
            filename: this.#filename,
            /**
             * @param {string} message
             * @param {{ related?: RelatedInformation[]; cause?: unknown }} [opts]
             * @returns {never}
             */
            fail: (message, opts) => {
                throw new BconfError("eval.custom", { message }, { loc: at(), ...opts });
            },
            lookup: async (path) => {
                const value = await this.#lookupNode(path, start);
                return value === undefined ? undefined : toResolvedValue(value);
            },
        };

        return Object.assign(context, extras);
    }

    /**
     * @param {number} start
     * @param {Scope} scope
     * @param {Expression | SpreadNode} [firstArg]
     * @returns {BuiltinContext}
     */
    #builtinContext(start, scope, firstArg) {
        const at = () => this.#lines.locationAt(start);

        return {
            get loc() {
                return at();
            },
            start,
            env: this.#runtime.env,
            evaluate: (node) => this.#evaluateExpression(node, scope),
            evaluateFile: (specifier) =>
                this.#evaluateFileIn(
                    this.#filename === undefined ? this.#chain : [...this.#chain, this.#filename],
                    specifier,
                    at,
                ),
            exportVariable: (name, exportStart) =>
                this.#exportVariable(name, scope, exportStart ?? start),
            runVariableDeclarations: (block) => this.#evaluateVariableDeclarations(block, scope),
            lookupNode: (path) => this.#lookupNode(path, start, firstArg),
        };
    }

    /**
     * @param {BlockLiteralNode} block
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateVariableDeclarations(block, scope) {
        for (const statement of block.body) {
            if (statement.type !== "keyValue" || statement.value === null) {
                continue;
            }

            if (statement.path.segments[0]?.type !== "variableKey") {
                continue;
            }

            await this.#evaluateKeyValue(statement, this.#root, scope);
        }
    }

    /**
     * @param {string} name
     * @param {Scope} scope
     * @param {number} start
     * @returns {void}
     */
    #exportVariable(name, scope, start) {
        if (this.#exports.has(name)) {
            throw new BconfError(
                "eval.duplicate-export",
                { name },
                { loc: this.#lines.locationAt(start) },
            );
        }

        const entry = scope.get(name);
        if (entry === undefined) {
            throw new BconfError(
                "eval.undefined-variable",
                { name },
                { loc: this.#lines.locationAt(start) },
            );
        }

        this.#exports.set(name, {
            value: this.#cloneValue(entry.value),
            isConstant: entry.isConstant,
        });
    }

    /**
     * @param {string} path
     * @param {number} start
     * @param {Expression | SpreadNode} [written] The argument the path came from, to locate errors
     * @returns {Promise<EvaluatedValue | undefined>}
     */
    async #lookupNode(path, start, written) {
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
            return this.#lines.locationAt(offset ?? start);
        };

        /** @type {KeyPathNode} */
        let keyPath;
        try {
            keyPath = parseKeyPath(path);
        } catch (error) {
            const detail = isBconfError(error) ? error.reason : String(error);
            throw new BconfError(
                "eval.invalid-key-path",
                { path, detail },
                { loc: locate(error), cause: error },
            );
        }

        let value;
        try {
            value = await this.#findPathValue(this.#root, keyPath.segments, this.#scope);
        } catch (error) {
            // Evaluating an embedded value failed. An error from another file is already right.
            if (!isBconfError(error) || (error.filename ?? this.#filename) !== this.#filename) {
                throw error;
            }

            const { code, params, filename, related, cause } = error;
            const loc = locate(error);
            throw new BconfError(code, params, { loc, filename, related, cause });
        }

        return value === undefined ? undefined : this.#cloneValue(value);
    }

    /**
     * @param {EvaluatedValue} start
     * @param {KeyComponent[]} segments
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue | undefined>}
     */
    async #findPathValue(start, segments, scope) {
        /** @type {EvaluatedValue} */
        let current = start;

        for (const segment of segments) {
            if (segment.type === "indexKey") {
                if (current.type !== "array") {
                    return undefined;
                }

                const item = readArrayItem(current, segment.index);
                if (item === undefined) {
                    return undefined;
                }

                current = item;
                continue;
            }

            if (current.type !== "block") {
                return undefined;
            }

            if (segment.type === "variableKey") {
                const blockScope = this.#runtime.getBlockScope(current);
                const entry = blockScope?.variables.get(segment.name);
                if (entry === undefined) {
                    return undefined;
                }

                current = entry.value;
                continue;
            }

            const name = await this.#evaluateKeyName(segment, scope);
            const entry = findBlockEntry(current, name);
            if (entry === undefined) {
                return undefined;
            }

            current = /** @type {EvaluatedValue} */ (entry.value);
        }

        return current;
    }

    /**
     * Sealed containers are shared with other importers, so they are replaced by a copy before
     * anything writes into them.
     *
     * @param {EvaluatedValue} value
     * @returns {EvaluatedValue}
     */
    #mutable(value) {
        return this.#runtime.isSealed(value) ? unsealContainer(value) : value;
    }

    /**
     * @param {BlockLiteralNode} block
     * @param {string} name
     * @param {AssignmentOperator} op
     * @param {EvaluatedValue} value
     * @param {number} start
     */
    #applyBlockAssignment(block, name, op, value, start) {
        const existing = findBlockEntry(block, name);

        if (op === "<<") {
            if (existing?.value?.type === "array") {
                const target = /** @type {ArrayLiteralNode} */ (this.#mutable(existing.value));
                target.values.push(value);
                setBlockEntry(block, name, target, start, existing);
            } else {
                setBlockEntry(block, name, createArrayLiteralNode([value], start), start, existing);
            }
            return;
        }

        setBlockEntry(block, name, value, start, existing);
    }

    /**
     * @param {BlockLiteralNode} block
     * @param {Assignment} assignment
     * @returns {Promise<void>}
     */
    async #assignInBlock(block, assignment) {
        const { segments, segmentIndex, op, value, scope, start } = assignment;
        const segment = segments[segmentIndex];
        if (segment === undefined || segment.type === "indexKey") {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "expected a key segment" },
                { loc: this.#at(assignment) },
            );
        }

        if (segment.type === "variableKey") {
            await this.#assignBlockVariable(block, segment, assignment);
            return;
        }

        const name = await this.#evaluateKeyName(segment, scope);
        const last = segmentIndex === segments.length - 1;

        if (last) {
            this.#applyBlockAssignment(block, name, op, value, start);
            return;
        }

        const childSegment = segments[segmentIndex + 1];
        if (childSegment === undefined) {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "missing child segment" },
                { loc: this.#at(assignment) },
            );
        }

        const existing = findBlockEntry(block, name);
        const child = this.#mutable(
            getOrCreateContainer(existing?.value, childSegment, segment.start),
        );
        await this.#assignInValue(child, {
            ...assignment,
            segmentIndex: segmentIndex + 1,
        });
        setBlockEntry(block, name, child, segment.start, existing);
    }

    /**
     * Writes through a variable-key segment to a variable declared by the block that the path leads
     * to. Variables are never created through a path.
     *
     * @param {BlockLiteralNode} block
     * @param {VariableKeyComponent} segment
     * @param {Assignment} assignment
     * @returns {Promise<void>}
     */
    async #assignBlockVariable(block, segment, assignment) {
        const { segments, segmentIndex, op, value, start } = assignment;
        let blockScope = this.#runtime.getBlockScope(block);

        if (blockScope === undefined) {
            blockScope = new Scope();
            this.#runtime.setBlockScope(block, blockScope);
        }

        const entry = blockScope.variables.get(segment.name);
        if (entry === undefined) {
            throw new BconfError(
                "eval.undefined-variable",
                { name: segment.name },
                { loc: this.#at(segment) },
            );
        }

        if (entry.isConstant) {
            throw new BconfError(
                "eval.constant-assignment",
                { name: segment.name },
                { loc: this.#at(segment) },
            );
        }

        const last = segmentIndex === segments.length - 1;

        if (last) {
            if (op === "<<") {
                const current = entry.value;
                if (current.type === "array") {
                    const target = /** @type {ArrayLiteralNode} */ (this.#mutable(current));
                    if (target !== current) {
                        blockScope.set(segment.name, target, false);
                    }
                    target.values.push(value);
                } else {
                    blockScope.set(segment.name, createArrayLiteralNode([value], start), false);
                }
                return;
            }

            blockScope.set(segment.name, value, false);
            return;
        }

        // The entry lives in this block's own scope, so only the value itself may need unsharing.
        const target = this.#mutable(entry.value);
        if (target !== entry.value) {
            blockScope.set(segment.name, target, false);
        }
        await this.#assignInValue(target, {
            ...assignment,
            segmentIndex: segmentIndex + 1,
        });
    }

    /**
     * @param {EvaluatedValue} container
     * @param {Assignment} assignment
     * @returns {Promise<void>}
     */
    async #assignInValue(container, assignment) {
        const segment = assignment.segments[assignment.segmentIndex];
        if (segment === undefined) {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "missing segment" },
                {
                    loc: this.#at(assignment),
                },
            );
        }

        if (segment.type === "indexKey") {
            if (container.type !== "array") {
                throw new BconfError(
                    "eval.type-mismatch",
                    {
                        subject: "Assignment target",
                        expected: "an array",
                        actual: describeValue(container),
                    },
                    { loc: this.#at(segment) },
                );
            }

            await this.#assignInArray(container, assignment);
            return;
        }

        if (container.type !== "block") {
            throw new BconfError(
                "eval.type-mismatch",
                {
                    subject: "Assignment target",
                    expected: "a block",
                    actual: describeValue(container),
                },
                { loc: this.#at(segment) },
            );
        }

        await this.#assignInBlock(container, assignment);
    }

    /**
     * @param {ArrayLiteralNode} array
     * @param {Assignment} assignment
     * @returns {Promise<void>}
     */
    async #assignInArray(array, assignment) {
        const { segments, segmentIndex, op, value, start } = assignment;
        const segment = segments[segmentIndex];
        if (segment?.type !== "indexKey") {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "expected an array index in the assignment path" },
                { loc: this.#at(assignment) },
            );
        }

        let index = normalizeReadIndex(segment.index, array.values.length);
        if (index < 0) {
            const padding = -index;
            /** @type {(Expression | SpreadNode)[]} */
            const prefix = [];
            for (let i = 0; i < padding; i++) {
                prefix.push(createNullLiteralNode(start));
            }
            array.values = prefix.concat(array.values);
            index = 0;
        }

        while (array.values.length < index) {
            array.values.push(createNullLiteralNode(start));
        }

        const last = segmentIndex === segments.length - 1;

        if (last) {
            const existing = array.values[index];

            if (op === "<<") {
                if (existing?.type === "array") {
                    const target = /** @type {ArrayLiteralNode} */ (this.#mutable(existing));
                    target.values.push(value);
                    array.values[index] = target;
                } else {
                    array.values[index] = createArrayLiteralNode([value], start);
                }
                return;
            }

            array.values[index] = value;
            return;
        }

        const childSegment = segments[segmentIndex + 1];
        if (childSegment === undefined) {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "missing child segment" },
                { loc: this.#at(assignment) },
            );
        }

        const existing = array.values[index];
        const child = this.#mutable(getOrCreateContainer(existing, childSegment, start));
        await this.#assignInValue(child, {
            ...assignment,
            segmentIndex: segmentIndex + 1,
        });
        array.values[index] = child;
    }

    /**
     * @param {Assignment} assignment
     * @returns {Promise<void>}
     */
    async #assignVariable(assignment) {
        const { segments, op, value, scope, start } = assignment;
        const first = segments[0];
        if (first?.type !== "variableKey") {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "invalid variable path" },
                { loc: this.#at(assignment) },
            );
        }

        const own = scope.variables.get(first.name);
        const existing = own ?? scope.get(first.name);

        if (segments.length === 1) {
            if (own?.isConstant) {
                throw new BconfError(
                    "eval.constant-assignment",
                    { name: first.name },
                    { loc: this.#at(first) },
                );
            }

            if (op === "<<") {
                if (own !== undefined && own.value.type === "array") {
                    const target = /** @type {ArrayLiteralNode} */ (this.#mutable(own.value));
                    if (target !== own.value) {
                        scope.set(first.name, target, false);
                    }
                    target.values.push(value);
                    return;
                }

                const values =
                    existing?.value.type === "array"
                        ? [.../** @type {EvaluatedValue[]} */ (existing.value.values), value]
                        : [value];
                scope.set(first.name, createArrayLiteralNode(values, start), first.isConstant);
                return;
            }

            scope.set(first.name, value, first.isConstant);
            return;
        }

        if (existing === undefined) {
            throw new BconfError(
                "eval.undefined-variable",
                { name: first.name },
                { loc: this.#at(first) },
            );
        }

        if (existing.isConstant) {
            throw new BconfError(
                "eval.constant-assignment",
                { name: first.name },
                { loc: this.#at(first) },
            );
        }

        // A variable in this scope owns its value, so paths and appends mutate it in place. A
        // variable inherited from a parent scope must be copied to shadow it in this scope.
        if (own !== undefined) {
            const target = this.#mutable(own.value);
            if (target !== own.value) {
                scope.set(first.name, target, false);
            }
            await this.#assignInValue(target, { ...assignment, segmentIndex: 1 });
            return;
        }

        const copy = this.#cloneValue(existing.value);
        await this.#assignInValue(copy, { ...assignment, segmentIndex: 1 });
        scope.set(first.name, copy, false);
    }

    /**
     * @param {KeyComponent} segment
     * @param {Scope} scope
     * @returns {Promise<string>}
     */
    async #evaluateKeyName(segment, scope) {
        if (segment.type === "identifier") {
            return segment.name;
        }

        if (segment.type === "string") {
            const value = await this.#evaluateString(segment, scope);
            const name = stringValue(value);
            if (name.length === 0) {
                throw new BconfError("eval.empty-key", {}, { loc: this.#at(segment) });
            }
            return name;
        }

        if (segment.type === "variableKey") {
            throw new BconfError(
                "eval.invalid-node",
                { detail: "variable key used as output key" },
                { loc: this.#at(segment) },
            );
        }

        if (segment.type === "badExpression") {
            throw new BconfError("eval.invalid-syntax", {}, { loc: this.#at(segment) });
        }

        throw new BconfError(
            "eval.invalid-node",
            { detail: `invalid key component of type ${quoteLiteral(segment.type)}` },
            { loc: this.#at(segment) },
        );
    }

    /**
     * @param {EvaluatedValue} value
     * @param {Map<object, EvaluatedValue>} [seen]
     * @param {boolean} [preserveBlockScopes]
     * @returns {EvaluatedValue}
     */
    #cloneValue(value, seen = new Map(), preserveBlockScopes = true) {
        const existing = seen.get(value);
        if (existing !== undefined) {
            return existing;
        }

        switch (value.type) {
            case "string":
            case "int":
            case "float":
            case "boolean":
            case "null":
                return cloneLeafValue(value);
            case "array": {
                const copy = createArrayLiteralNode([], value.start);
                seen.set(value, copy);
                copy.values = /** @type {EvaluatedValue[]} */ (value.values).map((item) =>
                    this.#cloneValue(item, seen, preserveBlockScopes),
                );
                return copy;
            }
            case "block": {
                const copy = createBlockLiteralNode([], value.start);
                seen.set(value, copy);
                copy.body = value.body.map((statement) =>
                    this.#cloneKeyValueStatement(statement, seen, preserveBlockScopes),
                );
                const blockScope = this.#runtime.getBlockScope(value);
                if (preserveBlockScopes && blockScope !== undefined) {
                    this.#runtime.setBlockScope(copy, this.#cloneScope(blockScope, seen));
                }
                return copy;
            }
            default:
                throw unsupportedNode(value, this.#at(value));
        }
    }

    /**
     * @param {BlockLiteralNode} block
     * @returns {BlockLiteralNode}
     */
    #cloneBlockForOutput(block) {
        return /** @type {BlockLiteralNode} */ (this.#cloneValue(block, new Map(), false));
    }

    /**
     * @param {Statement} statement
     * @param {Map<object, EvaluatedValue>} seen
     * @param {boolean} preserveBlockScopes
     * @returns {Statement}
     */
    #cloneKeyValueStatement(statement, seen, preserveBlockScopes) {
        if (statement.type !== "keyValue") {
            return structuredClone(statement);
        }

        return createKeyValueNode(
            createKeyPathNode(cloneKeySegments(statement.path.segments), statement.path.start),
            statement.op,
            this.#cloneValue(
                /** @type {EvaluatedValue} */ (statement.value),
                seen,
                preserveBlockScopes,
            ),
            statement.start,
        );
    }

    /**
     * @param {Scope} scope
     * @param {Map<object, EvaluatedValue>} seen
     * @returns {Scope}
     */
    #cloneScope(scope, seen) {
        const copy = new Scope(scope.parent);

        for (const [name, entry] of scope.variables) {
            copy.variables.set(name, {
                value: this.#cloneValue(entry.value, seen),
                isConstant: entry.isConstant,
            });
        }

        return copy;
    }
}

/**
 * @typedef {object} BlockEntryIndex
 * @property {Map<string, KeyValueNode>} entries First statement per key name
 * @property {number} length Body length the index was built from
 */

/**
 * Name indexes for evaluated blocks. The body of a block can also be extended directly, so an index
 * whose stored length no longer matches the body is rebuilt.
 *
 * @type {WeakMap<BlockLiteralNode, BlockEntryIndex>}
 */
const blockEntryIndexes = new WeakMap();

/**
 * @param {BlockLiteralNode} block
 * @returns {BlockEntryIndex}
 */
function buildBlockEntryIndex(block) {
    /** @type {Map<string, KeyValueNode>} */
    const entries = new Map();

    for (const statement of block.body) {
        if (statement.type !== "keyValue") {
            continue;
        }

        const segment = statement.path.segments[0];
        if (segment === undefined || segment.type === "indexKey") {
            continue;
        }

        const name = keyComponentName(segment);
        if (!entries.has(name)) {
            entries.set(name, statement);
        }
    }

    return { entries, length: block.body.length };
}

/**
 * @param {BlockLiteralNode} block
 * @param {string} name
 * @returns {KeyValueNode | undefined}
 */
function findBlockEntry(block, name) {
    let index = blockEntryIndexes.get(block);
    if (index === undefined || index.length !== block.body.length) {
        index = buildBlockEntryIndex(block);
        blockEntryIndexes.set(block, index);
    }

    return index.entries.get(name);
}

/**
 * @param {BlockLiteralNode} block
 * @param {string} name
 * @param {EvaluatedValue} value
 * @param {number} start
 * @param {KeyValueNode} [existing] Entry already found for `name`
 */
function setBlockEntry(block, name, value, start, existing = findBlockEntry(block, name)) {
    if (existing !== undefined) {
        existing.value = value;
        return;
    }

    const statement = createKeyValueNode(
        createKeyPathNode([createIdentifierNode(name, start)], start),
        "=",
        value,
        start,
    );
    block.body.push(statement);

    const index = blockEntryIndexes.get(block);
    if (index !== undefined) {
        index.entries.set(name, statement);
        index.length = block.body.length;
    }
}

/**
 * Shallow copy of a shared container, with new key-value statements because `setBlockEntry` writes
 * through them. Children stay shared and sealed.
 *
 * @param {EvaluatedValue} value
 * @returns {EvaluatedValue}
 */
function unsealContainer(value) {
    if (value.type === "array") {
        return createArrayLiteralNode(
            [.../** @type {EvaluatedValue[]} */ (value.values)],
            value.start,
        );
    }

    if (value.type !== "block") {
        return value;
    }

    return createBlockLiteralNode(
        value.body.map((statement) => ({ ...statement })),
        value.start,
    );
}

/**
 * @param {EvaluatedValue} value
 * @returns {EvaluatedValue}
 */
function cloneLeafValue(value) {
    if (value.type === "string") {
        return { ...value, chunks: [...value.chunks] };
    }

    return { ...value };
}

/**
 * @param {KeyComponent[]} segments
 * @returns {KeyComponent[]}
 */
function cloneKeySegments(segments) {
    return segments.map((segment) =>
        segment.type === "string" ? { ...segment, chunks: [...segment.chunks] } : { ...segment },
    );
}

/**
 * @param {number} index
 * @param {number} length
 * @returns {number}
 */
function normalizeReadIndex(index, length) {
    return index < 0 ? length + index : index;
}

/**
 * @param {ArrayLiteralNode} array
 * @param {number} index
 * @returns {EvaluatedValue | undefined}
 */
function readArrayItem(array, index) {
    const normalized = normalizeReadIndex(index, array.values.length);
    if (normalized < 0 || normalized >= array.values.length) {
        return undefined;
    }

    return /** @type {EvaluatedValue | undefined} */ (array.values[normalized]);
}

/**
 * @param {Expression | SpreadNode | null | undefined} existing
 * @param {KeyComponent} nextSegment
 * @param {number} start
 * @returns {BlockLiteralNode | ArrayLiteralNode}
 */
function getOrCreateContainer(existing, nextSegment, start) {
    if (nextSegment.type === "indexKey") {
        return existing?.type === "array" ? existing : createArrayLiteralNode([], start);
    }

    return existing?.type === "block" ? existing : createBlockLiteralNode([], start);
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
