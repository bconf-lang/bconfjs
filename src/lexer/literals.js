const NUMBER = /^[+-]?(?:0|[1-9]\d*(?:_\d+)*)(?:\.\d+(?:_\d+)*)?(?:[eE][+-]?\d+(?:_\d+)*)?$/;

/**
 * What kind of literal text is written as, without reading its value. A number that is out of range
 * still counts as `"int"` or `"float"`.
 *
 * @param {string} text
 * @returns {"boolean" | "null" | "int" | "float" | undefined} `undefined` if it is not a literal
 */
export function literalKind(text) {
    if (text === "true" || text === "false") {
        return "boolean";
    }

    if (text === "null") {
        return "null";
    }

    // Numbers start with a sign or digit, so most text skips the slower patterns.
    if (!(text.charCodeAt(0) <= 0x39) || !NUMBER.test(text)) {
        return undefined;
    }

    return /[.eE]/.test(text) ? "float" : "int";
}

/**
 * Reads text that `literalKind` says is a number. Adding 0 removes the sign of zero.
 *
 * @param {string} text
 * @returns {number | undefined} `undefined` if it is too large
 */
export function readFloat(text) {
    const value = Number(text.replaceAll("_", "")) + 0;
    return Number.isFinite(value) ? value : undefined;
}

/**
 * Reads text that `literalKind` says is an integer.
 *
 * @param {string} text
 * @returns {number | bigint | undefined} `undefined` if it does not fit in 64 bits
 */
export function readInteger(text) {
    const value = Number(text.replaceAll("_", ""));

    // Only an integer that a number rounds is worth reading again. `BigInt` is slow for very long
    // ones, and does not accept a leading `+`.
    return Number.isSafeInteger(value) || Math.abs(value) > 2 ** 63
        ? toInteger(value)
        : toInteger(BigInt(text.replaceAll(/[+_]/g, "")));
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
