/** @import {Literal} from "./internal.d.ts" */

const VALID_INT_REGEX = /[+-]?(?:0|[1-9]\d*(?:_\d+)*)/;

export const VALID_NUMBER_REGEX = new RegExp(
    `^${VALID_INT_REGEX.source}(?:\\.\\d+(?:_\\d+)*)?(?:[eE][+-]?\\d+(?:_\\d+)*)?$`,
);

const UNICODE_NON_IDENTIFIER = /[\p{White_Space}\p{Default_Ignorable_Code_Point}]/u;

/**
 * Whether a code point can be part of an identifier: a printable character that is not whitespace,
 * a default ignorable code point, or one of the reserved characters.
 *
 * @param {number} codepoint
 * @returns {boolean}
 */
export function isIdentifierChar(codepoint) {
    if (codepoint < 0x80) {
        return (
            codepoint === 0x21 /** ! */ ||
            (codepoint >= 0x25 /** % */ && codepoint <= 0x26) /** & */ ||
            (codepoint >= 0x2a /** * */ && codepoint <= 0x2b) /** + */ ||
            codepoint === 0x2d /** - */ ||
            (codepoint >= 0x30 /** 0 */ && codepoint <= 0x39) /** 9 */ ||
            (codepoint >= 0x41 /** A */ && codepoint <= 0x5a) /** Z */ ||
            (codepoint >= 0x5e /** ^ */ && codepoint <= 0x5f) /** _ */ ||
            (codepoint >= 0x61 /** A */ && codepoint <= 0x7a) /** Z */ ||
            codepoint === 0x7e /** ~ */
        );
    }

    return (
        codepoint >= 0xa0 &&
        (codepoint < 0xd800 || codepoint > 0xdfff) &&
        !UNICODE_NON_IDENTIFIER.test(String.fromCodePoint(codepoint))
    );
}

/**
 * @param {string} source
 * @returns {boolean}
 */
export function isFloatNumberSource(source) {
    return /[.eE]/.test(source);
}

/**
 * @param {string} source
 * @returns {number} Infinite if it is too large. Adding 0 removes the sign of zero.
 */
export function parseNumericLiteral(source) {
    return Number(source.replaceAll("_", "")) + 0;
}

/**
 * @param {string} source
 * @returns {number | bigint | undefined} `undefined` if it does not fit in 64 bits
 */
export function parseIntegerLiteral(source) {
    const value = parseNumericLiteral(source);

    // Only an integer that a number rounds is worth reading again. `BigInt` is slow for very long
    // ones, and does not accept a leading `+`.
    return Number.isSafeInteger(value) || Math.abs(value) > 2 ** 63
        ? toInteger(value)
        : toInteger(BigInt(source.replaceAll(/[+_]/g, "")));
}

/**
 * Integers are numbers while those are exact, and bigints beyond that.
 *
 * @param {number | bigint} value
 * @returns {number | bigint | undefined} `undefined` if it is not whole or does not fit in 64 bits
 */
export function toInteger(value) {
    if (typeof value !== "bigint" && !Number.isInteger(value)) {
        return undefined;
    }

    const number = Number(value);
    if (Number.isSafeInteger(number)) {
        return number + 0;
    }

    const integer = BigInt(value);
    return BigInt.asIntN(64, integer) === integer ? integer : undefined;
}

/**
 * What kind of literal text is written as, without reading its value. A number that is out of range
 * still counts as `"int"` or `"float"`.
 *
 * @param {string} text
 * @returns {"boolean" | "null" | "int" | "float" | undefined} `undefined` if it is not a literal
 */
export function literalKind(text) {
    switch (text) {
        case "true":
        case "false":
            return "boolean";
        case "null":
            return "null";
    }

    // Numbers start with a sign or digit, so most text skips the slower regex.
    if (!(text.charCodeAt(0) <= 0x39) || !VALID_NUMBER_REGEX.test(text)) {
        return undefined;
    }

    return isFloatNumberSource(text) ? "float" : "int";
}

