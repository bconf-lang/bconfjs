/**
 * @import {
 *   ErrorCode,
 *   RelatedInformation,
 *   SourceLocation
 * } from "../diagnostics/types.d.ts"
 * @import {
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   ModifierNode,
 *   SpreadNode,
 *   Statement,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   Call,
 *   InternalDirectiveFn
 * } from "./internal.d.ts"
 * @import {Scope} from "./scope.js"
 * @import {
 *   DirectiveDefinition,
 *   DirectiveFn,
 *   DirectiveResult,
 *   EvaluatedValue,
 *   EvaluationState,
 *   FunctionContext,
 *   ImportedFile,
 *   MaybePromise,
 *   ModifierFn,
 *   Value,
 *   ValueInput
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { evaluateCustomNode, invalidResult, lookup } from "./evaluate.js";
import { isStackOverflow } from "./scope.js";
import { warn as logWarn } from "./log.js";
import { toNode } from "./operations.js";
import { freeze, isValue, toValue } from "./values.js";

/**
 * Directives that ship with the package outside the core, such as `@type`. They are passed to the
 * `directives` option like custom ones.
 *
 * Temporary: `@type` and `@schema` still run on the internal shape until they move to
 * `FunctionContext`.
 *
 * @type {WeakMap<object, { run: InternalDirectiveFn; discardable: boolean }>}
 */
export const shippedDirectives = new WeakMap();

/**
 * Normalizes a directive definition to the registered shape.
 *
 * @param {DirectiveDefinition} definition
 * @returns {{ run: DirectiveFn; discardable: boolean }}
 */
export function normalizeDirective(definition) {
    const shipped = shippedDirectives.get(definition);
    if (shipped !== undefined) {
        /** @type {DirectiveFn} */
        const run = (args, ctx) => shipped.run(args, internalCall(ctx));
        return { run, discardable: shipped.discardable };
    }

    return typeof definition === "function"
        ? { run: definition, discardable: false }
        : { run: definition.run, discardable: definition.discardable ?? false };
}

/**
 * Whether a function returned something to wait for. Checked before awaiting, because an `await`
 * for every synchronous result would slow evaluation down.
 *
 * @param {unknown} value
 * @returns {value is PromiseLike<unknown>}
 */
export function isThenable(value) {
    return (
        (typeof value === "object" || typeof value === "function") &&
        value !== null &&
        typeof (/** @type {{ then?: unknown }} */ (value).then) === "function"
    );
}

/**
 * Checks what a directive returned.
 *
 * @param {unknown} returned
 * @param {DirectiveNode} node
 * @param {Scope} scope
 * @returns {DirectiveResult}
 */
export function directiveResult(returned, node, scope) {
    if (returned === undefined) {
        return undefined;
    }

    if (isValue(returned)) {
        return toValue(returned, (actual) =>
            invalidResult(node, "a primitive, block, array, document, or nothing", actual, scope),
        );
    }

    const resultNode = /** @type {Statement | Expression | DocumentNode} */ (returned);
    switch (resultNode.type) {
        case "string":
        case "int":
        case "float":
        case "boolean":
        case "null":
        case "array":
        case "block":
        case "doc":
            return resultNode;
        default:
            throw invalidResult(
                node,
                "a primitive, block, array, document, or nothing",
                resultNode.type ?? `a value of type \`${typeof returned}\``,
                scope,
            );
    }
}

/**
 * Reports anything a function throws that is not a bconf error at the call.
 *
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @param {unknown} error
 * @returns {unknown}
 */
export function functionError(node, scope, error) {
    // A stack overflow is the evaluator's limit rather than the function's fault.
    if (error instanceof BconfError || isStackOverflow(error)) {
        return error;
    }

    const kind = node.type === "modifier" ? "Modifier" : "Directive";
    const message = error instanceof Error ? error.message : String(error);
    return new BconfError(
        "eval.function-failed",
        `${kind} ${quoteLiteral(node.name)} threw during evaluation: ${message}`,
        { loc: scope.at(node), cause: error },
    );
}

