/**
 * @import {
 *   Diagnostic,
 *   ErrorCode,
 *   RelatedInformation
 * } from "../diagnostics/types.d.ts"
 * @import {
 *   Token,
 *   TokenType
 * } from "../lexer/types.d.ts"
 * @import {
 *   BadExpression,
 *   BadStatement
 * } from "./ast.d.ts"
 * @import {
 *   Container,
 *   ParseResult,
 *   ParserOpts
 * } from "./types.d.ts"
 */

import { Lexer } from "../lexer/lexer.js";
import {
    AFTER_KEY_PATH,
    BLOCK,
    DOCUMENT,
    END,
    INDEX,
    KEY_START,
    TokenCursor,
    readDocument,
} from "./parser.js";

/** @type {ReadonlyMap<TokenType, TokenType>} */
const OPEN_TO_CLOSE = new Map([
    ["LeftParen", "RightParen"],
    ["LeftSquareBracket", "RightSquareBracket"],
    ["LeftCurlyBrace", "RightCurlyBrace"],
    ["DollarLeftCurlyBrace", "RightCurlyBrace"],
]);

/** @type {ReadonlySet<TokenType>} Tokens that open and close a string. */
const QUOTES = new Set(["DoubleQuote", "TripleQuote", "SingleQuote", "TripleSingleQuote"]);

/** @type {ReadonlySet<TokenType>} */
const CLOSING = new Set(OPEN_TO_CLOSE.values());

/** @type {ReadonlySet<TokenType>} Where recovery stops if statements are read */
const STATEMENT_STOP = new Set(["Newline", "Semicolon", "RightCurlyBrace"]);

/** Parses the source of one document, for tools. `parseDocument` is all that evaluation needs. */
export class Parser {
    /** @type {string} */ #source;
    /** @type {ParserOpts} */ #opts;

    /**
     * @param {string} source
     * @param {ParserOpts} [opts]
     */
    constructor(source, opts = {}) {
        this.#source = source;
        this.#opts = opts;
    }

    /** @returns {ParseResult} */
    parse() {
        const lexer = new Lexer(this.#source, this.#opts);
        const { document, diagnostics } = parse(() => lexer.nextToken(), this.#source, this.#opts);
        return { document, diagnostics: [...lexer.diagnostics, ...diagnostics] };
    }
}

/**
 * Parses tokens that are already read, for tools that need them too.
 *
 * @param {readonly Token[]} tokens Every token of `source`, in order
 * @param {string} source
 * @param {ParserOpts} [opts]
 * @returns {ParseResult}
 */
export function parseTokens(tokens, source, opts = {}) {
    let index = 0;
    return parse(() => tokens[index++] ?? END, source, opts);
}

/**
 * @param {() => Token} read
 * @param {string} source
 * @param {ParserOpts} opts
 * @returns {ParseResult}
 */
function parse(read, source, opts) {
    if (!opts.recover) {
        const cursor = new TokenCursor(read, source, opts);
        return { document: readDocument(cursor, source, opts), diagnostics: [] };
    }

    const cursor = new RecoveringCursor(read, source, opts);
    return { document: readDocument(cursor, source, opts), diagnostics: cursor.diagnostics };
}

/** Collects errors, and skips what could not be parsed. */
class RecoveringCursor extends TokenCursor {
    /** @type {Container[]} Open containers, the current one last */ #containers = [DOCUMENT];
    /** @type {number | null} */ #lastErrorOffset = null;
    /** @type {Diagnostic[]} */ diagnostics = [];

    /** @returns {Container} */
    get #current() {
        return /** @type {Container} */ (this.#containers[this.#containers.length - 1]);
    }

    /** @param {Container} container */
    enter(container) {
        this.#containers.push(container);
    }

    leave() {
        this.#containers.pop();
    }

    /**
     * @param {{ offset: number }} token
     * @param {ErrorCode} code
     * @param {string} reason
     * @param {RelatedInformation[]} [related]
     * @returns {BadExpression}
     */
    raise(token, code, reason, related) {
        this.#lastErrorOffset = token.offset;
        this.diagnostics.push(this.error(token, code, reason, related).toDiagnostic());
        return this.finish({ type: "badExpression", start: token.offset });
    }

    /**
     * @param {ErrorCode} code
     * @param {string} reason
     * @param {RelatedInformation[]} [related]
     * @returns {BadExpression}
     */
    fail(code, reason, related) {
        const token = this.peek();

        // The lexer already reported an illegal token.
        if (token.type !== "Illegal") {
            this.raise(token, code, reason, related);
        }

        return this.skip({ type: "badExpression", start: token.offset });
    }

    /** @returns {boolean} */
    isReported() {
        return this.#lastErrorOffset === this.peek().offset;
    }

    /**
     * Whether the current token cannot belong to the current container: it closes one around it, or
     * starts a statement on its own line.
     *
     * @returns {boolean}
     */
    isOutside() {
        const { type } = this.peek();
        return (
            (type !== this.#current.close && this.#closesOuter(type)) ||
            (!this.#hasStatements() && this.#startsStatement())
        );
    }

    /** @returns {boolean} Whether statements are read directly in the current container */
    #hasStatements() {
        return this.#current === DOCUMENT || this.#current === BLOCK;
    }

    /**
     * @param {TokenType} type
     * @returns {boolean} Whether the current container can continue at a token
     */
    #canContinueAt(type) {
        const container = this.#current;
        return (
            type === container.close ||
            type === container.separator ||
            (this.#hasStatements() && STATEMENT_STOP.has(type)) ||
            // Without its `]`, an index ends where the rest of the statement goes on.
            (container === INDEX && (AFTER_KEY_PATH.has(type) || STATEMENT_STOP.has(type)))
        );
    }

    /**
     * @param {TokenType} type
     * @returns {boolean} Whether a container around the current one is waiting for `type`
     */
    #closesOuter(type) {
        return (
            CLOSING.has(type) &&
            this.#containers.some(
                ({ close }, index) => close === type && index < this.#containers.length - 1,
            )
        );
    }

    /**
     * Whether the current token is the first on its line and starts a key-value statement: a key,
     * any `.key` or `[...]` parts, then an operator or a block.
     *
     * @returns {boolean}
     */
    #startsStatement() {
        if (!this.isFirstOnLine()) {
            return false;
        }

        let index = 0;

        while (index !== -1 && KEY_START.has(this.peekAt(index).type)) {
            index = this.#skipBalanced(index);

            while (index !== -1 && this.peekAt(index).type === "LeftSquareBracket") {
                index = this.#skipBalanced(index);
            }

            if (index === -1 || this.peekAt(index).type !== "Dot") {
                return index !== -1 && AFTER_KEY_PATH.has(this.peekAt(index).type);
            }

            index++;
        }

        return false;
    }

