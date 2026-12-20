/** @import {Token} from "../lexer/index.d.ts" */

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
                if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) {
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
 * @param {Token} token
 * @returns {string}
 */
export function describeToken(token) {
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
        case "SingleQuote":
        case "TripleSingleQuote":
            return "a string";
        case "EscapeSequence":
            return `escape sequence ${quoteLiteral(token.literal)}`;
        case "Identifier":
            return `identifier ${quoteLiteral(token.literal)}`;
        case "Word":
            return `word ${quoteLiteral(token.literal)}`;
        case "Variable":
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
 * Describes an AST node.
 *
 * @param {{ type: string; value?: unknown; text?: string }} node
 * @returns {string}
 */
export function describeNode({ type, value, text }) {
    switch (type) {
        case "null":
            return "null";
        case "string":
            return "a string";
        case "array":
            return "an array";
        case "block":
            return "a block";
        case "int":
        case "float":
        case "boolean":
            return `${type} (${String(value)})`;
        case "word":
            return `word ${quoteLiteral(text)}`;
        default:
            return `a value of type ${quoteLiteral(type)}`;
    }
}
