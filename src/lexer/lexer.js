/**
 * @import {Diagnostic} from "../diagnostics/index.js"
 * @import {
 *   LexerOpts,
 *   Quote,
 *   Token,
 *   TokenizeResult
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { endsWord, isIdentifierChar, isWordStart, literalKind, wordEnd } from "./utils.js";

const EOF = -1;

/**
 * @param {string} s
 * @returns {number}
 */
const cp = (s) => /** @type {number} */ (s.codePointAt(0));
const Char = Object.freeze({
    Tab: cp("\t"),
    LF: cp("\n"),
    CR: cp("\r"),
    Space: cp(" "),
    Equals: cp("="),
    Question: cp("?"),
    GreaterThan: cp(">"),
    Dot: cp("."),
    Comma: cp(","),
    Pipe: cp("|"),
    Semicolon: cp(";"),
    LCurlyBrace: cp("{"),
    RCurlyBrace: cp("}"),
    LSquareBracket: cp("["),
    RSquareBracket: cp("]"),
    LParen: cp("("),
    RParen: cp(")"),
    DQuote: cp('"'),
    SingleQuote: cp("'"),
    Dollar: cp("$"),
    At: cp("@"),
    ForwardSlash: cp("/"),
    Backslash: cp("\\"),

    LowercaseB: cp("b"),
    LowercaseF: cp("f"),
    LowercaseN: cp("n"),
    LowercaseR: cp("r"),
    LowercaseT: cp("t"),
    LowercaseU: cp("u"),
    UppercaseU: cp("U"),
});

export class Lexer {
    /** @type {string} */ #input;
    /** @type {boolean} */ #recover;
    /** @type {string | undefined} */ #filename;
    /** @type {LineIndex} */ #lines;
    /** @type {number} */ #offset;
    /**
     * @type {Quote | "Arguments" | null} Opening quote of the string being read, or an arguments
     *   context
     */ #context = null;
    /** @type {(Quote | "Arguments" | null)[]} What `#context` was around each open context */ #outer =
        [];
    /** @type {Diagnostic[]} */ #diagnostics = [];

    /**
     * @param {string} input
     * @param {LexerOpts} [opts]
     */
    constructor(input, opts = {}) {
        this.#input = input;
        this.#lines = new LineIndex(input);
        this.#recover = opts.recover ?? false;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
        // Tokens keep offsets in the original text, so the mark is skipped instead of removed.
        this.#offset = input.startsWith("\ufeff") ? 1 : 0;
    }

    /** @returns {Diagnostic[]} */
    get diagnostics() {
        return [...this.#diagnostics];
    }

    /**
     * @param {number} offset
     * @returns {number}
     */
    #peek(offset = 0) {
        return this.#input.codePointAt(this.#offset + offset) ?? EOF;
    }

    /** @returns {number} */
    #advance() {
        let codepoint = this.#input.codePointAt(this.#offset);
        if (codepoint === undefined) {
            return EOF;
        }

        const units = codepoint > 0xffff ? 2 : 1;
        this.#offset += units;

        // Normalizing CRLF newlines to just LF
        if (codepoint === Char.CR && this.#peek() === Char.LF) {
            this.#offset++;
            codepoint = Char.LF;
        }

