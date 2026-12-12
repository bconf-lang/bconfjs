/**
 * @import {
 *   Diagnostic,
 *   SourceLocation
 * } from "../diagnostics/index.js"
 * @import {
 *   LexerOpts,
 *   Token,
 *   TokenType
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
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

/** @type {LexerOpts} */
const defaultLexerOpts = {
    throwOnIllegal: false,
    filename: undefined,
};

export class Lexer {
    /** @type {string} */ #input;
    /** @type {LexerOpts} */ #opts;
    /** @type {number} */ #offset = 0;
    /** @type {number} */ #row = 1;
    /** @type {number} */ #col = 1;
    /** @type {ContextStack} */ #contextStack = new ContextStack();
    /** @type {Diagnostic[]} */ #diagnostics = [];

    /**
     * @param {string} input
     * @param {LexerOpts} [opts]
     */
    constructor(input, opts) {
        this.#input = input;
        this.#opts = { ...defaultLexerOpts, ...structuredClone(opts) };
        this.#skipByteOrderMark();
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

        if (codepoint === Char.LF) {
            this.#row++;
            this.#col = 1;
        } else {
            this.#col++;
        }

        return codepoint;
    }

    /**
     * @param {BconfError} error
     * @param {string} literal
     * @param {SourceLocation} loc
     * @returns {Token}
     * @throws {BconfError}
     */
    #illegalToken(error, literal, loc) {
        if (this.#opts.throwOnIllegal) {
            throw error;
        }

