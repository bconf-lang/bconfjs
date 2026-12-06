const VALID_INT_REGEX = /[+-]?(?:0|[1-9]\d*(?:_\d+)*)/;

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
