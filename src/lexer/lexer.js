/**
 * @import {Diagnostic} from "../diagnostics/index.js"
 * @import {
 *   LexerOpts,
 *   Token,
 *   TokenizeResult,
 *   TokenType
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { isFloatNumberSource, VALID_NUMBER_REGEX } from "./utils.js";

const EOF = -1;
const UNICODE_SHORT_ESCAPE_LENGTH = 4;
const UNICODE_LONG_ESCAPE_LENGTH = 8;

/** @satisfies {Record<TokenType, TokenType>} */
export const TokenTypes = {
    Illegal: "Illegal",
    EOF: "EOF",
    Text: "Text",
    Boolean: "Boolean",
    Null: "Null",
    Integer: "Integer",
    Float: "Float",
    Identifier: "Identifier",
    MutableVar: "MutableVar", // $mutable
    ConstantVar: "ConstantVar", // $$constant
    Directive: "Directive", // @directive
    AssignOp: "AssignOp", // =
    AppendOp: "AppendOp", // <<
    ConditionalAssignmentOp: "ConditionalAssignmentOp", // ?=
    Dot: "Dot", // .
    Comma: "Comma", // ,
    DollarLeftCurlyBrace: "DollarLeftCurlyBrace", // ${
    LeftCurlyBrace: "LeftCurlyBrace", // {
    RightCurlyBrace: "RightCurlyBrace", // }
    LeftSquareBracket: "LeftSquareBracket", // [
    RightSquareBracket: "RightSquareBracket", // ]
    LeftParen: "LeftParen", // (
    RightParen: "RightParen", // )
    Newline: "Newline", // LF or CRLF
    Semicolon: "Semicolon", // ;
    Spread: "Spread", // ...
    Pipe: "Pipe", // |
    Arrow: "Arrow", // =>
    Comment: "Comment", // //
    DoubleQuote: "DoubleQuote", // "
    TripleQuote: "TripleQuote", // """
    EscapeSequence: "EscapeSequence", // \n, \t, \uXXXX, \UXXXXXXXX, etc.
};

/**
 * @param {string} s
 * @returns {number}
 */
