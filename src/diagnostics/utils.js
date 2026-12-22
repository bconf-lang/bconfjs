/** @import {Token} from "../lexer/index.d.ts" */

/** @type {Record<string, string>} */
const ESCAPES = { "\\": "\\\\", "`": "\\`", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

/**
 * Escapes a literal so it can be embedded in a single-line error message without introducing
 * newlines, control characters, or backticks.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function quoteLiteral(value) {
    const escaped = String(value).replaceAll(
        // oxlint-disable-next-line no-control-regex -- these are what it escapes
        /[\\`\u0000-\u001f\u007f-\u009f]/g,
        (char) => ESCAPES[char] ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    return `\`${escaped}\``;
}

/** @type {Partial<Record<Token["type"], string>>} What comes before the text of a token */
const TOKEN_LABELS = {
    Illegal: "illegal character ",
    Text: "text ",
    EscapeSequence: "escape sequence ",
    Identifier: "identifier ",
    Word: "word ",
    Variable: "variable ",
    Directive: "directive ",
    Boolean: "boolean ",
    Integer: "number ",
    Float: "number ",
};

/**
 * Turns a token into a human-readable fragment for error messages.
 *
 * @param {Token} token
 * @returns {string}
 */
export function describeToken({ type, literal }) {
    switch (type) {
        case "EOF":
            return "end of input";
        case "Newline":
            return "a newline";
        case "Comment":
            return "a comment";
        case "Null":
            return "null";
        case "DoubleQuote":
        case "TripleQuote":
        case "SingleQuote":
        case "TripleSingleQuote":
            return "a string";
        default:
            return `${TOKEN_LABELS[type] ?? ""}${quoteLiteral(literal)}`;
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
