/**
 * @import {Diagnostic} from "../diagnostics/types.d.ts"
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
import { literalType } from "./literals.js";

// The grammar of everything longer than a punctuation mark. Each one matches at `lastIndex`.
const SPACE = /[ \t]+/y;
const IDENTIFIER =
    /[^\p{Cc}\p{Cs}\p{White_Space}\p{Default_Ignorable_Code_Point}"#$'(),./:;<=>?@[\\\]`{|}]+/uy;
const WORD =
    /(?!@|=|\?=|\.\.\.|\/\/)(?:[^\p{Cc}\p{Cs}\p{White_Space}\p{Default_Ignorable_Code_Point}"$'(),;=[\\\]`{|}]+|=(?!>))+/uy;
const WORD_END = /$|[ \t\n,;)\]}|]|\r\n|=>/y;
const COMMENT = /(?:[^\p{Cc}\p{Cs}]+|\t)+/uy;
const ESCAPE = /\\(?:u[\da-fA-F]{0,4}|U[\da-fA-F]{0,8}|\r\n|[^])?/uy;

/** The text between the escapes and embedded values of each kind of string. */
const TEXT = {
    DoubleQuote: /(?:[^\p{Cc}\p{Cs}"$\\]+|\$(?!\{))+/uy,
    TripleQuote: /(?:[^\p{Cc}\p{Cs}"$\\]+|[\t\n]|\r\n|\$(?!\{))+/uy,
    SingleQuote: /[^\p{Cc}\p{Cs}']+/uy,
    TripleSingleQuote: /(?:[^\p{Cc}\p{Cs}']+|[\t\n]|\r\n|'(?!''))+/uy,
};

const QUOTES = {
    DoubleQuote: '"',
    TripleQuote: '"""',
    SingleQuote: "'",
    TripleSingleQuote: "'''",
};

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
     * @returns {Token}
     */
    #unexpected(offset) {
        const character = this.#input.startsWith("\r\n", offset)
            ? "\r\n"
            : String.fromCodePoint(this.#input.codePointAt(offset) ?? 0);
        this.#offset = offset + character.length;
        return this.#illegal(
            character,
            offset,
            // Only a string that cannot span lines gets here with a line break.
            character === "\n" || character === "\r\n"
                ? "Expected a closing quote before the end of the line"
                : `Unexpected character ${quoteLiteral(character)}`,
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

    /**
     * Reads a token that ends the arguments of every directive before it.
     *
     * @param {TokenType} type
     * @param {number} offset
     * @param {number} [length]
     * @returns {Token}
     */
    #delimiter(type, offset, length = 1) {
        while (this.#context === "Arguments") {
            this.#leave();
        }
        this.#offset = offset + length;
        return this.#token(type, offset);
    }

    /**
     * Reads an opening bracket. It has a context of its own, so that the bracket that closes it
     * also returns to the string that an embedded value is in, and not one inside the value.
     *
     * @param {TokenType} type
     * @param {number} offset
     * @param {number} [length]
     * @returns {Token}
     */
    #open(type, offset, length = 1) {
        this.#enter(null);
        this.#offset = offset + length;
        return this.#token(type, offset);
    }

    /**
     * @param {TokenType} type
     * @param {number} offset
     * @returns {Token}
     */
    #close(type, offset) {
        const token = this.#delimiter(type, offset);
        this.#leave();
        return token;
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
                return this.#open("DollarLeftCurlyBrace", offset, 2);
            }
        }

        return this.#unexpected(offset);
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
            this.#unexpected(at);
        }
    }

    /** @returns {Token} */
    #readToken() {
        const input = this.#input;
        let offset = this.#offset;
        let character = input[offset];
        while (character === " " || character === "\t") {
            offset += 1;
            character = input[offset];
        }

        this.#offset = offset + 1;
        switch (character) {
            case undefined:
                return this.#delimiter("EOF", offset, 0);

            case "=":
                return input[offset + 1] === ">"
                    ? this.#delimiter("Arrow", offset, 2)
                    : this.#delimiter("AssignOp", offset);
            case "?":
                if (input[offset + 1] === "=") {
                    return this.#delimiter("ConditionalAssignmentOp", offset, 2);
                }
                break;

            case "\r":
                if (input[offset + 1] === "\n") {
                    return this.#delimiter("Newline", offset, 2);
                }
                break;
            case "\n":
                return this.#delimiter("Newline", offset);
            case ";":
                return this.#delimiter("Semicolon", offset);
            case ",":
                return this.#delimiter("Comma", offset);
            case "|":
                return this.#delimiter("Pipe", offset);

            case "{":
                return this.#open("LeftCurlyBrace", offset);
            case "[":
                return this.#open("LeftSquareBracket", offset);
            case "(":
                return this.#open("LeftParen", offset);
            case "}":
                return this.#close("RightCurlyBrace", offset);
            case "]":
                return this.#close("RightSquareBracket", offset);
            case ")":
                return this.#close("RightParen", offset);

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
                return input.startsWith("...", offset)
                    ? this.#delimiter("Spread", offset, 3)
                    : this.#token("Dot", offset);
        }

        this.#offset = offset;
        if (this.#skip(IDENTIFIER)) {
            const literal = input.slice(offset, this.#offset);
            return { type: literalType(literal) ?? "Identifier", literal, offset };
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
        if (this.#input[end] === "(" && literalType(word.literal) === undefined) {
            IDENTIFIER.lastIndex = offset;
            if (IDENTIFIER.test(this.#input) && IDENTIFIER.lastIndex === end) {
                word.type = "Identifier";
                return word;
            }
        }

        if (!this.#endsWord()) {
            const follower = String.fromCodePoint(this.#input.codePointAt(end) ?? 0);
            this.#illegal(follower, end, `Unexpected ${quoteLiteral(follower)} in a word`);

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
