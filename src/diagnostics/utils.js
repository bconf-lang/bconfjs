/**
 * @import {EvaluatedValue} from "../types/evaluation.js"
 * @import {Token} from "../types/tokens.js"
 * @import {ErrorCodeValue} from "./constants.js"
 */
import { ERROR_CODE_VALUES } from "./constants.js";

/**
 * Escapes a literal so it can be embedded in a single-line error message without introducing
 * newlines, control characters, or backticks.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function quoteLiteral(value) {
    let escaped = "";

    for (const char of String(value)) {
        switch (char) {
            case "\\":
                escaped += "\\\\";
                break;
            case "`":
                escaped += "\\`";
                break;
            case "\n":
                escaped += "\\n";
                break;
            case "\r":
                escaped += "\\r";
                break;
            case "\t":
                escaped += "\\t";
                break;
            default: {
                const codePoint = char.codePointAt(0) ?? 0;
                if (codePoint < 0x20 || codePoint === 0x7f) {
                    escaped += `\\u${codePoint.toString(16).padStart(4, "0")}`;
                } else {
                    escaped += char;
                }
            }
        }
    }

    return `\`${escaped}\``;
}

/**
 * Turns a token into a human-readable fragment for error messages.
 *
 * @param {Token | undefined | null} token
 * @returns {string}
 */
export function describeToken(token) {
    if (token === undefined || token === null) {
        return "end of input";
    }

    switch (token.type) {
        case "EOF":
            return "end of input";
        case "Illegal":
            return `illegal character ${quoteLiteral(token.literal)}`;
        case "Newline":
            return "a newline";
        case "Text":
            return `text ${quoteLiteral(token.literal)}`;
        case "Comment":
            return "a comment";
        case "DoubleQuote":
        case "TripleQuote":
            return "a string";
        case "EscapeSequence":
            return `escape sequence ${quoteLiteral(token.literal)}`;
        case "Identifier":
            return `identifier ${quoteLiteral(token.literal)}`;
        case "MutableVar":
        case "ConstantVar":
            return `variable ${quoteLiteral(token.literal)}`;
        case "Directive":
            return `directive ${quoteLiteral(token.literal)}`;
        case "Boolean":
            return `boolean ${quoteLiteral(token.literal)}`;
        case "Null":
            return "null";
        case "Integer":
        case "Float":
            return `number ${quoteLiteral(token.literal)}`;
        default:
            return quoteLiteral(token.literal);
    }
}

/**
 * Turns an evaluated value into a human-readable fragment.
 *
 * @param {EvaluatedValue | undefined | null} value
 * @returns {string}
 */
export function describeValue(value) {
    if (value === undefined) {
        return "no value";
    }

    if (value === null) {
        return "null";
    }

    switch (value.type) {
        case "string":
            return "a string";
        case "int":
            return `int (${value.value})`;
        case "float":
            return `float (${value.value})`;
        case "boolean":
            return `boolean (${value.value})`;
        case "null":
            return "null";
        case "array":
            return "an array";
        case "block":
            return "a block";
        default: {
            const unknownValue = /** @type {{ type?: string }} */ (value);
            return `a value of type ${quoteLiteral(unknownValue.type ?? typeof unknownValue)}`;
        }
    }
}

/**
 * @param {unknown} value
 * @returns {value is ErrorCodeValue}
 */
export function isErrorCode(value) {
    return typeof value === "string" && ERROR_CODE_VALUES.has(value);
}