/**
 * The context passed to every modifier and directive.
 *
 * @implements {FunctionContext}
 */
export class FunctionContextImpl {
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
        return this.#scope.source.evaluator.env;
    }

    /** @returns {EvaluationState} */
    get state() {
        return this.#scope.source.evaluator.state;
    }

    /** @returns {string | undefined} */
    get filename() {
        return this.#scope.source.filename;
    }

    /** @returns {SourceLocation} */
    get loc() {
        return this.#scope.at(this.node);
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
    fail(message, opts) {
        throw new BconfError(opts?.code ?? "eval.custom", message, {
            loc: this.#scope.at(opts?.at ?? this.node),
            related: opts?.related,
            cause: opts?.cause,
        });
    }

    /**
     * @param {string} path
     * @param {{ at?: Expression | SpreadNode | WordNode }} [opts]
     * @returns {Promise<Value | undefined>}
     */
    async lookup(path, opts) {
        // Frozen like every other read, so a function that returns it cannot share live state.
        const value = await lookup(path, this.node, this.#scope, opts?.at);
        return value === undefined ? undefined : freeze(value);
    }

    /**
     * @param {Expression | WordNode | DocumentNode} node
     * @returns {Promise<EvaluatedValue>}
     */
    async evaluate(node) {
        return toNode(await evaluateCustomNode(node, this.node, this.#scope), this.node.start);
    }

    /**
     * @param {Expression | WordNode | DocumentNode} node
     * @returns {Promise<Value>}
     */
    resolve(node) {
        return evaluateCustomNode(node, this.node, this.#scope);
    }

    /**
     * @param {ValueInput} value
     * @returns {EvaluatedValue}
     */
    toNode(value) {
        return toNode(
            toValue(value, (actual) => invalidResult(this.node, "a value", actual, this.#scope)),
            this.node.start,
        );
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
        const scope = this.#scope;
        const file = await scope.source.evaluator.run(
            specifier,
            scope.source,
            () => scope.at(this.node),
            opts?.optional ?? false,
        );
        return file && { block: freeze(file.block), exports: file.exports };
    }

    /**
     * @param {string} message
     * @param {{ once?: boolean }} [opts]
     * @returns {void}
     */
    warn(message, opts) {
        const { source } = this.#scope;
        if (opts?.once) {
            if (source.warned.has(message)) {
                return;
            }
            source.warned.add(message);
        }

        logWarn(source.evaluator, message, source.locate(this.node.start), source.filename);
    }

    /**
     * @param {string} name
     * @param {ValueInput} value
     * @returns {void}
     */
    export(name, value) {
        const { loc } = this;
        if (!name.startsWith("$")) {
            throw new BconfError(
                "eval.function-failed",
                `Expected an export name starting with \`$\` but found ${quoteLiteral(name)}`,
                { loc },
            );
        }

        const exported = toValue(
            value,
            (actual) =>
                new BconfError(
                    "eval.function-failed",
                    `Cannot export ${actual} as ${quoteLiteral(name)}`,
                    { loc },
                ),
        );
        this.#scope.source.exports.set(name, freeze(exported));
    }

    /**
     * Temporary: the internal call shape that `@type` and `@schema` still expect.
     *
     * @param {FunctionContext} ctx
     * @returns {Call}
     */
    static callOf(ctx) {
        if (!(ctx instanceof FunctionContextImpl)) {
            throw new TypeError("Expected a bconf function context");
        }

        return { node: ctx.node, scope: ctx.#scope };
    }
}

/**
 * Temporary: exposes `{ node, scope }` to the `@type` and `@schema` bridge.
 *
 * @param {FunctionContext} ctx
 * @returns {Call}
 */
function internalCall(ctx) {
    return FunctionContextImpl.callOf(ctx);
}
