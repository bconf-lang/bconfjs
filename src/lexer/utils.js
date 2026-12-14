const VALID_INT_REGEX = /[+-]?(?:0|[1-9]\d*(?:_\d+)*)/;

export const VALID_NUMBER_REGEX = new RegExp(
    `^${VALID_INT_REGEX.source}(?:\\.\\d+(?:_\\d+)*)?(?:[eE][+-]?\\d+(?:_\\d+)*)?$`,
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
