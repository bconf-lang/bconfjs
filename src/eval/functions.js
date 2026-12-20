/**
 * @import {
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   ModifierNode,
 *   Statement
 * } from "../parser/ast.d.ts"
 * @import {
 *   InternalDirective,
 *   InternalModifierFn
 * } from "./internal.d.ts"
 * @import {Scope} from "./scope.js"
 * @import {
 *   DirectiveDefinition,
 *   FunctionContext,
 *   MaybePromise,
 *   ModifierFn,
 *   Value
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { evaluateCustomNode, invalidResult, lookup } from "./evaluate.js";
import { toNode } from "./operations.js";
import { freeze, isValue, toValue } from "./values.js";

/**
 * Directives that ship with the package outside the core, such as `@type`. They are passed to the
 * `directives` option like custom ones, but run like built-ins.
 *
 * @type {WeakMap<object, InternalDirective>}
 */
export const shippedDirectives = new WeakMap();

/**
 * Makes a custom modifier callable like a built-in one. It takes and returns runtime values; plain
 * values returned are converted.
 *
 * @param {ModifierFn} modifier
 * @returns {InternalModifierFn}
 */
export function adaptModifier(modifier) {
    return async (args, { node, scope }) => {
        const result = await callCustom(node, scope, () =>
            modifier(args, functionContext(node, scope)),
        );

        return toValue(result, (actual) => invalidResult(node, "a value", actual, scope));
    };
}

/**
 * Makes a custom directive callable like a built-in one. It takes and returns nodes, which can have
 * dynamic parts that are evaluated in the scope of the call.
 *
 * @param {DirectiveDefinition} definition
 * @returns {InternalDirective}
 */
export function adaptDirective(definition) {
    const shipped = shippedDirectives.get(definition);
    if (shipped !== undefined) {
        return shipped;
    }

    const directive = typeof definition === "function" ? definition : definition.run;
    const discardable =
        typeof definition === "function" ? false : (definition.discardable ?? false);

    return {
        discardable,
        run: async (args, { node, scope }) => {
            // Custom directives are plain JavaScript, so they can return anything.
            const returned =
                /** @type {Statement | Expression | DocumentNode | Value | undefined} */ (
                    await callCustom(node, scope, () =>
                        directive(args, functionContext(node, scope)),
                    )
                );

            if (returned === undefined) {
                return undefined;
            }

            if (isValue(returned)) {
                return toValue(returned, (actual) =>
                    invalidResult(
                        node,
                        "a primitive, block, array, document, or nothing",
                        actual,
                        scope,
                    ),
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
        },
    };
}

/**
 * Calls a custom function. Anything it throws that is not a bconf error, such as the one from
 * `ctx.fail`, is reported at the call.
 *
 * @template T
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @param {() => MaybePromise<T>} call
 * @returns {Promise<T>}
 */
async function callCustom(node, scope, call) {
    try {
        return await call();
    } catch (error) {
        if (error instanceof BconfError) {
            throw error;
        }

        const kind = node.type === "modifier" ? "Modifier" : "Directive";
        const message = error instanceof Error ? error.message : String(error);
        throw new BconfError(
            "eval.function-failed",
            `${kind} ${quoteLiteral(node.name)} threw during evaluation: ${message}`,
            { loc: scope.at(node), cause: error },
        );
    }
}

/**
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @returns {FunctionContext}
 */
function functionContext(node, scope) {
    const { evaluator, filename } = scope.source;

    return {
        // A getter, so that calls which never read it compute no location.
        get loc() {
            return scope.at(node);
        },
        env: evaluator.env,
        state: evaluator.state,
        filename,
        fail: (message, opts) => {
            throw new BconfError("eval.custom", message, { loc: scope.at(node), ...opts });
        },
        lookup: async (path) => {
            // Frozen like every other read, so a function that returns it cannot share live state.
            const value = await lookup(path, { node, scope });
            return value === undefined ? undefined : freeze(value);
        },
        evaluate: async (value) => toNode(await evaluateCustomNode(value, node, scope), node.start),
        resolve: (value) => evaluateCustomNode(value, node, scope),
        toNode: (value) =>
            toNode(
                toValue(value, (actual) => invalidResult(node, "a value", actual, scope)),
                node.start,
            ),
    };
}
