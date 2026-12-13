/**
 * @import {
 *   KeyComponent,
 *   KeyValueNode,
 *   StringLiteralNode
 * } from "../ast/index.d.ts"
 * @import {EvaluatedValue} from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { quoteLiteral } from "../diagnostics/utils.js";

/**
 * @param {StringLiteralNode} value
 * @returns {string}
 */
export function stringValue(value) {
    let result = "";

    for (const chunk of value.chunks) {
        switch (chunk.type) {
            case "textChunk":
                result += chunk.text;
                break;
            case "escapeSequenceChunk":
                result += chunk.value;
                break;
            default:
                throw new BconfError("eval.invalid-node", {
                    detail: `unresolved string chunk of type ${quoteLiteral(chunk.type)}`,
                });
        }
    }

    return result;
}

/**
 * @param {StringLiteralNode} node
 * @returns {boolean} Whether `stringValue` can read the node without evaluating it first
 */
export function isResolvedString(node) {
    return node.chunks.every(
        (chunk) => chunk.type === "textChunk" || chunk.type === "escapeSequenceChunk",
    );
}

/**
 * @param {KeyComponent} component
 * @returns {string}
 */
export function keyComponentName(component) {
    if (component.type === "identifier" || component.type === "variableKey") {
        return component.name;
    }

    if (component.type === "string") {
        return stringValue(component);
    }

    throw new BconfError("eval.invalid-node", {
        detail: `invalid key component of type ${quoteLiteral(component.type)}`,
    });
}

/**
 * @param {KeyValueNode} statement
 * @returns {boolean}
 */
export function isVariableShorthand(statement) {
    return (
        statement.value.type === "boolean" &&
        statement.value.value &&
        statement.value.start === statement.path.start
    );
}

/**
 * @param {EvaluatedValue} value
 * @returns {string | undefined}
 */
export function primitiveToString(value) {
    switch (value.type) {
        case "string":
            return stringValue(value);
        case "int":
            return String(value.value);
        case "float": {
            if (Object.is(value.value, -0)) {
                return "-0.0";
            }

            const text = String(value.value);
            if (text.includes(".") || /[eE]/.test(text)) {
                return text;
            }

            return `${text}.0`;
        }
        case "boolean":
            return value.value ? "true" : "false";
        case "null":
            return "null";
        default:
            return undefined;
    }
}
