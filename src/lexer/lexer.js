/**
 * @import {Diagnostic} from "../diagnostics/index.js"
 * @import {
 *   LexerOpts,
 *   Quote,
 *   Token,
 *   TokenizeResult,
 *   TokenType
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { literalKind } from "./literals.js";

// The grammar of everything longer than a punctuation mark. Each one matches at `lastIndex`.
const SPACE = /[ \t]+/y;
const IDENTIFIER =
    /(?:[!%&*+\-0-9A-Z^_a-z~]|(?![\p{White_Space}\p{Default_Ignorable_Code_Point}])[\u{A0}-\u{D7FF}\u{E000}-\u{10FFFF}])+/uy;
const WORD =
    /(?!@|=|\?=|\.\.\.|\/\/)(?:[!#%&*+\-./0-9:<>?@A-Z^_a-z~]|=(?!>)|(?![\p{White_Space}\p{Default_Ignorable_Code_Point}])[\u{A0}-\u{D7FF}\u{E000}-\u{10FFFF}])+/uy;
const WORD_END = /$|[ \t\n,;)\]}|]|\r\n|=>/y;
const COMMENT = /[\t -~\u{A0}-\u{D7FF}\u{E000}-\u{10FFFF}]+/uy;
const ESCAPE = /\\(?:u[\da-fA-F]{0,4}|U[\da-fA-F]{0,8}|\r\n|[^])?/uy;

/** The text between the escapes and embedded values of each kind of string. */
const TEXT = {
    DoubleQuote: /(?:[ !#%-[\]-~\u{A0}-\u{D7FF}\u{E000}-\u{10FFFF}]|\$(?!\{))+/uy,
    TripleQuote: /(?:[\t\n !#%-[\]-~\u{A0}-\u{D7FF}\u{E000}-\u{10FFFF}]|\r\n|\$(?!\{))+/uy,
    SingleQuote: /[ -&(-~\u{A0}-\u{D7FF}\u{E000}-\u{10FFFF}]+/uy,
    TripleSingleQuote: /(?:[\t\n -&(-~\u{A0}-\u{D7FF}\u{E000}-\u{10FFFF}]|\r\n|'(?!''))+/uy,
};

const QUOTES = {
    DoubleQuote: '"',
    TripleQuote: '"""',
    SingleQuote: "'",
    TripleSingleQuote: "'''",
};

/** @type {Record<string, TokenType>} */
const LITERALS = { boolean: "Boolean", null: "Null", int: "Integer", float: "Float" };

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

    /** @returns {TokenizeResult} */
    tokenize() {
        /** @type {Token[]} */
        const tokens = [];
        do {
            tokens.push(this.nextToken());
        } while (tokens.at(-1)?.type !== "EOF");
        return { tokens, diagnostics: this.diagnostics };
    }

    /** @returns {Token} */
    nextToken() {
        const context = this.#context;
        if (context === null) {
            return this.#readToken();
        }
        return context === "Arguments" ? this.#readArgument() : this.#readString(context);
    }

    /**
     * Reads what a pattern matches at the current offset.
     *
     * @param {RegExp} pattern
     * @returns {boolean}
     */
    #skip(pattern) {
        pattern.lastIndex = this.#offset;
        if (!pattern.test(this.#input)) {
            return false;
        }
        this.#offset = pattern.lastIndex;
        return true;
    }

    /**
     * Creates the token between `offset` and the current offset.
     *
     * @param {TokenType} type
     * @param {number} offset
     * @returns {Token}
     */
    #token(type, offset) {
        return { type, literal: this.#input.slice(offset, this.#offset), offset };
    }

    /**
     * @param {string} literal
     * @param {number} offset
     * @param {string} reason Location-free description of the problem
     * @returns {Token}
     */
    #illegal(literal, offset, reason) {
        const error = new BconfError("syntax.unexpected", reason, {
            loc: this.#lines.locationAt(offset),
            filename: this.#filename,
        });

        if (!this.#recover) {
            throw error;
        }

        this.#diagnostics.push(error.toDiagnostic());
        return { type: "Illegal", literal, offset };
    }

    /**
     * Reads a character that is not allowed here.
     *
     * @param {number} offset
     * @param {string} [place]
     * @returns {Token}
     */
    #unexpected(offset, place = "") {
        const character = this.#input.startsWith("\r\n", offset)
            ? "\r\n"
            : String.fromCodePoint(this.#input.codePointAt(offset) ?? 0);
        this.#offset = offset + character.length;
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
     * @param {Quote} quote
     * @returns {Token}
     */
    #readString(quote) {
        const input = this.#input;
        const offset = this.#offset;

        if (this.#skip(TEXT[quote])) {
            return this.#token("Text", offset);
        }

        if (offset === input.length || input.startsWith(QUOTES[quote], offset)) {
            return this.#readToken();
        }

        if (quote === "DoubleQuote" || quote === "TripleQuote") {
            if (this.#skip(ESCAPE)) {
                return this.#token("EscapeSequence", offset);
            }
            if (input.startsWith("${", offset)) {
                this.#enter(null);
                this.#offset += 2;
                return this.#token("DollarLeftCurlyBrace", offset);
            }
        }

        return this.#unexpected(offset, " in a string");
    }

    /**
     * @param {number} offset
     * @returns {Token}
     */
    #readComment(offset) {
        const input = this.#input;

        while (true) {
            this.#skip(COMMENT);
            const at = this.#offset;
            if (at === input.length || input[at] === "\n" || input.startsWith("\r\n", at)) {
                return this.#token("Comment", offset);
            }
            this.#unexpected(at, " in a comment");
        }
    }

    /** @returns {Token} */
    #readToken() {
        const input = this.#input;
        let offset = this.#offset;
        while (input[offset] === " " || input[offset] === "\t") {
            offset += 1;
        }

        this.#offset = offset + 1;
        switch (input[offset]) {
            case undefined:
                this.#offset = offset;
                this.#leaveArguments();
                return this.#token("EOF", offset);

            case "=":
                this.#leaveArguments();
                if (input[offset + 1] === ">") {
                    this.#offset += 1;
                    return this.#token("Arrow", offset);
                }
                return this.#token("AssignOp", offset);
            case "?":
                if (input[offset + 1] === "=") {
                    this.#offset += 1;
                    this.#leaveArguments();
                    return this.#token("ConditionalAssignmentOp", offset);
                }
                break;

            case "\r":
                if (input[offset + 1] !== "\n") {
                    break;
                }
                this.#offset += 1;
                this.#leaveArguments();
                return this.#token("Newline", offset);
            case "\n":
                this.#leaveArguments();
                return this.#token("Newline", offset);
            case ";":
                this.#leaveArguments();
                return this.#token("Semicolon", offset);
            case ",":
                this.#leaveArguments();
                return this.#token("Comma", offset);
            case "|":
                this.#leaveArguments();
                return this.#token("Pipe", offset);

            // A bracket opens a context of its own, so that the one that closes it also returns to
            // the string that an embedded value is in, and not one inside the value.
            case "{":
                this.#enter(null);
                return this.#token("LeftCurlyBrace", offset);
            case "[":
                this.#enter(null);
                return this.#token("LeftSquareBracket", offset);
            case "(":
                this.#enter(null);
                return this.#token("LeftParen", offset);
            case "}":
                this.#leaveArguments();
                this.#leave();
                return this.#token("RightCurlyBrace", offset);
            case "]":
                this.#leaveArguments();
                this.#leave();
                return this.#token("RightSquareBracket", offset);
            case ")":
                this.#leaveArguments();
                this.#leave();
                return this.#token("RightParen", offset);

            case "/":
                if (input[offset + 1] === "/") {
                    return this.#readComment(offset);
                }
                break;

            case '"':
                return this.#readQuote(offset, "DoubleQuote", "TripleQuote");
            case "'":
                return this.#readQuote(offset, "SingleQuote", "TripleSingleQuote");

            case "$":
                return this.#skip(IDENTIFIER)
                    ? this.#token("Variable", offset)
                    : this.#illegal("$", offset, "Expected a name after `$`");
            case "@":
                if (!this.#skip(IDENTIFIER)) {
                    return this.#illegal("@", offset, "Expected a name after `@`");
                }
                this.#enter("Arguments");
                return this.#token("Directive", offset);

            case ".":
                if (input.startsWith("...", offset)) {
                    this.#offset += 2;
                    this.#leaveArguments();
                    return this.#token("Spread", offset);
                }
                return this.#token("Dot", offset);
        }

        this.#offset = offset;
        if (this.#skip(IDENTIFIER)) {
            const literal = input.slice(offset, this.#offset);
            const kind = literalKind(literal);
            const type = kind === undefined ? "Identifier" : LITERALS[kind];
            return { type: /** @type {TokenType} */ (type), literal, offset };
        }

        return this.#unexpected(offset);
    }

    /**
     * Opens or closes a string.
     *
     * @param {number} offset
     * @param {Quote} single
     * @param {Quote} triple
     * @returns {Token}
     */
    #readQuote(offset, single, triple) {
        const type = this.#input.startsWith(QUOTES[triple], offset) ? triple : single;
        this.#offset = offset + QUOTES[type].length;

        if (this.#context === type) {
            this.#leave();
        } else {
            this.#enter(type);
        }

        return this.#token(type, offset);
    }

    /**
     * Reads the next token in a directive's arguments. A word only starts after whitespace. An
     * identifier directly followed by `(` is still an `Identifier` for a modifier.
     *
     * @returns {Token}
     */
    #readArgument() {
        const spaced = this.#skip(SPACE);
        const offset = this.#offset;
        if (!spaced || !this.#skip(WORD)) {
            return this.#readToken();
        }

        const word = this.#token("Word", offset);
        const end = this.#offset;
        if (this.#input[end] === "(" && literalKind(word.literal) === undefined) {
            IDENTIFIER.lastIndex = offset;
            if (IDENTIFIER.test(this.#input) && IDENTIFIER.lastIndex === end) {
                word.type = "Identifier";
                return word;
            }
        }

        if (!this.#endsWord()) {
            const follower = String.fromCodePoint(this.#input.codePointAt(end) ?? 0);
            this.#illegal(
                follower,
                end,
                `Expected whitespace or a delimiter after the word but found ${quoteLiteral(follower)}`,
            );

            // In recovery, skip the malformed text up to the next boundary.
            do {
                this.#offset += 1;
            } while (!this.#endsWord());
        }

        return word;
    }

    /** @returns {boolean} Whether a word can end at the current offset */
    #endsWord() {
        WORD_END.lastIndex = this.#offset;
        return WORD_END.test(this.#input);
    }
}