/**
 * Reads literal text as a boolean, null, number, or an out-of-range number.
 *
 * @param {string} text
 * @returns {Literal | undefined} `undefined` if the text is not a literal
 */
export function classifyLiteral(text) {
    switch (literalKind(text)) {
        case "boolean":
            return { type: "boolean", value: text === "true" };
        case "null":
            return { type: "null" };
        case "float":
            return readNumberLiteral(text, true);
        case "int":
            return readNumberLiteral(text, false);
        default:
            return undefined;
    }
}

/**
 * Reads text that is already known to be a number literal.
 *
 * @param {string} text
 * @param {boolean} isFloat
 * @returns {Literal}
 */
export function readNumberLiteral(text, isFloat) {
    if (isFloat) {
        const value = parseNumericLiteral(text);
        return Number.isFinite(value)
            ? { type: "float", value }
            : { type: "out-of-range", isFloat };
    }

    const value = parseIntegerLiteral(text);
    return value === undefined ? { type: "out-of-range", isFloat } : { type: "int", value };
}

/**
 * @param {number} codepoint
 * @returns {boolean}
 */
export function isWordChar(codepoint) {
    return (
        codepoint === 0x23 /** #  */ ||
        codepoint === 0x2e /** . */ ||
        codepoint === 0x2f /** / */ ||
        codepoint === 0x3a /** : */ ||
        (codepoint >= 0x3c /** < */ && codepoint <= 0x40) /** @ */ ||
        isIdentifierChar(codepoint)
    );
}

/**
 * Whether a word starts at `offset`. `@` starts a directive, `=`, `?=`, and `...` cannot start a
 * word, and `//` starts a comment.
 *
 * @param {string} source
 * @param {number} offset
 * @returns {boolean}
 */
export function isWordStart(source, offset) {
    const char = source.codePointAt(offset);

    if (char === undefined || !isWordChar(char)) {
        return false;
    }

    switch (char) {
        case 0x40: // @
        case 0x3d: // =
            return false;
        case 0x3f: // ?
            return source.codePointAt(offset + 1) !== 0x3d;
        case 0x2e: // .
            return !(
                source.codePointAt(offset + 1) === 0x2e && source.codePointAt(offset + 2) === 0x2e
            );
        case 0x2f: // /
            return source.codePointAt(offset + 1) !== 0x2f;
        default:
            return true;
    }
}

/**
 * The offset just past the word characters starting at `offset`, stopping before `=>`.
 *
 * @param {string} source
 * @param {number} offset
 * @returns {number}
 */
export function wordEnd(source, offset) {
    let index = offset;

    while (index < source.length) {
        const char = source.codePointAt(index) ?? 0;
        if (char === 0x3d && source.charCodeAt(index + 1) === 0x3e) {
            break;
        }
        if (!isWordChar(char)) {
            break;
        }
        index += char > 0xffff ? 2 : 1;
    }

    return index;
}

/**
 * Whether a word can end at `offset`: at the end of the source, before whitespace, or before a
 * delimiter (`,`, `;`, `)`, `]`, `}`, `|`, or `=>`).
 *
 * @param {string} source
 * @param {number} offset
 * @returns {boolean}
 */
export function endsWord(source, offset) {
    const char = source.codePointAt(offset);

    if (char === undefined || char === 0x20 || char === 0x09 || char === 0x0a) {
        return true;
    }

    if (char === 0x0d) {
        return source.codePointAt(offset + 1) === 0x0a;
    }

    switch (char) {
        case 0x2c: // ,
        case 0x3b: // ;
        case 0x29: // )
        case 0x5d: // ]
        case 0x7d: // }
        case 0x7c: // |
            return true;
        case 0x3d: // =
            return source.codePointAt(offset + 1) === 0x3e;
        default:
            return false;
    }
}
