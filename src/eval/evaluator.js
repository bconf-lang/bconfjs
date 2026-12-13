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
 * @import {ErrorCodeValue} from "../diagnostics/constants.js"
 * @import {
 *   ErrorParams,
 *   RelatedInformation,
 *   SourceLocation
 * } from "../diagnostics/index.d.ts"
 * @import {
 *   DirectiveFn,
 *   DirectiveResult,
 *   EvaluatedValue,
 *   EvaluationContext,
 *   EvaluatorOpts,
 *   ExportedVariable,
 *   FileEvaluation,
 *   FileLoader,
 *   LoadedFile,
 *   ModifierFn,
 *   ResolvedValue
 * } from "./types.d.ts"
 */

import { parse } from "../parser/index.js";
import {
    createArrayLiteralNode,
    createBlockLiteralNode,
    createIdentifierNode,
    createKeyPathNode,
    createKeyValueNode,
    createNullLiteralNode,
    createStringLiteralNode,
    createTextChunk,
} from "../ast/builders.js";
import { builtinDirectives, builtinModifiers } from "./builtins.js";
import { defaultFileLoader } from "#default-loader";
import { ErrorCode } from "../diagnostics/constants.js";
import { BconfError } from "../diagnostics/errors.js";
import { describeValue, isErrorCode } from "../diagnostics/utils.js";
import { isVariableShorthand, keyComponentName, primitiveToString, stringValue } from "./utils.js";

/**
 * @typedef {object} Assignment
 * @property {KeyComponent[]} segments Path being assigned
 * @property {number} segmentIndex Index of the current path segment
 * @property {AssignmentOperator} op Assignment operator
 * @property {EvaluatedValue} value Evaluated assignment value
 * @property {Scope} scope Scope used for key name evaluation
 * @property {SourceLocation} loc Statement location
 */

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
    return createBlockLiteralNode([], { offset: 0, row: 1, col: 1 });
}

/**
 * @param {EvaluatedValue} value
 * @returns {ResolvedValue}
 */
function toResolvedValue(value) {
    switch (value.type) {
        case "string":
            return stringValue(value);
        case "int":
        case "float":
            return value.value;
        case "boolean":
            return value.value;
        case "null":
            return null;
        case "array":
            return /** @type {EvaluatedValue[]} */ (value.values).map(toResolvedValue);
        case "block": {
            /** @type {Record<string, ResolvedValue>} */
            const result = {};

            for (const statement of value.body) {
                if (statement.type !== "keyValue") {
                    continue;
                }

                const segment = statement.path.segments[0];
                if (segment === undefined || segment.type === "indexKey") {
                    continue;
                }

                result[keyComponentName(segment)] = toResolvedValue(
                    /** @type {EvaluatedValue} */ (statement.value),
                );
            }

            return result;
        }
        default: {
            const unknownValue = /** @type {{ type?: string; loc?: SourceLocation }} */ (value);
            throw new BconfError(
                ErrorCode.EVAL_UNSUPPORTED_VALUE,
                { type: unknownValue.type },
                { loc: unknownValue.loc },
            );
        }
    }
}

/**
 * @param {unknown} value
 * @returns {value is EvaluatedValue}
 */
function isEvaluatedValue(value) {
    if (typeof value !== "object" || value === null) {
        return false;
    }

    switch (/** @type {{ type?: string }} */ (value).type) {
        case "string":
        case "int":
        case "float":
        case "boolean":
        case "null":
        case "array":
        case "block":
            return true;
        default:
            return false;
    }
}

class EvaluationRuntime {
    /** @type {Record<string, ModifierFn>} */ #modifiers;
    /** @type {Record<string, DirectiveFn>} */ #directives;
    /** @type {FileLoader | null} */ #loadFile;
    /** @type {Record<string, string | undefined>} */ #env;
    /** @type {Record<string, unknown>} */ #state;
    /** @type {WeakMap<BlockLiteralNode, Scope>} */ #blockScopes = new WeakMap();
    /** @type {Map<string, { source: string; document: DocumentNode }>} */ #documentCache =
        new Map();

