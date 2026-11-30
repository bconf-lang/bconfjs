/* oxlint-disable no-await-in-loop -- evaluation is intentionally sequential to preserve document order */
/**
 * @import {
 *   ArrayLiteralNode,
 *   AssignmentOperator,
 *   BlockLiteralNode,
 *   DirectiveFn,
 *   DirectiveNode,
 *   DirectiveResult,
 *   DocumentNode,
 *   EvaluatedValue,
 *   EvaluationContext,
 *   EvaluatorOpts,
 *   ExportedVariable,
 *   Expression,
 *   FileEvaluation,
 *   FileLoader,
 *   KeyComponent,
 *   KeyPathNode,
 *   KeyValueNode,
 *   LoadedFile,
 *   ModifierFn,
 *   ModifierNode,
 *   ResolvedValue,
 *   ResolverNode,
 *   SourceLocation,
 *   SpreadNode,
 *   Statement,
 *   StringLiteralNode,
 *   VariablePathNode
 * } from "./types.js"
 */

import { parse } from "./parser.js";
import {
    createArrayLiteralNode,
    createBlockLiteralNode,
    createIdentifierNode,
    createKeyPathNode,
    createKeyValueNode,
    createNullLiteralNode,
    createStringLiteralNode,
    createTextChunk,
} from "./nodes.js";
import { builtinDirectives, builtinModifiers } from "./builtins.js";
import { EvaluationError } from "./errors.js";
import { isVariableShorthand, keyComponentName, primitiveToString, stringValue } from "./utils.js";

export { EvaluationError } from "./errors.js";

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
                if (segment === undefined || segment.type === "index") {
                    continue;
                }

                result[keyComponentName(segment)] = toResolvedValue(
                    /** @type {EvaluatedValue} */ (statement.value),
                );
            }

            return result;
        }
        default:
            throw new EvaluationError("Unsupported value");
    }
}

/**
 * @param {Expression} value
 * @returns {value is EvaluatedValue}
 */