        return codepoint;
    }

    /**
     * @param {string} literal
     * @param {number} offset
     * @param {string} reason Location-free description of the problem
     * @returns {Token}
     */
    #illegal(literal, offset, reason) {
        const loc = this.#lines.locationAt(offset);
        const error = new BconfError("syntax.unexpected", reason, {
            loc,
            filename: this.#filename,
        });

        if (!this.#recover) {
            throw error;
        }

        this.#diagnostics.push(error.toDiagnostic());
        return { type: "Illegal", literal, offset };
    }

    /**
     * @param {string} character
     * @param {number} offset
     * @param {"string" | "comment"} [context]
     * @returns {Token}
     */
    #unexpected(character, offset, context) {
        const place = context === undefined ? "" : ` in a ${context}`;

        return this.#illegal(
            character,
            offset,
            `Unexpected character ${quoteLiteral(character)}${place}`,
        );
    }

    /** @param {Quote | "Arguments" | null} context */
    #enter(context) {
        this.#outer.push(this.#context);
        this.#context = context;
    }

    #leave() {
        this.#context = this.#outer.pop() ?? null;
    }

    /** Leaves every arguments context on top of the stack. */
    #leaveArguments() {
        while (this.#context === "Arguments") {
            this.#leave();
        }
    }

    /**
     * @param {number} codepoint
     * @param {Quote} delim
     * @returns {boolean}
     */
    #atStringDelimiter(codepoint, delim) {
        const quote =
            delim === "DoubleQuote" || delim === "TripleQuote" ? Char.DQuote : Char.SingleQuote;

        if (codepoint !== quote) {
            return false;
        }

        return (
            delim === "DoubleQuote" ||
            delim === "SingleQuote" ||
            (this.#peek(1) === quote && this.#peek(2) === quote)
        );
    }

    /** @param {number} max */
    #readHexDigits(max) {
        for (let i = 0; i < max; i++) {
            if (!isHexDigit(this.#peek())) {
                break;
            }
            this.#advance();
        }
    }

    /** @returns {Token} */
    #readEscapeSequence() {
        const offset = this.#offset;
        this.#advance(); // Consume \

        switch (this.#peek()) {
            case Char.LowercaseU:
                this.#advance();
                this.#readHexDigits(4);
                break;
            case Char.UppercaseU:
                this.#advance();
                this.#readHexDigits(8);
                break;
            case EOF:
                // Nothing left to consume so leave the token as just `\`.
                break;
            default:
                this.#advance();
                break;
        }

        const lit = this.#input.slice(offset, this.#offset);
        return { type: "EscapeSequence", literal: lit, offset };
    }

    /**
     * @param {Quote} delim
     * @returns {Token}
     */
    #readString(delim) {
        const offset = this.#offset;
        const isMulti = delim === "TripleQuote" || delim === "TripleSingleQuote";
        const isRaw = delim === "SingleQuote" || delim === "TripleSingleQuote";

        while (true) {
            const char = this.#peek();
            if (this.#atStringDelimiter(char, delim) || char === EOF) {
                // There is no text left before the end, so there is no empty text token either.
                if (this.#offset === offset) {
                    return this.#readToken();
                }

                break;
            }

            if (!isRaw && char === Char.Backslash) {
                if (this.#offset > offset) {
                    break;
                }

                return this.#readEscapeSequence();
            }

            // Need to allow for bare $ (or at least ones that arent for embedded values)
            if (!isRaw && char === Char.Dollar && this.#peek(1) === Char.LCurlyBrace) {
                if (this.#offset > offset) {
                    break;
                }

                this.#enter(null);
                this.#advance();
                this.#advance();
                return { type: "DollarLeftCurlyBrace", literal: "${", offset };
            }

            if (isMulti && char === Char.CR && this.#peek(1) === Char.LF) {
                this.#advance();
                continue;
            }

            if (!isAllowedStringChar(char, delim)) {
                if (this.#offset > offset) {
                    break;
                }

                this.#advance();
                const lit = this.#input.slice(offset, this.#offset);
                return this.#unexpected(lit, offset, "string");
            }

            this.#advance();
        }

        const lit = this.#input.slice(offset, this.#offset);
        return { type: "Text", literal: lit, offset };
    }

    /**
     * @param {number} codepoint
     * @returns {boolean}
     */
    #isNewline(codepoint) {
        if (codepoint === Char.LF) {
            return true;
        }

        if (codepoint === Char.CR && this.#peek(1) === Char.LF) {
            return true;
        }

        return false;
    }

    /**
     * @param {number} offset
     * @returns {Token}
     */
    #readComment(offset) {
        let char = this.#peek();

        while (char !== EOF && !this.#isNewline(char)) {
            const start = this.#offset;
            this.#advance();

            if (!isAllowedCommentChar(char)) {
                const literal = this.#input.slice(start, this.#offset);
                this.#unexpected(literal, start, "comment");
            }

            char = this.#peek();
        }

        return { type: "Comment", literal: this.#input.slice(offset, this.#offset), offset };
    }

    /** @returns {string} */
    #readIdentifier() {
        const start = this.#offset;
        let char = this.#peek();
        while (isIdentifierChar(char)) {
            this.#offset += char > 0xffff ? 2 : 1;
            char = this.#peek();
        }

        return this.#input.slice(start, this.#offset);
    }

    #skipWhitespace() {
        while (true) {
            const char = this.#peek();
            if (char !== Char.Space && char !== Char.Tab) {
                break;
            }

            this.#advance();
        }
    }

    /** @returns {Token} */
    #readToken() {
        this.#skipWhitespace();
        const offset = this.#offset;

        if (isIdentifierChar(this.#peek())) {
            const ident = this.#readIdentifier();
            switch (literalKind(ident)) {
                case "boolean":
                    return { type: "Boolean", literal: ident, offset };
                case "null":
                    return { type: "Null", literal: ident, offset };
                case "int":
                    return { type: "Integer", literal: ident, offset };
                case "float":
                    return { type: "Float", literal: ident, offset };
                case undefined:
                    break;
            }

            return { type: "Identifier", literal: ident, offset };
        }

        const char = this.#advance();

        switch (char) {
            case EOF:
                this.#leaveArguments();
                return { type: "EOF", literal: "", offset };

            // Operators
            case Char.Equals:
                this.#leaveArguments();
                if (this.#peek() === Char.GreaterThan) {
                    this.#advance();
                    return { type: "Arrow", literal: "=>", offset };
                }
                return { type: "AssignOp", literal: "=", offset };
            case Char.Question:
                if (this.#peek() === Char.Equals) {
                    this.#advance();
                    this.#leaveArguments();
                    return { type: "ConditionalAssignmentOp", literal: "?=", offset };
                }
                return this.#unexpected("?", offset);

            // Delimiters
            case Char.LF:
                this.#leaveArguments();
                return {
                    type: "Newline",
                    literal: this.#input.slice(offset, this.#offset),
                    offset,
                };
            case Char.Semicolon:
                this.#leaveArguments();
                return { type: "Semicolon", literal: ";", offset };
            case Char.Comma:
                this.#leaveArguments();
                return { type: "Comma", literal: ",", offset };
            case Char.Pipe:
                this.#leaveArguments();
                return { type: "Pipe", literal: "|", offset };

            case Char.LCurlyBrace:
                // Always pushing a default context when encountering blocks to account for deeply
                // nested blocks inside embedded values. Since a default context is pushed on top of
                // the string context when tokenizing embedded values, without this additional context,
                // encountering the first `}` will treat the remaining characters as string content and
                // not the correct tokens.
                //
                // eg. `"${mod({ foo = bar })} string` this has a modifier which has a block as the argument. Without
                // this additional context, the closing brace for the block is treated as the closing brace
                // as the embedded value, so `)} string` becomes the remaining string content and not ` string`
                this.#enter(null);
                return { type: "LeftCurlyBrace", literal: "{", offset };
            case Char.RCurlyBrace:
                // Always popping here to account for the end of embedded values in strings and blocks
                this.#leaveArguments();
                this.#leave();
                return { type: "RightCurlyBrace", literal: "}", offset };
            case Char.LSquareBracket:
                this.#enter(null);
                return { type: "LeftSquareBracket", literal: "[", offset };
            case Char.RSquareBracket:
                this.#leaveArguments();
                this.#leave();
                return { type: "RightSquareBracket", literal: "]", offset };
            case Char.LParen:
                this.#enter(null);
                return { type: "LeftParen", literal: "(", offset };
            case Char.RParen:
                this.#leaveArguments();
                this.#leave();
                return { type: "RightParen", literal: ")", offset };
            case Char.ForwardSlash:
                if (this.#peek() === Char.ForwardSlash) {
                    return this.#readComment(offset);
                }
                return this.#unexpected("/", offset);

            case Char.DQuote: {
                const isTriple = this.#peek() === Char.DQuote && this.#peek(1) === Char.DQuote;
                const type = isTriple ? "TripleQuote" : "DoubleQuote";
                if (isTriple) {
                    this.#offset += 2;
                }

                if (this.#context === type) {
                    this.#leave();
                } else {
                    this.#enter(type);
                }

                return { type, literal: isTriple ? `"""` : `"`, offset };
            }
            case Char.SingleQuote: {
                const isTriple =
                    this.#peek() === Char.SingleQuote && this.#peek(1) === Char.SingleQuote;
                const type = isTriple ? "TripleSingleQuote" : "SingleQuote";
                if (isTriple) {
                    this.#offset += 2;
                }

                if (this.#context === type) {
                    this.#leave();
                } else {
                    this.#enter(type);
                }

                return { type, literal: isTriple ? `'''` : `'`, offset };
            }

            case Char.Dollar:
                return isIdentifierChar(this.#peek())
                    ? { type: "Variable", literal: `$${this.#readIdentifier()}`, offset }
                    : this.#illegal("$", offset, "Expected a name after `$`");

            case Char.At:
                if (isIdentifierChar(this.#peek())) {
                    const ident = this.#readIdentifier();
                    this.#enter("Arguments");
                    return { type: "Directive", literal: `@${ident}`, offset };
                }

                return this.#illegal("@", offset, "Expected a name after `@`");

            case Char.Dot:
                if (this.#peek() === Char.Dot && this.#peek(1) === Char.Dot) {
                    this.#advance();
                    this.#advance();
                    this.#leaveArguments();
                    return { type: "Spread", literal: "...", offset };
                }
                return { type: "Dot", literal: ".", offset };
        }

        return this.#unexpected(String.fromCodePoint(char), offset);
    }

    /** @returns {Token} */
    nextToken() {
        const context = this.#context;
        if (context === "Arguments") {
            return this.#readArgumentToken();
        }
        return context === null ? this.#readToken() : this.#readString(context);
    }

    /**
     * Reads the next token in a directive's arguments. A word only starts after whitespace. An
     * identifier directly followed by `(` is still an `Identifier` for a modifier.
     *
     * @returns {Token}
     */
    #readArgumentToken() {
        const before = this.#offset;
        this.#skipWhitespace();
        const offset = this.#offset;
        return this.#offset > before && isWordStart(this.#input, offset)
            ? this.#readWord(offset)
            : this.#readToken();
    }

    /**
     * @param {number} offset
     * @returns {Token}
     */
    #readWord(offset) {
        const end = wordEnd(this.#input, offset);
        const text = this.#input.slice(offset, end);
        this.#offset = end;

        const next = this.#peek();
        if (next === Char.LParen && isModifierName(text)) {
            return { type: "Identifier", literal: text, offset };
        }

        if (!endsWord(this.#input, this.#offset)) {
            const follower = String.fromCodePoint(next);
            this.#illegal(
                follower,
                this.#offset,
                `Expected whitespace or a delimiter after the word but found ${quoteLiteral(follower)}`,
            );

            // In recovery, skip the malformed text up to the next boundary.
            while (!endsWord(this.#input, this.#offset)) {
                this.#advance();
            }
        }

        return { type: "Word", literal: text, offset };
    }

    /** @returns {TokenizeResult} */
    tokenize() {
        /** @type {Token[]} */
        const tokens = [];

        while (true) {
            const tok = this.nextToken();
            tokens.push(tok);
            if (tok.type === "EOF") {
                break;
            }
        }

        return { tokens, diagnostics: this.diagnostics };
    }
}

/**
 * @param {number} codepoint
 * @returns {boolean}
 */
function isHexDigit(codepoint) {
    return (
        (codepoint >= 0x30 /** 0 */ && codepoint <= 0x39) /** 9 */ ||
        (codepoint >= 0x41 /** A */ && codepoint <= 0x46) /** F */ ||
        (codepoint >= 0x61 /** A */ && codepoint <= 0x66) /** F */
    );
}

/**
 * Whether a word is also a valid modifier name: an identifier other than `true`, `false`, `null`,
 * and one the lexer would not read as a number.
 *
 * @param {string} text
 * @returns {boolean}
 */
function isModifierName(text) {
    if (literalKind(text) !== undefined) {
        return false;
    }

    let index = 0;
    while (index < text.length) {
        const char = text.codePointAt(index);
        if (char === undefined || !isIdentifierChar(char)) {
            return false;
        }
        index += char > 0xffff ? 2 : 1;
    }

    return true;
}

/**
 * @param {number} codepoint
 * @param {Quote} type
 * @returns {boolean}
 */
function isAllowedStringChar(codepoint, type) {
    const isMulti = type === "TripleQuote" || type === "TripleSingleQuote";
    const isRaw = type === "SingleQuote" || type === "TripleSingleQuote";

    if (isRaw) {
        return (
            (isMulti && (codepoint === Char.Tab || codepoint === Char.LF)) ||
            (codepoint >= 0x20 && codepoint <= 0x7e) ||
            (codepoint >= 0xa0 && codepoint <= 0xd7ff) ||
            (codepoint >= 0xe000 && codepoint <= 0x10ffff)
        );
    }

    return (
        (isMulti && (codepoint === Char.Tab || codepoint === Char.LF)) ||
        codepoint === 0x20 ||
        codepoint === 0x21 ||
        (codepoint >= 0x23 && codepoint <= 0x5b) ||
        (codepoint >= 0x5d && codepoint <= 0x7e) ||
        (codepoint >= 0xa0 && codepoint <= 0xd7ff) ||
        (codepoint >= 0xe000 && codepoint <= 0x10ffff)
    );
}

/**
 * @param {number} codepoint
 * @returns {boolean}
 */
function isAllowedCommentChar(codepoint) {
    return (
        codepoint === Char.Tab ||
        (codepoint >= 0x20 && codepoint <= 0x7e) ||
        (codepoint >= 0xa0 && codepoint <= 0xd7ff) ||
        (codepoint >= 0xe000 && codepoint <= 0x10ffff)
    );
}
