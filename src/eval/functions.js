/**
 * @import {
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   ModifierNode,
 *   Statement
 * } from "../parser/ast.d.ts"
 * @import {
 *   Call,
 *   InternalDirective,
 *   InternalModifierFn,
 *   Value
 * } from "./internal.d.ts"
 * @import {Scope} from "./scope.js"
 * @import {
 *   DirectiveDefinition,
 *   FunctionContext,
 *   MaybePromise,
 *   ModifierFn
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { evaluateCustomNode, invalidResult, lookup } from "./evaluate.js";
import { BlockValue, fromPlain, toNode, toPlain } from "./values.js";

/** @type {WeakMap<FunctionContext, Call>} */
const calls = new WeakMap();

/**
 * Makes a custom modifier callable like a built-in one. It takes and returns plain values.
 *
 * @param {ModifierFn} modifier
 * @returns {InternalModifierFn}
 */
export function adaptModifier(modifier) {
    return async (args, { node, scope }) => {
        const result = await callCustom(node, scope, () =>
            modifier(args.map(toPlain), functionContext(node, scope)),
        );

        return fromPlain(result, (actual) => invalidResult(node, "a plain value", actual, scope));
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
    const directive = typeof definition === "function" ? definition : definition.run;
    const discardable =
        typeof definition === "function" ? false : (definition.discardable ?? false);

    return {
        discardable,
        run: async (args, { node, scope }) => {
            // Custom directives are plain JavaScript, so they can return anything.
            const returned =
                /** @type {Statement | Expression | DocumentNode | BlockValue | null | undefined} */ (
                    await callCustom(node, scope, () =>
                        directive(args, functionContext(node, scope)),
                    )
                );

            if (returned instanceof BlockValue) {
                return returned;
            }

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

                    throw invalidResult(
                        node,
                        "a primitive, block, array, document, or nothing",
                        returned === null
                            ? "null"
                            : (returned.type ?? `a value of type \`${typeof returned}\``),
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
    /** @type {FunctionContext} */
    const context = {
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
            const value = await lookup(path, { node, scope });
            return value === undefined ? undefined : toPlain(value);
        },
        evaluate: async (value) => toNode(await evaluateCustomNode(value, node, scope), node.start),
        resolve: async (value) => toPlain(await evaluateCustomNode(value, node, scope)),
        toNode: (value) =>
            toNode(
                fromPlain(value, (actual) => invalidResult(node, "a plain value", actual, scope)),
                node.start,
            ),
    };
    calls.set(context, { node, scope });
    return context;
}

/**
 * The internal call behind a function context, for directives that ship with the package.
 *
 * @param {FunctionContext} context
 * @returns {Call}
 */
export function internalCall(context) {
    const call = calls.get(context);
    if (call === undefined) {
        throw new Error("Not a bconf function context");
    }
    return call;
}
