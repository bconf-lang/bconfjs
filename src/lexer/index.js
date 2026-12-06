/**
 * @import {
 *   LexerOpts,
 *   Token
 * } from "./types.d.ts"
 */
import { Lexer, TokenTypes, Char } from "./lexer.js";

export { Lexer, TokenTypes, Char };

/**
 * @param {string} input
 * @param {LexerOpts} [opts]
 * @returns {Token[]}
 */
export function tokenize(input, opts) {
    const lexer = new Lexer(input, opts);
    return lexer.tokenize();
}
