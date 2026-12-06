import type { EvaluatedValue } from "../types/evaluation.js";
import type { Token } from "../types/tokens.js";
import type { ErrorCodeValue } from "./constants.js";
/**
 * Escapes a literal so it can be embedded in a single-line error message without introducing
 * newlines, control characters, or backticks.
 *
 * @param {unknown} value
 * @returns {string}
 */
export declare function quoteLiteral(value: unknown): string;
/**
 * Turns a token into a human-readable fragment for error messages.
 *
 * @param {Token | undefined | null} token
 * @returns {string}
 */
export declare function describeToken(token: Token | undefined | null): string;
/**
 * Turns an evaluated value into a human-readable fragment.
 *
 * @param {EvaluatedValue | undefined | null} value
 * @returns {string}
 */
export declare function describeValue(value: EvaluatedValue | undefined | null): string;
/**
 * @param {unknown} value
 * @returns {value is ErrorCodeValue}
 */
export declare function isErrorCode(value: unknown): value is ErrorCodeValue;