    /** @param {EvaluatorOpts} [opts] */
    constructor(opts = {}) {
        this.#modifiers = { ...builtinModifiers, ...opts.modifiers };
        this.#directives = { ...builtinDirectives, ...opts.directives };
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
     * @returns {ModifierFn | undefined}
     */
    getModifier(name) {
        return this.#modifiers[name];
    }

    /**
     * @param {string} name
     * @returns {DirectiveFn | undefined}
     */
    getDirective(name) {
        return this.#directives[name];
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

    /**
     * @param {string} specifier
     * @param {string | undefined} from
     * @param {SourceLocation} [loc]
     * @returns {Promise<{ file: LoadedFile; document: DocumentNode }>}
     */
    async loadAndParse(specifier, from, loc) {
        if (this.#loadFile === null) {
            throw new BconfError(
                ErrorCode.EVAL_NO_FILE_LOADER,
                { specifier },
                { loc, filename: from },
            );
        }

        let file;
        try {
            file = await this.#loadFile(specifier, from);
        } catch (error) {
            throw new BconfError(
                ErrorCode.EVAL_FILE_LOAD_FAILED,
                {
                    specifier,
                    from,
                    message: error instanceof Error ? error.message : String(error),
                },
                { loc, filename: from, cause: error },
            );
        }

        const cached = this.#documentCache.get(file.id);

        if (cached !== undefined && cached.source === file.source) {
            return { file, document: cached.document };
        }

        const document = parse(file.source, { filename: file.id }).document;
        this.#documentCache.set(file.id, { source: file.source, document });
        return { file, document };
    }
}

export class Evaluator {
    /** @type {EvaluationRuntime} */ #runtime;
    /** @type {string | undefined} */ #filename;
    /** @type {readonly string[]} */ #chain;
    /** @type {BlockLiteralNode} */ #root = createRootBlock();
    /** @type {Scope} */ #scope = new Scope();
    /** @type {Map<string, ExportedVariable>} */ #exports = new Map();

    /**
     * @param {EvaluatorOpts} [opts]
     * @param {EvaluationRuntime} [runtime] Runtime shared with the importing evaluator
     * @param {readonly string[]} [chain] File ids being evaluated above this evaluator
     */
    constructor(opts = {}, runtime = new EvaluationRuntime(opts), chain = []) {
        this.#runtime = runtime;
        this.#filename = opts.filename;
        this.#chain = chain;
        this.#runtime.setBlockScope(this.#root, this.#scope);
    }

    /** @returns {ReadonlyMap<string, ExportedVariable>} */
    get exports() {
        return this.#exports;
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
     * @param {DocumentNode} document
     * @returns {Promise<ResolvedValue>}
     */
    async evaluate(document) {
        this.#reset();
        return toResolvedValue(await this.#evaluateDocument(document));
    }

    /**
     * Loads, parses and evaluates a file through the configured file loader.
     *
     * @template {Record<string, unknown>} T
     * @param {string} specifier
     * @returns {Promise<T>}
     */
    async load(specifier) {
        const { root } = await this.evaluateFile(specifier);
        return /** @type {T} */ (toResolvedValue(root));
    }

    /**
     * @param {DocumentNode} document
     * @returns {Promise<BlockLiteralNode>}
     */
    async #evaluateDocument(document) {
        const id = this.#filename;

        if (id !== undefined && this.#chain.includes(id)) {
            throw new BconfError(
                ErrorCode.EVAL_CIRCULAR_FILE,
                { chain: [...this.#chain, id].join(" -> ") },
                { filename: id },
            );
        }

        try {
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
        if (error instanceof BconfError) {
            return error.withFilename(this.#filename);
        }

        return new BconfError(
            ErrorCode.EVAL_INTERNAL,
            { message: error instanceof Error ? error.message : String(error) },
            { filename: this.#filename, cause: error },
        );
    }

    /**
     * Wraps unexpected throws from user-provided modifiers/directives. Errors that are already
     * bconf errors (for example `ctx.fail`) pass through.
     *
     * @param {ErrorCodeValue} code
     * @param {string} name
     * @param {SourceLocation} loc
     * @param {unknown} error
     * @returns {BconfError}
     */
    #wrapThrown(code, name, loc, error) {
        if (error instanceof BconfError) {
            return error;
        }

        return new BconfError(
            code,
            { name, message: error instanceof Error ? error.message : String(error) },
            { loc, filename: this.#filename, cause: error },
        );
    }

    /**
     * @param {string} specifier
     * @param {SourceLocation} [loc]
     * @returns {Promise<FileEvaluation>}
     */
    async evaluateFile(specifier, loc) {
        return this.#evaluateFileIn(this.#chain, specifier, loc);
    }

    /**
     * @param {readonly string[]} chain File ids being evaluated above the loaded file
     * @param {string} specifier
     * @param {SourceLocation} [loc]
     * @returns {Promise<FileEvaluation>}
     */
    async #evaluateFileIn(chain, specifier, loc) {
        const { file, document } = await this.#runtime.loadAndParse(specifier, this.#filename, loc);
        const evaluator = new Evaluator({ filename: file.id }, this.#runtime, chain);
        const root = await evaluator.#evaluateDocument(document);
        return { root, exports: evaluator.exports };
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
                    throw new BconfError(
                        ErrorCode.EVAL_INVALID_SYNTAX,
                        {},
                        { loc: statement.loc, filename: this.#filename },
                    );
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
                ErrorCode.EVAL_EMPTY_KEY_PATH,
                {},
                { loc: statement.loc, filename: this.#filename },
            );
        }

        if (await this.#shouldSkipAssignment(statement, output, scope)) {
            return;
        }

        const value = await this.#evaluateExpression(statement.value, scope);
        /** @type {Assignment} */
        const assignment = {
            segments,
            segmentIndex: 0,
            op: statement.op,
            value,
            scope,
            loc: statement.loc,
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
                ErrorCode.EVAL_SPREAD_SOURCE_TYPE,
                { expected: "a block", actual: describeValue(value) },
                { loc: statement.source.loc, filename: this.#filename },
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
                loc: statement.loc,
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
                ErrorCode.EVAL_DIRECTIVE_INVALID_STATEMENT_RESULT,
                { name: statement.name },
                { loc: statement.loc, filename: this.#filename },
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
            ErrorCode.EVAL_DIRECTIVE_INVALID_STATEMENT_RESULT,
            { name: statement.name },
            { loc: statement.loc, filename: this.#filename },
        );
    }

    /**
     * @param {Expression} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateExpression(node, scope) {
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
            case "spread":
                throw new BconfError(
                    ErrorCode.EVAL_UNEXPECTED_SPREAD,
                    {},
                    { loc: node.loc, filename: this.#filename },
                );
            case "badExpression":
                throw new BconfError(
                    ErrorCode.EVAL_INVALID_SYNTAX,
                    {},
                    { loc: node.loc, filename: this.#filename },
                );
            default: {
                const unknownNode = /** @type {{ type?: string; loc?: SourceLocation }} */ (node);
                throw new BconfError(
                    ErrorCode.EVAL_UNSUPPORTED_EXPRESSION,
                    { type: unknownNode.type },
                    { loc: unknownNode.loc, filename: this.#filename },
                );
            }
        }
    }

    /**
     * @param {StringLiteralNode} node
     * @param {Scope} scope
     * @returns {Promise<StringLiteralNode>}
     */
    async #evaluateString(node, scope) {
        if (!node.chunks.some((chunk) => chunk.type === "embeddedValueChunk")) {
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
                            ErrorCode.EVAL_EMBEDDED_VALUE_TYPE,
                            { actual: describeValue(value) },
                            { loc: chunk.loc, filename: this.#filename },
                        );
                    }
                    result += text;
                    break;
                }
                case "badExpression":
                    throw new BconfError(
                        ErrorCode.EVAL_INVALID_SYNTAX,
                        {},
                        { loc: chunk.loc, filename: this.#filename },
                    );
            }
        }

        return createStringLiteralNode([createTextChunk(result, node.loc)], node.isMulti, node.loc);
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
                ErrorCode.EVAL_SPREAD_SOURCE_TYPE,
                { expected: "an array", actual: describeValue(value) },
                { loc: source.loc, filename: this.#filename },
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
                values.push(...(await this.#spreadValues(item.source, scope)));
                continue;
            }

            values.push(await this.#evaluateExpression(item, scope));
        }

        return createArrayLiteralNode(values, node.loc);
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
        const block = createBlockLiteralNode([], node.loc);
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
                ErrorCode.EVAL_INVALID_VARIABLE_PATH,
                {},
                { loc: node.loc, filename: this.#filename },
            );
        }

        const current = scope.get(first.name);
        if (current === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_UNDEFINED_VARIABLE,
                { name: first.name },
                { loc: first.loc, filename: this.#filename },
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
                    ErrorCode.EVAL_INDEX_NON_ARRAY,
                    { actual: describeValue(value), index: segment.index },
                    { loc: segment.loc, filename: this.#filename },
                );
            }

            const item = readArrayItem(value, segment.index);
            if (item === undefined) {
                throw new BconfError(
                    ErrorCode.EVAL_INDEX_OUT_OF_BOUNDS,
                    { index: segment.index, length: value.values.length },
                    { loc: segment.loc, filename: this.#filename },
                );
            }

            return item;
        }

        const propertyName = "name" in segment ? segment.name : "property";

        if (value.type !== "block") {
            throw new BconfError(
                ErrorCode.EVAL_PROPERTY_NON_BLOCK,
                { actual: describeValue(value), name: propertyName },
                { loc: segment.loc, filename: this.#filename },
            );
        }

        if (segment.type === "variableKey") {
            const blockScope = this.#runtime.getBlockScope(value);
            const entry = blockScope?.get(segment.name);
            if (entry === undefined) {
                throw new BconfError(
                    ErrorCode.EVAL_UNDEFINED_BLOCK_VARIABLE,
                    { name: segment.name },
                    { loc: segment.loc, filename: this.#filename },
                );
            }
            return entry.value;
        }

        const name = await this.#evaluateKeyName(segment, scope);
        const entry = findBlockEntry(value, name);
        if (entry === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_UNDEFINED_KEY,
                { name },
                { loc: segment.loc, filename: this.#filename },
            );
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
                ErrorCode.EVAL_UNKNOWN_MODIFIER,
                { name: node.name },
                { loc: node.loc, filename: this.#filename },
            );
        }

        /** @type {EvaluatedValue[]} */
        const args = [];

        for (const arg of node.args) {
            if (arg.type === "spread") {
                args.push(...(await this.#spreadValues(arg.source, scope)));
            } else {
                args.push(await this.#evaluateExpression(arg, scope));
            }
        }

        const context = this.#evaluationContext(node.loc, scope);
        let result;
        try {
            result = await modifier(args, context);
        } catch (error) {
            throw this.#wrapThrown(ErrorCode.EVAL_MODIFIER_THREW, node.name, node.loc, error);
        }

        if (!isEvaluatedValue(result)) {
            throw new BconfError(
                ErrorCode.EVAL_MODIFIER_INVALID_RESULT,
                { name: node.name, actual: describeValue(result) },
                { loc: node.loc, filename: this.#filename },
            );
        }

        return result;
    }

    /**
     * @param {ResolverNode} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateResolver(node, scope) {
        for (const branch of node.branches) {
            if (branch.condition !== undefined) {
                const condition = await this.#evaluateExpression(
                    /** @type {Expression} */ (branch.condition),
                    scope,
                );
                if (condition.type !== "boolean") {
                    throw new BconfError(
                        ErrorCode.EVAL_RESOLVER_CONDITION_TYPE,
                        { actual: describeValue(condition) },
                        {
                            loc: /** @type {Expression} */ (branch.condition).loc,
                            filename: this.#filename,
                        },
                    );
                }

                if (!condition.value) {
                    continue;
                }
            }

            return this.#evaluateExpression(/** @type {Expression} */ (branch.value), scope);
        }

        throw new BconfError(
            ErrorCode.EVAL_RESOLVER_NO_MATCH,
            {},
            { loc: node.loc, filename: this.#filename },
        );
    }

    /**
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateDirectiveValue(node, scope) {
        const rawResult = /** @type {unknown} */ (await this.#callDirective(node, scope));

        if (rawResult === undefined) {
            return createNullLiteralNode(node.loc);
        }

        if (rawResult === null || typeof rawResult !== "object") {
            throw new BconfError(
                ErrorCode.EVAL_DIRECTIVE_INVALID_VALUE_RESULT,
                { name: node.name },
                { loc: node.loc, filename: this.#filename },
            );
        }

        const result = /** @type {NonNullable<DirectiveResult>} */ (rawResult);

        if (result.type === "doc") {
            return this.#evaluateBlockValue(createBlockLiteralNode(result.body, result.loc), scope);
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
                ErrorCode.EVAL_DIRECTIVE_INVALID_VALUE_RESULT,
                { name: node.name },
                { loc: node.loc, filename: this.#filename },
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
                ErrorCode.EVAL_UNKNOWN_DIRECTIVE,
                { name: node.name },
                { loc: node.loc, filename: this.#filename },
            );
        }

        try {
            return await directive(node.args, this.#evaluationContext(node.loc, scope));
        } catch (error) {
            throw this.#wrapThrown(ErrorCode.EVAL_DIRECTIVE_THREW, node.name, node.loc, error);
        }
    }

    /**
     * @param {SourceLocation} loc
     * @param {Scope} scope
     * @returns {EvaluationContext}
     */
    #evaluationContext(loc, scope) {
        /**
         * @param {Expression} node
         * @returns {Promise<EvaluatedValue>}
         */
        const evaluateNode = (node) => this.#evaluateExpression(node, scope);

        return {
            loc,
            env: this.#runtime.env,
            state: this.#runtime.state,
            filename: this.#filename,
            /**
             * @param {string | BconfError} input
             * @param {ErrorParams} [params]
             * @param {{ related?: RelatedInformation[]; cause?: unknown }} [opts]
             * @returns {never}
             */
            fail: (input, params, opts) => {
                if (input instanceof BconfError) {
                    throw input.withFilename(this.#filename);
                }

                if (!isErrorCode(input)) {
                    throw new BconfError(
                        ErrorCode.EVAL_CUSTOM,
                        { message: input },
                        { loc, filename: this.#filename },
                    );
                }

                throw new BconfError(input, params, {
                    loc,
                    filename: this.#filename,
                    ...opts,
                });
            },
            evaluate: evaluateNode,
            resolve: evaluateNode,
            resolveKeyPath: (path) => this.#resolveKeyPath(path, loc),
            hasKeyPath: (path) => this.#hasKeyPath(path, loc),
            loadFile: (specifier) =>
                this.#runtime.loadAndParse(specifier, this.#filename, loc).then(({ file }) => file),
            evaluateFile: (specifier) =>
                this.#evaluateFileIn(
                    this.#filename === undefined ? this.#chain : [...this.#chain, this.#filename],
                    specifier,
                    loc,
                ),
            runVariableDeclarations: (block) => this.#evaluateVariableDeclarations(block, scope),
            getVariable: (name) => scope.get(name),
            exportVariable: (name, exportLoc) =>
                this.#exportVariable(name, scope, exportLoc ?? loc),
            getExportedVariables: () => this.exports,
        };
    }

    /**
     * @param {BlockLiteralNode} block
     * @param {Scope} scope
     * @returns {Promise<void>}
     */
    async #evaluateVariableDeclarations(block, scope) {
        for (const statement of block.body) {
            if (statement.type !== "keyValue" || isVariableShorthand(statement)) {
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
     * @param {SourceLocation} [loc]
     * @returns {void}
     */
    #exportVariable(name, scope, loc) {
        if (this.#exports.has(name)) {
            throw new BconfError(
                ErrorCode.EVAL_EXPORT_ALREADY_EXPORTED,
                { name },
                { loc, filename: this.#filename },
            );
        }

        const entry = scope.get(name);
        if (entry === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_EXPORT_UNDEFINED_VARIABLE,
                { name },
                { loc, filename: this.#filename },
            );
        }

        this.#exports.set(name, {
            value: this.#cloneValue(entry.value),
            isConstant: entry.isConstant,
        });
    }

    /**
     * @param {string | KeyPathNode} path
     * @param {SourceLocation} [loc]
     * @returns {Promise<EvaluatedValue>}
     */
    async #resolveKeyPath(path, loc) {
        const keyPath = typeof path === "string" ? parseKeyPath(path, loc) : path;
        const value = await this.#findPathValue(this.#root, keyPath.segments, this.#scope);
        if (value === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_KEY_PATH_NOT_FOUND,
                { path: describeKeyPath(path) },
                {
                    loc: typeof path === "string" ? (loc ?? keyPath.loc) : keyPath.loc,
                    filename: this.#filename,
                },
            );
        }
        return this.#cloneValue(value);
    }

    /**
     * @param {string | KeyPathNode} path
     * @param {SourceLocation} [loc]
     * @returns {Promise<boolean>}
     */
    async #hasKeyPath(path, loc) {
        const keyPath = typeof path === "string" ? parseKeyPath(path, loc) : path;
        return (await this.#findPathValue(this.#root, keyPath.segments, this.#scope)) !== undefined;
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
                const entry = blockScope?.get(segment.name);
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
     * @param {BlockLiteralNode} block
     * @param {Assignment} assignment
     * @returns {Promise<void>}
     */
    async #assignInBlock(block, assignment) {
        const { segments, segmentIndex, op, value, scope, loc } = assignment;
        const segment = segments[segmentIndex];
        if (segment === undefined || segment.type === "indexKey") {
            throw new BconfError(
                ErrorCode.EVAL_INVALID_KEY_PATH,
                { detail: "expected a key segment" },
                { loc, filename: this.#filename },
            );
        }

        if (segment.type === "variableKey") {
            await this.#assignBlockVariable(block, segment, assignment);
            return;
        }

        const name = await this.#evaluateKeyName(segment, scope);
        const last = segmentIndex === segments.length - 1;

        if (last) {
            applyBlockAssignment(block, name, op, value, loc);
            return;
        }

        const childSegment = segments[segmentIndex + 1];
        if (childSegment === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_INVALID_KEY_PATH,
                { detail: "missing child segment" },
                { loc, filename: this.#filename },
            );
        }

        const existing = findBlockEntry(block, name);
        const child = getOrCreateContainer(existing?.value, childSegment, segment.loc);
        await this.#assignInValue(child, {
            ...assignment,
            segmentIndex: segmentIndex + 1,
        });
        setBlockEntry(block, name, child, segment.loc, existing);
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
        const { segments, segmentIndex, op, value, loc } = assignment;
        let blockScope = this.#runtime.getBlockScope(block);

        if (blockScope === undefined) {
            blockScope = new Scope();
            this.#runtime.setBlockScope(block, blockScope);
        }

        const entry = blockScope.variables.get(segment.name);
        if (entry === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_UNDEFINED_BLOCK_VARIABLE,
                { name: segment.name },
                { loc: segment.loc, filename: this.#filename },
            );
        }

        if (entry.isConstant) {
            throw new BconfError(
                ErrorCode.EVAL_MODIFY_CONSTANT,
                { name: segment.name },
                { loc: segment.loc, filename: this.#filename },
            );
        }

        const last = segmentIndex === segments.length - 1;

        if (last) {
            if (op === "<<") {
                const current = entry.value;
                if (current.type === "array") {
                    current.values.push(value);
                } else {
                    blockScope.set(segment.name, createArrayLiteralNode([value], loc), false);
                }
                return;
            }

            blockScope.set(segment.name, value, false);
            return;
        }

        // The entry is in the block's own scope, so its value is not shared with any other scope.
        await this.#assignInValue(entry.value, {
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
                ErrorCode.EVAL_INVALID_KEY_PATH,
                { detail: "missing segment" },
                { loc: assignment.loc, filename: this.#filename },
            );
        }

        if (segment.type === "indexKey") {
            if (container.type !== "array") {
                throw new BconfError(
                    ErrorCode.EVAL_EXPECTED_ARRAY,
                    { actual: describeValue(container) },
                    { loc: segment.loc, filename: this.#filename },
                );
            }

            await this.#assignInArray(container, assignment);
            return;
        }

        if (container.type !== "block") {
            throw new BconfError(
                ErrorCode.EVAL_EXPECTED_BLOCK,
                { actual: describeValue(container) },
                { loc: segment.loc, filename: this.#filename },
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
        const { segments, segmentIndex, op, value, loc } = assignment;
        const segment = segments[segmentIndex];
        if (segment?.type !== "indexKey") {
            throw new BconfError(
                ErrorCode.EVAL_EXPECTED_ARRAY_INDEX,
                {},
                { loc, filename: this.#filename },
            );
        }

        let index = normalizeReadIndex(segment.index, array.values.length);
        if (index < 0) {
            const padding = -index;
            array.values.unshift(
                ...Array.from({ length: padding }, () => createNullLiteralNode(loc)),
            );
            index = 0;
        }

        while (array.values.length < index) {
            array.values.push(createNullLiteralNode(loc));
        }

        const last = segmentIndex === segments.length - 1;

        if (last) {
            const existing = array.values[index];

            if (op === "<<") {
                if (existing?.type === "array") {
                    existing.values.push(value);
                } else {
                    array.values[index] = createArrayLiteralNode([value], loc);
                }
                return;
            }

            array.values[index] = value;
            return;
        }

        const childSegment = segments[segmentIndex + 1];
        if (childSegment === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_INVALID_KEY_PATH,
                { detail: "missing child segment" },
                { loc, filename: this.#filename },
            );
        }

        const existing = array.values[index];
        const child = getOrCreateContainer(existing, childSegment, loc);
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
        const { segments, op, value, scope, loc } = assignment;
        const first = segments[0];
        if (first?.type !== "variableKey") {
            throw new BconfError(
                ErrorCode.EVAL_INVALID_VARIABLE_PATH,
                {},
                { loc, filename: this.#filename },
            );
        }

        const own = scope.variables.get(first.name);
        const existing = own ?? scope.get(first.name);

        if (segments.length === 1) {
            if (own?.isConstant) {
                throw new BconfError(
                    ErrorCode.EVAL_REASSIGN_CONSTANT,
                    { name: first.name },
                    { loc: first.loc, filename: this.#filename },
                );
            }

            if (op === "<<") {
                if (own !== undefined && own.value.type === "array") {
                    own.value.values.push(value);
                    return;
                }

                const values =
                    existing?.value.type === "array"
                        ? [.../** @type {EvaluatedValue[]} */ (existing.value.values), value]
                        : [value];
                scope.set(first.name, createArrayLiteralNode(values, loc), first.isConstant);
                return;
            }

            scope.set(first.name, value, first.isConstant);
            return;
        }

        if (existing === undefined) {
            throw new BconfError(
                ErrorCode.EVAL_UNDEFINED_VARIABLE,
                { name: first.name },
                { loc: first.loc, filename: this.#filename },
            );
        }

        if (existing.isConstant) {
            throw new BconfError(
                ErrorCode.EVAL_MODIFY_CONSTANT,
                { name: first.name },
                { loc: first.loc, filename: this.#filename },
            );
        }

        // A variable in this scope owns its value, so paths and appends mutate it in place. A
        // variable inherited from a parent scope must be copied to shadow it in this scope.
        if (own !== undefined) {
            await this.#assignInValue(own.value, { ...assignment, segmentIndex: 1 });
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
                throw new BconfError(
                    ErrorCode.EVAL_QUOTED_KEY_EMPTY,
                    {},
                    { loc: segment.loc, filename: this.#filename },
                );
            }
            return name;
        }

        if (segment.type === "variableKey") {
            throw new BconfError(
                ErrorCode.EVAL_VARIABLE_KEY_NOT_OUTPUT,
                {},
                { loc: segment.loc, filename: this.#filename },
            );
        }

        if (segment.type === "badExpression") {
            throw new BconfError(
                ErrorCode.EVAL_INVALID_SYNTAX,
                {},
                { loc: segment.loc, filename: this.#filename },
            );
        }

        throw new BconfError(
            ErrorCode.EVAL_INVALID_KEY_COMPONENT,
            { type: segment.type },
            { loc: segment.loc, filename: this.#filename },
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
                const copy = createArrayLiteralNode([], value.loc);
                seen.set(value, copy);
                copy.values = /** @type {EvaluatedValue[]} */ (value.values).map((item) =>
                    this.#cloneValue(item, seen, preserveBlockScopes),
                );
                return copy;
            }
            case "block": {
                const copy = createBlockLiteralNode([], value.loc);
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
            default: {
                const unknownValue = /** @type {{ type?: string; loc?: SourceLocation }} */ (value);
                throw new BconfError(
                    ErrorCode.EVAL_UNSUPPORTED_VALUE,
                    { type: unknownValue.type },
                    { loc: unknownValue.loc, filename: this.#filename },
                );
            }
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
            createKeyPathNode(cloneKeySegments(statement.path.segments), statement.path.loc),
            statement.op,
            this.#cloneValue(
                /** @type {EvaluatedValue} */ (statement.value),
                seen,
                preserveBlockScopes,
            ),
            statement.loc,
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
 * @param {SourceLocation} loc
 * @param {KeyValueNode} [existing] Entry already found for `name`
 */
function setBlockEntry(block, name, value, loc, existing = findBlockEntry(block, name)) {
    if (existing !== undefined) {
        existing.value = value;
        return;
    }

    const statement = createKeyValueNode(
        createKeyPathNode([createIdentifierNode(name, loc)], loc),
        "=",
        value,
        loc,
    );
    block.body.push(statement);

    const index = blockEntryIndexes.get(block);
    if (index !== undefined) {
        index.entries.set(name, statement);
        index.length = block.body.length;
    }
}

/**
 * @param {BlockLiteralNode} block
 * @param {string} name
 * @param {AssignmentOperator} op
 * @param {EvaluatedValue} value
 * @param {SourceLocation} loc
 */
function applyBlockAssignment(block, name, op, value, loc) {
    const existing = findBlockEntry(block, name);

    if (op === "<<") {
        if (existing?.value.type === "array") {
            existing.value.values.push(value);
        } else {
            setBlockEntry(block, name, createArrayLiteralNode([value], loc), loc, existing);
        }
        return;
    }

    setBlockEntry(block, name, value, loc, existing);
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
 * @param {Expression | undefined} existing
 * @param {KeyComponent} nextSegment
 * @param {SourceLocation} loc
 * @returns {BlockLiteralNode | ArrayLiteralNode}
 */
function getOrCreateContainer(existing, nextSegment, loc) {
    if (nextSegment.type === "indexKey") {
        return existing?.type === "array" ? existing : createArrayLiteralNode([], loc);
    }

    return existing?.type === "block" ? existing : createBlockLiteralNode([], loc);
}

/**
 * @param {string} source
 * @param {SourceLocation} [loc]
 * @returns {KeyPathNode}
 */
function parseKeyPath(source, loc) {
    let document;
    try {
        document = parse(`${source} = null`).document;
    } catch (error) {
        throw new BconfError(
            ErrorCode.EVAL_KEY_PATH_SOURCE_INVALID,
            {
                path: source,
                detail:
                    error instanceof BconfError
                        ? error.reason
                        : error instanceof Error
                          ? error.message
                          : String(error),
            },
            { loc, cause: error },
        );
    }

    const statement = document.body[0];
    if (
        document.body.length !== 1 ||
        statement?.type !== "keyValue" ||
        statement.value.type !== "null" ||
        statement.value.loc.offset !== source.length + 3
    ) {
        throw new BconfError(ErrorCode.EVAL_KEY_PATH_SOURCE_INVALID, { path: source }, { loc });
    }

    return statement.path;
}

/**
 * @param {string | KeyPathNode} path
 * @returns {string}
 */
function describeKeyPath(path) {
    if (typeof path === "string") {
        return path;
    }

    return path.segments
        .map((segment) => {
            if (segment.type === "indexKey") {
                return `[${segment.index}]`;
            }

            if (segment.type === "string" || segment.type === "badExpression") {
                return "?";
            }

            return segment.name;
        })
        .join(".");
}