        this.#diagnostics.push(error.toDiagnostic());
        return this.#createToken(TokenTypes.Illegal, literal, loc);
    }

    /**
     * @param {string} character
     * @param {SourceLocation} loc
     * @param {"string" | "comment"} [context]
     * @returns {Token}
     * @throws {BconfError}
     */
    #createIllegalToken(character, loc, context) {
        return this.#illegalToken(
            new BconfError(
                "syntax.unexpected-character",
                { character, context },
                { loc, filename: this.#opts.filename, length: character.length },
            ),
            character,
            loc,
        );
    }

    /**
     * @param {string} literal
     * @param {string} sigil
     * @param {SourceLocation} loc
     * @returns {Token}
     * @throws {BconfError}
     */
    #createMissingNameToken(literal, sigil, loc) {
        return this.#illegalToken(
            new BconfError(
                "syntax.missing-name",
                { sigil },
                { loc, filename: this.#opts.filename, length: literal.length },
            ),
            literal,
            loc,
        );
    }

    /**
     * @param {TokenType} type
     * @param {string} literal
     * @param {SourceLocation} loc
     * @returns {Token}
     */
    #createToken(type, literal, loc) {
        return { type, literal, loc };
    }

    /** @returns {SourceLocation} */
    #createSourceLocation() {
        return { offset: this.#offset, row: this.#row, col: this.#col };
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
        const loc = this.#createSourceLocation();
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

        const lit = this.#input.slice(loc.offset, this.#offset);
        return this.#createToken(TokenTypes.EscapeSequence, lit, loc);
    }

    /** @returns {Token} */
    #readString() {
        const loc = this.#createSourceLocation();

        while (true) {
            const char = this.#peek();
            if (
                this.#atStringDelimiter(char, this.#contextStack.current.stringDelim) ||
                char === EOF
            ) {
                // Prevent creating an additional empty TokenText token when reaching the end
                // of the comment, otherwise if there was text before reaching the end, it will
                // be returned properly
                if (this.#offset === loc.offset) {
                    return this.#readToken();
                }

                break;
            }

            if (char === Char.Backslash) {
                if (this.#offset > loc.offset) {
                    break;
                }

                return this.#readEscapeSequence();
            }

            // Need to allow for bare $ (or at least ones that arent for embedded values)
            if (char === Char.Dollar && this.#peek(1) === Char.LCurlyBrace) {
                if (this.#offset > loc.offset) {
                    break;
                }

                this.#contextStack.push(LexerMode.Default, StringTypes.None);
                this.#advance();
                this.#advance();
                return this.#createToken(TokenTypes.DollarLeftCurlyBrace, "${", loc);
            }

            if (
                this.#contextStack.current.stringDelim === StringTypes.MultiLine &&
                char === Char.CR &&
                this.#peek(1) === Char.LF
            ) {
                this.#advance();
                continue;
            }

            if (!isAllowedStringChar(char, this.#contextStack.current.stringDelim)) {
                if (this.#offset > loc.offset) {
                    break;
                }

                this.#advance();
                const lit = this.#input.slice(loc.offset, this.#offset);
                return this.#createIllegalToken(lit, loc, "string");
            }

            this.#advance();
        }

        const lit = this.#input.slice(loc.offset, this.#offset);
        return this.#createToken(TokenTypes.Text, lit, loc);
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
        const loc = this.#createSourceLocation();

        while (true) {
            const char = this.#peek();
            if (this.#isNewline(char) || char === EOF) {
                this.#contextStack.pop();
                // Prevent creating an additional empty TokenText token when reaching the end
                // of the comment, otherwise if there was text before reaching the end, it will
                // be returned properly
                if (this.#offset === loc.offset) {
                    return this.#readToken();
                }

                break;
            }

            if (!isAllowedCommentChar(char)) {
                if (this.#offset > loc.offset) {
                    break;
                }

                this.#advance();
                const lit = this.#input.slice(loc.offset, this.#offset);
                return this.#createIllegalToken(lit, loc, "comment");
            }

            this.#advance();
        }

        const lit = this.#input.slice(loc.offset, this.#offset);
        return this.#createToken(TokenTypes.Text, lit, loc);
    }

    /** @returns {string} */
    #readIdentifier() {
        const start = this.#offset;
        while (true) {
            const char = this.#peek();
            if (char === EOF || !isIdentifierChar(char)) {
                break;
            }

            this.#advance();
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
        const loc = this.#createSourceLocation();

        if (isIdentifierChar(this.#peek())) {
            const ident = this.#readIdentifier();

            if (ident === Keyword.True || ident === Keyword.False) {
                return this.#createToken(TokenTypes.Boolean, ident, loc);
            }

            if (ident === Keyword.Null) {
                return this.#createToken(TokenTypes.Null, ident, loc);
            }

            if (VALID_NUMBER_REGEX.test(ident)) {
                /** @type {TokenType} */
                let numTokenType = TokenTypes.Integer;
                if (isFloatNumberSource(ident)) {
                    numTokenType = TokenTypes.Float;
                }

                return this.#createToken(numTokenType, ident, loc);
            }

            return this.#createToken(TokenTypes.Identifier, ident, loc);
        }

        const char = this.#advance();

        switch (char) {
            case EOF:
                return this.#createToken(TokenTypes.EOF, "", loc);

            // Operators
            case Char.Equals:
                if (this.#peek() === Char.GreaterThan) {
                    this.#advance();
                    return this.#createToken(TokenTypes.Arrow, "=>", loc);
                }
                return this.#createToken(TokenTypes.AssignOp, "=", loc);
            case Char.Question:
                if (this.#peek() === Char.Equals) {
                    this.#advance();
                    return this.#createToken(TokenTypes.ConditionalAssignmentOp, "?=", loc);
                }
                return this.#createIllegalToken("?", loc);
            case Char.LessThan:
                if (this.#peek() === Char.LessThan) {
                    this.#advance();
                    return this.#createToken(TokenTypes.AppendOp, "<<", loc);
                }
                return this.#createIllegalToken("<", loc);

            // Delimiters
            case Char.LF:
                return this.#createToken(
                    TokenTypes.Newline,
                    this.#input.slice(loc.offset, this.#offset),
                    loc,
                );
            case Char.Semicolon:
                return this.#createToken(TokenTypes.Semicolon, ";", loc);
            case Char.Comma:
                return this.#createToken(TokenTypes.Comma, ",", loc);
            case Char.Pipe:
                return this.#createToken(TokenTypes.Pipe, "|", loc);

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
                return this.#createToken(TokenTypes.LeftCurlyBrace, "{", loc);
            case Char.RCurlyBrace:
                // Always popping here to account for the end of embedded values in strings and blocks
                this.#contextStack.pop();
                return this.#createToken(TokenTypes.RightCurlyBrace, "}", loc);
            case Char.LSquareBracket:
                return this.#createToken(TokenTypes.LeftSquareBracket, "[", loc);
            case Char.RSquareBracket:
                return this.#createToken(TokenTypes.RightSquareBracket, "]", loc);
            case Char.LParen:
                return this.#createToken(TokenTypes.LeftParen, "(", loc);
            case Char.RParen:
                return this.#createToken(TokenTypes.RightParen, ")", loc);
            case Char.ForwardSlash:
                if (this.#peek() === Char.ForwardSlash) {
                    this.#advance();
                    this.#contextStack.push(LexerMode.Comment, StringTypes.None);
                    return this.#createToken(TokenTypes.Comment, "//", loc);
                }
                return this.#createIllegalToken("/", loc);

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
                    loc,
                );

            case Char.Dollar:
                if (this.#peek() === Char.Dollar) {
                    this.#advance();
                    if (isIdentifierChar(this.#peek())) {
                        const ident = this.#readIdentifier();
                        return this.#createToken(TokenTypes.ConstantVar, `$$${ident}`, loc);
                    }

                    return this.#createMissingNameToken("$$", "$", loc);
                }

                if (isIdentifierChar(this.#peek())) {
                    const ident = this.#readIdentifier();
                    return this.#createToken(TokenTypes.MutableVar, `$${ident}`, loc);
                }

                return this.#createMissingNameToken("$", "$", loc);

            case Char.At:
                if (isIdentifierChar(this.#peek())) {
                    const ident = this.#readIdentifier();
                    return this.#createToken(TokenTypes.Directive, `@${ident}`, loc);
                }

                return this.#createMissingNameToken("@", "@", loc);

            case Char.Dot:
                if (this.#peek() === Char.Dot && this.#peek(1) === Char.Dot) {
                    this.#advance();
                    this.#advance();
                    return this.#createToken(TokenTypes.Spread, "...", loc);
                }
                return this.#createToken(TokenTypes.Dot, ".", loc);
        }

        return this.#createIllegalToken(String.fromCodePoint(char), loc);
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

    /**
     * @param {string} input
     * @param {LexerOpts} [opts]
     */
    reset(input, opts) {
        this.#input = input;
        if (opts !== undefined) {
            this.#opts = { ...defaultLexerOpts, ...structuredClone(opts) };
        }
        this.#offset = 0;
        this.#row = 1;
        this.#col = 1;
        this.#skipByteOrderMark();
        this.#contextStack.clear();
        this.#diagnostics.length = 0;
    }

    /** @returns {{ tokens: Token[]; diagnostics: Diagnostic[] }} */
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

        return { tokens, diagnostics: this.#diagnostics.splice(0) };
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

class ContextStack {
    /** @type {LexerContext[]} */ #stack = [];

    /** @returns {LexerContext} */
    get current() {
        return (
            this.#stack[this.#stack.length - 1] ?? {
                mode: LexerMode.Default,
                stringDelim: StringTypes.None,
            }
        );
    }

    /**
     * @param {LexerContext["mode"]} mode
     * @param {LexerContext["stringDelim"]} delim
     */
    push(mode, delim) {
        this.#stack.push({ mode, stringDelim: delim });
    }

    pop() {
        this.#stack.pop();
    }

    clear() {
        this.#stack.length = 0;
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
        (codepoint >= 0xa1 && codepoint <= 0xd7ff) ||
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