    /**
     * Returns the index after the token at `index` and everything up to its closing token, or `-1`
     * if that is not on the same line. Looking no further keeps recovery linear when many
     * containers are left open.
     *
     * @param {number} index
     * @returns {number}
     */
    #skipBalanced(index) {
        /** @type {TokenType[]} */
        const expected = [];

        for (let i = index; ; i++) {
            const type = this.peekAt(i).type;

            if (type === "Newline" || type === "EOF") {
                return -1;
            }

            if (type === expected.at(-1)) {
                expected.pop();
            } else if (QUOTES.has(type)) {
                expected.push(type);
            } else {
                const close = OPEN_TO_CLOSE.get(type);
                if (close !== undefined) {
                    expected.push(close);
                }
            }

            if (expected.length === 0) {
                return i + 1;
            }
        }
    }

    /**
     * Skips to the next token the current container can continue from.
     *
     * @template {BadExpression | BadStatement} T
     * @param {T} bad Node for the skipped tokens
     * @returns {T}
     */
    skip(bad) {
        /** @type {TokenType[]} */
        const expected = [];
        // How often each closer is in `expected`, so a mismatched one needs no search.
        /** @type {Map<TokenType | undefined, number>} */
        const counts = new Map();

        while (true) {
            const { type } = this.peek();

            if (type === "EOF" || (expected.length === 0 && this.#canContinueAt(type))) {
                break;
            }

            const close = OPEN_TO_CLOSE.get(type);
            if (close !== undefined) {
                if (expected.length === 0 && this.#startsStatement()) {
                    break;
                }
                expected.push(close);
                counts.set(close, (counts.get(close) ?? 0) + 1);
            } else if ((counts.get(type) ?? 0) > 0) {
                // A matching closer also closes everything left open inside it.
                let closed;
                do {
                    closed = expected.pop();
                    counts.set(closed, (counts.get(closed) ?? 0) - 1);
                } while (closed !== type);
            } else if (
                this.#closesOuter(type) ||
                (expected.at(-1) !== "RightCurlyBrace" && this.#startsStatement())
            ) {
                break;
            }

            this.advance();
        }

        return this.finish(bad);
    }
}
