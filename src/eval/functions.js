/**
 * @import {
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   ModifierNode,
 *   Statement
 * } from "../parser/ast.d.ts"
 * @import {
 *   InternalDirectiveFn,
 *   InternalModifierFn,
 *   Value
 * } from "./internal.d.ts"
 * @import {Scope} from "./scope.js"
 * @import {
 *   DirectiveContext,
 *   DirectiveFn,
 *   EvaluatedValue,
 *   FunctionContext,
 *   MaybePromise,
 *   ModifierContext,
 *   ModifierFn
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { evaluate, invalidResult, lookup } from "./evaluate.js";
import { fromPlain, toNode, toPlain } from "./values.js";

/**
 * Makes a custom modifier callable like a built-in one. It takes and returns plain values.
 *
 * @param {ModifierFn} modifier
 * @returns {InternalModifierFn}
 */
export function adaptModifier(modifier) {
    return async (args, { node, scope }) => {
        const result = await callCustom(node, scope, () =>
            modifier(args.map(toPlain), modifierContext(node, scope, args)),
        );

        return fromPlain(result, (actual) => invalidResult(node, "a plain value", actual, scope));
    };
}

/**
 * Makes a custom directive callable like a built-in one. It takes and returns nodes, which can have
 * dynamic parts that are evaluated in the scope of the call.
 *
 * @param {DirectiveFn} directive
 * @returns {InternalDirectiveFn}
 */
export function adaptDirective(directive) {
    return async (args, { node, scope }) => {
        // Custom directives are plain JavaScript, so they can return anything.
        const returned = /** @type {Statement | Expression | DocumentNode | null | undefined} */ (
            await callCustom(node, scope, () => directive(args, directiveContext(node, scope)))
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

                throw invalidResult(
                    node,
                    "a primitive, block, array, document, or nothing",
                    returned === null
                        ? "null"
                        : (returned.type ?? `a value of type \`${typeof returned}\``),
                    scope,
                );
        }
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
 * Context members shared by custom modifiers and directives, except for `loc`. That one is a
 * getter, so calls that never read it compute no location, and copying it would run it.
 *
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @returns {Omit<FunctionContext, "loc">}
 */
function functionContext(node, scope) {
    const { evaluator, filename } = scope.source;

    return {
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
    };
}

/**
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @param {Value[]} args
 * @returns {ModifierContext}
 */
function modifierContext(node, scope, args) {
    /** @type {EvaluatedValue[] | undefined} */
    let nodes;

    return {
        get loc() {
            return scope.at(node);
        },
        ...functionContext(node, scope),
        get args() {
            return (nodes ??= args.map((value) => toNode(value, node.start)));
        },
    };
}

/**
 * @param {ModifierNode | DirectiveNode} node
 * @param {Scope} scope
 * @returns {DirectiveContext}
 */
function directiveContext(node, scope) {
    return {
        get loc() {
            return scope.at(node);
        },
        ...functionContext(node, scope),
        evaluate: async (expression) => toNode(await evaluate(expression, scope), node.start),
        resolve: async (expression) => toPlain(await evaluate(expression, scope)),
        toNode: (value) =>
            toNode(
                fromPlain(value, (actual) => invalidResult(node, "a plain value", actual, scope)),
                node.start,
            ),
    };
}