const cp = (s) => /** @type {number} */ (s.codePointAt(0));
export const Char = Object.freeze({
    Tab: cp("\t"),
    LF: cp("\n"),
    CR: cp("\r"),
    Space: cp(" "),
    Equals: cp("="),
    Question: cp("?"),
    LessThan: cp("<"),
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

const Keyword = Object.freeze({
    True: "true",
    False: "false",
    Null: "null",
});

export class Lexer {
    /** @type {string} */ #input;
    /** @type {boolean} */ #recover;
    /** @type {boolean} */ #comments;
    /** @type {string | undefined} */ #filename;
    /** @type {LineIndex} */ #lines;
    /** @type {number} */ #offset = 0;
    /** @type {ContextStack} */ #contextStack = new ContextStack();
    /** @type {Diagnostic[]} */ #diagnostics = [];

    /**
     * @param {string} input
     * @param {LexerOpts} [opts]
     */
    constructor(input, opts = {}) {
        this.#input = input;
        this.#lines = new LineIndex(input);
        this.#recover = opts.recover ?? false;
        this.#comments = opts.comments ?? false;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
        this.#skipByteOrderMark();
    }

    /** @returns {Diagnostic[]} */
    get diagnostics() {
        return [...this.#diagnostics];
    }

    /** Skips a single leading byte order mark without changing the original offsets. */
    #skipByteOrderMark() {
        if (this.#input.codePointAt(0) === 0xfeff) {
            this.#offset = 1;
        }
    }

    /**
     * @param {number} offset
     * @returns {number}
     */
    #peek(offset = 0) {
        const codepoint = this.#input.codePointAt(this.#offset + offset);
        if (codepoint === undefined) {
            return EOF;
        }

        return codepoint;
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
     * @param {BconfError} error
     * @param {string} literal
     * @param {number} offset
     * @returns {Token}
     * @throws {BconfError}
     */
    #illegalToken(error, literal, offset) {
        if (!this.#recover) {
            throw error;
        }

        this.#diagnostics.push(error.toDiagnostic());
        return this.#createToken(TokenTypes.Illegal, literal, offset);
    }

    /**
     * @param {string} character
     * @param {number} offset
     * @param {"string" | "comment"} [context]
     * @returns {Token}
     * @throws {BconfError}
     */
    #createIllegalToken(character, offset, context) {
        return this.#illegalToken(
            new BconfError(
                "syntax.unexpected-character",
                { character, context },
                { loc: this.#lines.locationAt(offset), filename: this.#filename },
            ),
            character,
            offset,
        );
    }

    /**
     * @param {string} literal
     * @param {string} sigil
     * @param {number} offset
     * @returns {Token}
     * @throws {BconfError}
     */
    #createMissingNameToken(literal, sigil, offset) {
        return this.#illegalToken(
            new BconfError(
                "syntax.missing-name",
                { sigil },
                { loc: this.#lines.locationAt(offset), filename: this.#filename },
            ),
            literal,
            offset,
        );
    }

    /**
     * @param {TokenType} type
     * @param {string} literal
     * @param {number} offset
     * @returns {Token}
     */
    #createToken(type, literal, offset) {
        return { type, literal, offset };
    }

    /**
     * @param {number} codepoint
     * @param {LexerContext['stringDelim']} delim
     * @returns {boolean}
     */
    #atStringDelimiter(codepoint, delim) {
        if (delim === StringTypes.MultiLine) {
            return (
                codepoint === Char.DQuote &&
                this.#peek(1) === Char.DQuote &&
                this.#peek(2) === Char.DQuote
            );
        }

        return codepoint === Char.DQuote;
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
                this.#readHexDigits(UNICODE_SHORT_ESCAPE_LENGTH);
                break;
            case Char.UppercaseU:
                this.#advance();
                this.#readHexDigits(UNICODE_LONG_ESCAPE_LENGTH);
                break;
            case EOF:
                // Nothing left to consume so leave the token as just `\`.
                break;
            default:
                this.#advance();
                break;
        }

        const lit = this.#input.slice(offset, this.#offset);
        return this.#createToken(TokenTypes.EscapeSequence, lit, offset);
    }

    /** @returns {Token} */
    #readString() {
        const offset = this.#offset;
        const delim = this.#contextStack.current.stringDelim;

        while (true) {
            const char = this.#peek();
            if (this.#atStringDelimiter(char, delim) || char === EOF) {
                // Prevent creating an additional empty TokenText token when reaching the end
                // of the comment, otherwise if there was text before reaching the end, it will
                // be returned properly
                if (this.#offset === offset) {
                    return this.#readToken();
                }

                break;
            }

            if (char === Char.Backslash) {
                if (this.#offset > offset) {
                    break;
                }

                return this.#readEscapeSequence();
            }

            // Need to allow for bare $ (or at least ones that arent for embedded values)
            if (char === Char.Dollar && this.#peek(1) === Char.LCurlyBrace) {
                if (this.#offset > offset) {
                    break;
                }

                this.#contextStack.push(LexerMode.Default, StringTypes.None);
                this.#advance();
                this.#advance();
                return this.#createToken(TokenTypes.DollarLeftCurlyBrace, "${", offset);
            }

            if (delim === StringTypes.MultiLine && char === Char.CR && this.#peek(1) === Char.LF) {
                this.#advance();
                continue;
            }

            if (!isAllowedStringChar(char, delim)) {
                if (this.#offset > offset) {
                    break;
                }

                this.#advance();
                const lit = this.#input.slice(offset, this.#offset);
                return this.#createIllegalToken(lit, offset, "string");
            }

            this.#advance();
        }

        const lit = this.#input.slice(offset, this.#offset);
        return this.#createToken(TokenTypes.Text, lit, offset);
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

    /** @returns {Token} */
    #readComment() {
        const offset = this.#offset;

        while (true) {
            const char = this.#peek();
            if (this.#isNewline(char) || char === EOF) {
                this.#contextStack.pop();
                // Prevent creating an additional empty TokenText token when reaching the end
                // of the comment, otherwise if there was text before reaching the end, it will
                // be returned properly
                if (this.#offset === offset) {
                    return this.#readToken();
                }

                break;
            }

            if (!isAllowedCommentChar(char)) {
                if (this.#offset > offset) {
                    break;
                }

                this.#advance();
                const lit = this.#input.slice(offset, this.#offset);
                return this.#createIllegalToken(lit, offset, "comment");
            }

            this.#advance();
        }

        const lit = this.#input.slice(offset, this.#offset);
        return this.#createToken(TokenTypes.Text, lit, offset);
    }

    /** Reads a comment without creating tokens. Invalid characters in it are still errors. */
    #skipComment() {
        let char = this.#peek();

        while (char !== EOF && !this.#isNewline(char)) {
            const offset = this.#offset;
            this.#advance();

            if (!isAllowedCommentChar(char)) {
                const literal = this.#input.slice(offset, this.#offset);
                this.#createIllegalToken(literal, offset, "comment");
            }

            char = this.#peek();
        }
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

            if (ident === Keyword.True || ident === Keyword.False) {
                return this.#createToken(TokenTypes.Boolean, ident, offset);
            }

            if (ident === Keyword.Null) {
                return this.#createToken(TokenTypes.Null, ident, offset);
            }

            // Numbers start with a sign or digit, so most identifiers skip the slower regex.
            if (ident.charCodeAt(0) <= 0x39 && VALID_NUMBER_REGEX.test(ident)) {
                /** @type {TokenType} */
                let numTokenType = TokenTypes.Integer;
                if (isFloatNumberSource(ident)) {
                    numTokenType = TokenTypes.Float;
                }

                return this.#createToken(numTokenType, ident, offset);
            }

            return this.#createToken(TokenTypes.Identifier, ident, offset);
        }

        const char = this.#advance();

        switch (char) {
            case EOF:
                return this.#createToken(TokenTypes.EOF, "", offset);

            // Operators
            case Char.Equals:
                if (this.#peek() === Char.GreaterThan) {
                    this.#advance();
                    return this.#createToken(TokenTypes.Arrow, "=>", offset);
                }
                return this.#createToken(TokenTypes.AssignOp, "=", offset);
            case Char.Question:
                if (this.#peek() === Char.Equals) {
                    this.#advance();
                    return this.#createToken(TokenTypes.ConditionalAssignmentOp, "?=", offset);
                }
                return this.#createIllegalToken("?", offset);
            case Char.LessThan:
                if (this.#peek() === Char.LessThan) {
                    this.#advance();
                    return this.#createToken(TokenTypes.AppendOp, "<<", offset);
                }
                return this.#createIllegalToken("<", offset);

            // Delimiters
            case Char.LF:
                return this.#createToken(
                    TokenTypes.Newline,
                    this.#input.slice(offset, this.#offset),
                    offset,
                );
            case Char.Semicolon:
                return this.#createToken(TokenTypes.Semicolon, ";", offset);
            case Char.Comma:
                return this.#createToken(TokenTypes.Comma, ",", offset);
            case Char.Pipe:
                return this.#createToken(TokenTypes.Pipe, "|", offset);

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
                this.#contextStack.push(LexerMode.Default, StringTypes.None);
                return this.#createToken(TokenTypes.LeftCurlyBrace, "{", offset);
            case Char.RCurlyBrace:
                // Always popping here to account for the end of embedded values in strings and blocks
                this.#contextStack.pop();
                return this.#createToken(TokenTypes.RightCurlyBrace, "}", offset);
            case Char.LSquareBracket:
                return this.#createToken(TokenTypes.LeftSquareBracket, "[", offset);
            case Char.RSquareBracket:
                return this.#createToken(TokenTypes.RightSquareBracket, "]", offset);
            case Char.LParen:
                return this.#createToken(TokenTypes.LeftParen, "(", offset);
            case Char.RParen:
                return this.#createToken(TokenTypes.RightParen, ")", offset);
            case Char.ForwardSlash:
                if (this.#peek() === Char.ForwardSlash) {
                    this.#advance();
                    if (!this.#comments) {
                        this.#skipComment();
                        return this.#readToken();
                    }
                    this.#contextStack.push(LexerMode.Comment, StringTypes.None);
                    return this.#createToken(TokenTypes.Comment, "//", offset);
                }
                return this.#createIllegalToken("/", offset);

            case Char.DQuote:
                /** @type {TokenType} */
                let tokenType = TokenTypes.DoubleQuote;
                /** @type {LexerContext['stringDelim']} */
                let delim = StringTypes.SingleLine;
                if (this.#peek() === Char.DQuote && this.#peek(1) === Char.DQuote) {
                    this.#advance();
                    this.#advance();
                    tokenType = TokenTypes.TripleQuote;
                    delim = StringTypes.MultiLine;
                }

                const currContext = this.#contextStack.current;
                if (currContext.mode === LexerMode.String && currContext.stringDelim === delim) {
                    this.#contextStack.pop();
                } else {
                    this.#contextStack.push(LexerMode.String, delim);
                }

                return this.#createToken(
                    tokenType,
                    tokenType === TokenTypes.DoubleQuote ? `"` : `"""`,
                    offset,
                );

            case Char.Dollar:
                if (this.#peek() === Char.Dollar) {
                    this.#advance();
                    if (isIdentifierChar(this.#peek())) {
                        const ident = this.#readIdentifier();
                        return this.#createToken(TokenTypes.ConstantVar, `$$${ident}`, offset);
                    }

                    return this.#createMissingNameToken("$$", "$", offset);
                }

                if (isIdentifierChar(this.#peek())) {
                    const ident = this.#readIdentifier();
                    return this.#createToken(TokenTypes.MutableVar, `$${ident}`, offset);
                }

                return this.#createMissingNameToken("$", "$", offset);

            case Char.At:
                if (isIdentifierChar(this.#peek())) {
                    const ident = this.#readIdentifier();
                    return this.#createToken(TokenTypes.Directive, `@${ident}`, offset);
                }

                return this.#createMissingNameToken("@", "@", offset);

            case Char.Dot:
                if (this.#peek() === Char.Dot && this.#peek(1) === Char.Dot) {
                    this.#advance();
                    this.#advance();
                    return this.#createToken(TokenTypes.Spread, "...", offset);
                }
                return this.#createToken(TokenTypes.Dot, ".", offset);
        }

        return this.#createIllegalToken(String.fromCodePoint(char), offset);
    }

    /** @returns {Token} */
    nextToken() {
        switch (this.#contextStack.current.mode) {
            case LexerMode.String:
                return this.#readString();
            case LexerMode.Comment:
                return this.#readComment();
            default:
                return this.#readToken();
        }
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

const StringTypes = Object.freeze({
    None: -1,
    SingleLine: 0,
    MultiLine: 1,
});

const LexerMode = Object.freeze({
    Default: 0,
    String: 1,
    Comment: 2,
});

/**
 * @typedef {{
 *     mode: (typeof LexerMode)[keyof typeof LexerMode];
 *     stringDelim: (typeof StringTypes)[keyof typeof StringTypes];
 * }} LexerContext
 */

/** @type {Readonly<LexerContext>} */
const DEFAULT_CONTEXT = { mode: LexerMode.Default, stringDelim: StringTypes.None };

class ContextStack {
    /** @type {Readonly<LexerContext>} */ current = DEFAULT_CONTEXT;
    /** @type {Readonly<LexerContext>[]} Contexts around the current one */ #outer = [];

    /**
     * @param {LexerContext["mode"]} mode
     * @param {LexerContext["stringDelim"]} delim
     */
    push(mode, delim) {
        this.#outer.push(this.current);
        this.current = { mode, stringDelim: delim };
    }

    pop() {
        this.current = this.#outer.pop() ?? DEFAULT_CONTEXT;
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
 * @param {number} codepoint
 * @returns {boolean}
 */
function isIdentifierChar(codepoint) {
    return (
        codepoint === 0x21 ||
        codepoint === 0x23 ||
        (codepoint >= 0x25 && codepoint <= 0x26) ||
        (codepoint >= 0x2a && codepoint <= 0x2b) ||
        codepoint === 0x2d ||
        (codepoint >= 0x30 && codepoint <= 0x3a) ||
        (codepoint >= 0x41 && codepoint <= 0x5a) ||
        codepoint === 0x5c ||
        (codepoint >= 0x5e && codepoint <= 0x5f) ||
        (codepoint >= 0x61 && codepoint <= 0x7a) ||
        codepoint === 0x7e ||
        // The gaps from here on are Unicode whitespace, surrogates and the byte order mark.
        (codepoint >= 0xa1 && codepoint <= 0x167f) ||
        (codepoint >= 0x1681 && codepoint <= 0x1fff) ||
        (codepoint >= 0x200b && codepoint <= 0x2027) ||
        (codepoint >= 0x202a && codepoint <= 0x202e) ||
        (codepoint >= 0x2030 && codepoint <= 0x205e) ||
        (codepoint >= 0x2060 && codepoint <= 0x2fff) ||
        (codepoint >= 0x3001 && codepoint <= 0xd7ff) ||
        (codepoint >= 0xe000 && codepoint <= 0xfefe) ||
        (codepoint >= 0xff00 && codepoint <= 0x10ffff)
    );
}

/**
 * @param {number} codepoint
 * @param {number} type
 * @returns {boolean}
 */
function isAllowedStringChar(codepoint, type) {
    return (
        (type === StringTypes.MultiLine && (codepoint === Char.Tab || codepoint === Char.LF)) ||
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