function isEvaluatedValue(value) {
    switch (value.type) {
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
    /** @type {FileLoader | undefined} */ #loadFile;
    /** @type {Record<string, string | undefined>} */ #env;
    /** @type {Record<string, unknown>} */ #state;
    /** @type {WeakMap<BlockLiteralNode, Scope>} */ #blockScopes = new WeakMap();
    /** @type {Map<string, DocumentNode>} */ #documentCache = new Map();
    /** @type {string[]} */ #evaluationStack = [];

    /** @param {EvaluatorOpts} [opts] */
    constructor(opts = {}) {
        this.#modifiers = { ...builtinModifiers, ...opts.modifiers };
        this.#directives = { ...builtinDirectives, ...opts.directives };
        this.#loadFile = opts.loadFile;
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
     * @returns {Promise<{ file: LoadedFile; document: DocumentNode }>}
     */
    async loadAndParse(specifier, from) {
        if (this.#loadFile === undefined) {
            throw new EvaluationError("No file loader is configured");
        }

        const file = await this.#loadFile(specifier, from);
        let document = this.#documentCache.get(file.id);

        if (document === undefined) {
            document = parse(file.source);
            this.#documentCache.set(file.id, document);
        }

        return { file, document };
    }

    /**
     * @param {string} id
     * @returns {boolean}
     */
    isEvaluating(id) {
        return this.#evaluationStack.includes(id);
    }

    /** @param {string} id */
    enterFile(id) {
        this.#evaluationStack.push(id);
    }

    leaveFile() {
        this.#evaluationStack.pop();
    }
}

export class Evaluator {
    /** @type {EvaluationRuntime} */ #runtime;
    /** @type {string | undefined} */ #filename;
    /** @type {BlockLiteralNode} */ #root;
    /** @type {Scope} */ #scope;
    /** @type {Map<string, ExportedVariable>} */ exports = new Map();

    /**
     * @param {EvaluatorOpts} [opts]
     * @param {EvaluationRuntime} [runtime]
     */
    constructor(opts = {}, runtime) {
        this.#runtime = runtime ?? new EvaluationRuntime(opts);
        this.#filename = opts.filename;
        this.#root = createBlockLiteralNode([], { offset: 0, row: 1, col: 0 });
        this.#scope = new Scope();
        this.#runtime.setBlockScope(this.#root, this.#scope);
    }

    /** @returns {Record<string, string | undefined>} */
    get env() {
        return this.#runtime.env;
    }

    /**
     * @param {DocumentNode} document
     * @returns {Promise<ResolvedValue>}
     */
    async evaluate(document) {
        return toResolvedValue(await this.#evaluateDocument(document));
    }

    /**
     * @param {DocumentNode} document
     * @returns {Promise<BlockLiteralNode>}
     */
    async #evaluateDocument(document) {
        const id = this.#filename;

        if (id !== undefined) {
            if (this.#runtime.isEvaluating(id)) {
                throw new EvaluationError(`Circular file evaluation: ${id}`);
            }

            this.#runtime.enterFile(id);
        }

        try {
            await this.#evaluateStatements(document.body, this.#root, this.#scope);
            return this.#root;
        } finally {
            if (id !== undefined) {
                this.#runtime.leaveFile();
            }
        }
    }

    /**
     * @param {string} specifier
     * @returns {Promise<FileEvaluation>}
     */
    async evaluateFile(specifier) {
        const { file, document } = await this.#runtime.loadAndParse(specifier, this.#filename);
        const evaluator = new Evaluator({ filename: file.id }, this.#runtime);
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
                    throw new EvaluationError("Cannot evaluate invalid syntax", statement.loc);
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
            throw new EvaluationError("Empty key path", statement.loc);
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
            throw new EvaluationError("Block spread source must be a block", statement.source.loc);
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
                segments: structuredClone(statement.path.segments),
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
        const result = await this.#callDirective(statement, scope);

        if (result === undefined) {
            return;
        }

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

        throw new EvaluationError(
            "A statement directive must return a statement, block, document, or no node",
            statement.loc,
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
                return structuredClone(node);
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
                throw new EvaluationError("Unexpected spread in value position", node.loc);
            case "badExpression":
                throw new EvaluationError("Cannot evaluate invalid syntax", node.loc);
            default:
                throw new EvaluationError("Unsupported expression");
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
                        throw new EvaluationError(
                            "Embedded values must resolve to a primitive value",
                            chunk.loc,
                        );
                    }
                    result += text;
                    break;
                }
                case "badExpression":
                    throw new EvaluationError("Cannot evaluate invalid syntax", chunk.loc);
            }
        }

        return createStringLiteralNode([createTextChunk(result, node.loc)], node.isMulti, node.loc);
    }

    /**
     * @param {Expression} source
     * @param {Scope} scope
     * @param {string} message
     * @returns {Promise<EvaluatedValue[]>}
     */
    async #spreadValues(source, scope, message) {
        const value = await this.#evaluateExpression(source, scope);
        if (value.type !== "array") {
            throw new EvaluationError(message, source.loc);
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
                values.push(
                    ...(await this.#spreadValues(
                        item.source,
                        scope,
                        "Array spread source must be an array",
                    )),
                );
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
            throw new EvaluationError("Invalid variable path", node.loc);
        }

        const current = scope.get(first.name);
        if (current === undefined) {
            throw new EvaluationError(`Undefined variable ${first.name}`, first.loc);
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
        if (segment.type === "index") {
            if (value.type !== "array") {
                throw new EvaluationError("Cannot index a non-array value", segment.loc);
            }

            const item = readArrayItem(value, segment.index);
            if (item === undefined) {
                throw new EvaluationError("Array index is out of bounds", segment.loc);
            }

            return item;
        }

        if (value.type !== "block") {
            throw new EvaluationError("Cannot access a property on a non-block value", segment.loc);
        }

        if (segment.type === "variableKey") {
            const blockScope = this.#runtime.getBlockScope(value);
            const entry = blockScope?.get(segment.name);
            if (entry === undefined) {
                throw new EvaluationError(`Undefined block variable ${segment.name}`, segment.loc);
            }
            return entry.value;
        }

        const name = await this.#evaluateKeyName(segment, scope);
        const entry = findBlockEntry(value, name);
        if (entry === undefined) {
            throw new EvaluationError(`Undefined key ${name}`, segment.loc);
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
            throw new EvaluationError(`Unknown modifier ${node.name}`, node.loc);
        }

        /** @type {EvaluatedValue[]} */
        const args = [];

        for (const arg of node.args) {
            if (arg.type === "spread") {
                args.push(
                    ...(await this.#spreadValues(
                        arg.source,
                        scope,
                        "Spread argument must be an array",
                    )),
                );
            } else {
                args.push(await this.#evaluateExpression(arg, scope));
            }
        }

        const context = this.#evaluationContext(node.loc, scope);
        const result = await modifier(args, context);

        if (!isEvaluatedValue(result)) {
            throw new EvaluationError("Modifier returned an invalid value", node.loc);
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
                    throw new EvaluationError("Resolver condition must be a boolean", branch.loc);
                }

                if (!condition.value) {
                    continue;
                }
            }

            return this.#evaluateExpression(/** @type {Expression} */ (branch.value), scope);
        }

        throw new EvaluationError("Resolver did not match any branch", node.loc);
    }

    /**
     * @param {DirectiveNode} node
     * @param {Scope} scope
     * @returns {Promise<EvaluatedValue>}
     */
    async #evaluateDirectiveValue(node, scope) {
        const result = await this.#callDirective(node, scope);

        if (result === undefined) {
            return createNullLiteralNode(node.loc);
        }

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
            throw new EvaluationError("Directive returned an invalid value node", node.loc);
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
            throw new EvaluationError(`Unknown directive ${node.name}`, node.loc);
        }

        return directive(node.args, this.#evaluationContext(node.loc, scope));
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
            fail: (message) => {
                throw new EvaluationError(message, loc);
            },
            evaluate: evaluateNode,
            resolve: evaluateNode,
            resolveKeyPath: (path) => this.#resolveKeyPath(path),
            hasKeyPath: (path) => this.#hasKeyPath(path),
            loadFile: (specifier) =>
                this.#runtime.loadAndParse(specifier, this.#filename).then(({ file }) => file),
            evaluateFile: (specifier) => this.evaluateFile(specifier),
            runVariableDeclarations: (block) => this.#evaluateVariableDeclarations(block, scope),
            getVariable: (name) => scope.get(name),
            exportVariable: (name) => this.#exportVariable(name, scope),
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
     * @returns {void}
     */
    #exportVariable(name, scope) {
        if (this.exports.has(name)) {
            throw new EvaluationError(`Variable ${name} is already exported`);
        }

        const entry = scope.get(name);
        if (entry === undefined) {
            throw new EvaluationError(`Cannot export undefined variable ${name}`);
        }

        this.exports.set(name, {
            value: this.#cloneValue(entry.value),
            isConstant: entry.isConstant,
        });
    }

    /**
     * @param {string | KeyPathNode} path
     * @returns {Promise<EvaluatedValue>}
     */
    async #resolveKeyPath(path) {
        const keyPath = typeof path === "string" ? parseKeyPath(path) : path;
        const value = await this.#findPathValue(this.#root, keyPath.segments, this.#scope);
        if (value === undefined) {
            throw new EvaluationError("Key path does not exist", keyPath.loc);
        }
        return this.#cloneValue(value);
    }

    /**
     * @param {string | KeyPathNode} path
     * @returns {Promise<boolean>}
     */
    async #hasKeyPath(path) {
        const keyPath = typeof path === "string" ? parseKeyPath(path) : path;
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
            if (segment.type === "index") {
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

            if (current.type !== "block" || segment.type === "variableKey") {
                return undefined;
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
        if (segment === undefined || segment.type === "index") {
            throw new EvaluationError("Invalid key path", loc);
        }

        const name = await this.#evaluateKeyName(segment, scope);
        const last = segmentIndex === segments.length - 1;

        if (last) {
            applyBlockAssignment(block, name, op, value, loc);
            return;
        }

        const childSegment = segments[segmentIndex + 1];
        if (childSegment === undefined) {
            throw new EvaluationError("Invalid key path", loc);
        }

        const existing = findBlockEntry(block, name)?.value;
        const child = getOrCreateContainer(existing, childSegment, segment.loc);
        await this.#assignInValue(child, {
            ...assignment,
            segmentIndex: segmentIndex + 1,
        });
        setBlockEntry(block, name, child, segment.loc);
    }

    /**
     * @param {EvaluatedValue} container
     * @param {Assignment} assignment
     * @returns {Promise<void>}
     */
    async #assignInValue(container, assignment) {
        const segment = assignment.segments[assignment.segmentIndex];
        if (segment === undefined) {
            throw new EvaluationError("Invalid key path", assignment.loc);
        }

        if (segment.type === "index") {
            if (container.type !== "array") {
                throw new EvaluationError("Expected an array", segment.loc);
            }

            await this.#assignInArray(container, assignment);
            return;
        }

        if (container.type !== "block") {
            throw new EvaluationError("Expected a block", segment.loc);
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
        if (segment?.type !== "index") {
            throw new EvaluationError("Expected an array index", loc);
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
            throw new EvaluationError("Invalid key path", loc);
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
            throw new EvaluationError("Invalid variable path", loc);
        }

        const existing = scope.get(first.name);

        if (segments.length === 1) {
            if (existing?.isConstant) {
                throw new EvaluationError(`Cannot reassign constant ${first.name}`, loc);
            }

            if (op === "<<") {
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
            throw new EvaluationError(`Undefined variable ${first.name}`, loc);
        }

        if (existing.isConstant) {
            throw new EvaluationError(`Cannot modify constant ${first.name}`, loc);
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
                throw new EvaluationError(
                    "Quoted key cannot resolve to an empty string",
                    segment.loc,
                );
            }
            return name;
        }

        if (segment.type === "variableKey") {
            throw new EvaluationError("Variable keys are not output keys", segment.loc);
        }

        throw new EvaluationError("Invalid key component", segment.loc);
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
                return structuredClone(value);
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
            default:
                throw new EvaluationError("Unsupported value");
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
            createKeyPathNode(structuredClone(statement.path.segments), statement.path.loc),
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
 * @param {BlockLiteralNode} block
 * @param {string} name
 * @returns {KeyValueNode | undefined}
 */
function findBlockEntry(block, name) {
    for (const statement of block.body) {
        if (statement.type !== "keyValue") {
            continue;
        }

        const segment = statement.path.segments[0];
        if (
            segment !== undefined &&
            segment.type !== "index" &&
            keyComponentName(segment) === name
        ) {
            return statement;
        }
    }

    return undefined;
}

/**
 * @param {BlockLiteralNode} block
 * @param {string} name
 * @param {EvaluatedValue} value
 * @param {SourceLocation} loc
 */
function setBlockEntry(block, name, value, loc) {
    const existing = findBlockEntry(block, name);
    if (existing !== undefined) {
        existing.value = value;
        return;
    }

    block.body.push(
        createKeyValueNode(
            createKeyPathNode([createIdentifierNode(name, loc)], loc),
            "=",
            value,
            loc,
        ),
    );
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
            setBlockEntry(block, name, createArrayLiteralNode([value], loc), loc);
        }
        return;
    }

    setBlockEntry(block, name, value, loc);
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
    if (nextSegment.type === "index") {
        return existing?.type === "array" ? existing : createArrayLiteralNode([], loc);
    }

    return existing?.type === "block" ? existing : createBlockLiteralNode([], loc);
}

/**
 * @param {string} source
 * @returns {KeyPathNode}
 */
function parseKeyPath(source) {
    const message = `Invalid key path ${JSON.stringify(source)}`;
    let document;
    try {
        document = parse(`${source} = null`);
    } catch {
        throw new EvaluationError(message);
    }

    const statement = document.body[0];
    if (document.body.length !== 1 || statement?.type !== "keyValue") {
        throw new EvaluationError(message);
    }

    return statement.path;
}

/**
 * @param {DocumentNode} document
 * @param {EvaluatorOpts} [opts]
 * @returns {Promise<ResolvedValue>}
 */
export async function evaluate(document, opts) {
    return new Evaluator(opts).evaluate(document);
}
