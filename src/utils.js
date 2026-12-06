/**
 * @import {
 *   KeyComponent,
 *   KeyValueNode,
 *   StringLiteralNode
 * } from "./ast/nodes.d.ts"
 * @import {EvaluatedValue} from "./types/evaluation.js"
 */

import { ErrorCode, EvaluationError } from "./diagnostics/errors.js";

export const VALID_INT_REGEX = /[+-]?(?:0|[1-9]\d*(?:_\d+)*)/;
export const VALID_NUMBER_REGEX = new RegExp(
    `^${VALID_INT_REGEX.source}(?:\\.\\d+(?:_\\d+)*)?(?:[eE]${VALID_INT_REGEX.source})?$`,
);

/**
 * @param {string} source
 * @returns {boolean}
 */
export function isFloatNumberSource(source) {
    return /[.eE]/.test(source);
}

/**
 * @param {string} source
 * @returns {number}
 */
export function parseNumericLiteral(source) {
    return Number(source.replaceAll("_", ""));
}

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
                throw new EvaluationError(
                    ErrorCode.EVAL_UNSUPPORTED_STRING_CHUNK,
                    { type: chunk.type },
                    { loc: chunk.loc },
                );
        }
    }

    return result;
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

    throw new EvaluationError(
        ErrorCode.EVAL_INVALID_KEY_COMPONENT,
        { type: component.type },
        { loc: component.loc },
    );
}

/**
 * @param {KeyValueNode} statement
 * @returns {boolean}
 */
export function isVariableShorthand(statement) {
    return (
        statement.value.type === "boolean" &&
        statement.value.value &&
        statement.value.loc.offset === statement.path.loc.offset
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
