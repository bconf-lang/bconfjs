/**
 * @import {
 *   Diagnostic,
 *   RelatedInformation
 * } from "../diagnostics/index.d.ts"
 * @import {ErrorCode} from "../diagnostics/types.d.ts"
 * @import {
 *   Token,
 *   TokenType
 * } from "../lexer/index.d.ts"
 * @import {Literal} from "../lexer/internal.d.ts"
 * @import {
 *   ArrayLiteralNode,
 *   AssignmentOperator,
 *   BadExpression,
 *   BadStatement,
 *   BlockLiteralNode,
 *   DirectiveNode,
 *   DocumentNode,
 *   Expression,
 *   KeyComponent,
 *   KeyPathNode,
 *   KeyValueNode,
 *   ModifierNode,
 *   ResolverBranchNode,
 *   ResolverNode,
 *   SpreadNode,
 *   Statement,
 *   StringChunk,
 *   StringLiteralNode,
 *   WordNode
 * } from "./ast.d.ts"
 * @import {
 *   Container,
 *   List,
 *   NodeType,
 *   ParseResult,
 *   ParserOpts
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { describeToken, quoteLiteral } from "../diagnostics/utils.js";
import { Lexer } from "../lexer/lexer.js";
import {
    classifyLiteral,
    endsWord,
    isWordStart,
    literalKind,
    parseNumericLiteral,
    readNumberLiteral,
    wordEnd,
} from "../lexer/utils.js";

/**
 * How many segments a key path can have, and how deep values can nest. Parsing and evaluation
 * recurse once per level, so without a limit deep input would overflow the stack.
 */
const DEFAULT_MAX_DEPTH = 256;
/** How many tokens that were already read are kept before they are freed. */
const MAX_READ_TOKENS = 1024;

/** @type {Token} */
const END = { type: "EOF", literal: "", offset: 0 };

/** @type {ReadonlyMap<TokenType, TokenType>} */
const OPEN_TO_CLOSE = new Map([
    ["LeftParen", "RightParen"],
    ["LeftSquareBracket", "RightSquareBracket"],
    ["LeftCurlyBrace", "RightCurlyBrace"],
    ["DollarLeftCurlyBrace", "RightCurlyBrace"],
]);

/** @type {ReadonlySet<TokenType>} */
const CLOSING = new Set(OPEN_TO_CLOSE.values());

/** @type {ReadonlyMap<TokenType, AssignmentOperator>} */
const OPERATORS = new Map([
    ["AssignOp", "="],
    ["ConditionalAssignmentOp", "?="],
]);

/** @type {ReadonlySet<TokenType>} What can follow the key path of a statement with a value */
const AFTER_KEY_PATH = new Set(OPERATORS.keys());

/** @type {ReadonlySet<TokenType>} */
const KEY_START = new Set([
    "Identifier",
    "Integer",
    "Float",
    "Boolean",
    "Null",
    "Variable",
    "DoubleQuote",
    "SingleQuote",
]);

/** @type {ReadonlySet<TokenType>} Values that can contain other values */
const NESTING = new Set([
    "LeftParen",
    "LeftCurlyBrace",
    "LeftSquareBracket",
    "Identifier",
    "Directive",
    "DoubleQuote",
    "TripleQuote",
    "SingleQuote",
    "TripleSingleQuote",
]);

/** @type {ReadonlySet<TokenType>} Tokens that open and close a string. */
const QUOTES = new Set(["DoubleQuote", "TripleQuote", "SingleQuote", "TripleSingleQuote"]);

/** @type {ReadonlySet<TokenType>} */
const SPREADABLE = new Set([
    "LeftParen",
    "LeftCurlyBrace",
    "LeftSquareBracket",
    "Identifier",
    "Directive",
    "Variable",
]);

/** @type {ReadonlySet<TokenType>} */
const ARGUMENT_START = new Set([...KEY_START, ...NESTING, "Word"]);

/** @type {ReadonlySet<TokenType>} Recovery stops at these where statements are read */
const STATEMENT_STOP = new Set(["Newline", "Semicolon", "RightCurlyBrace", "EOF"]);

/** @type {ReadonlySet<TokenType>} Where a statement can go on if an index has no `]` */
const AFTER_INDEX = new Set(["RightSquareBracket", ...AFTER_KEY_PATH, ...STATEMENT_STOP]);

/** @type {Container} */
const DOCUMENT = { name: "document", close: "EOF", expected: "", stop: STATEMENT_STOP };

/** @type {Container} */
const BLOCK = {
    name: "block",
    close: "RightCurlyBrace",
    expected: "`}`",
    stop: STATEMENT_STOP,
};

/** @type {Container} */
const INDEX = {
    name: "array index",
    close: "RightSquareBracket",
    expected: "`]`",
    stop: new Set(["RightSquareBracket"]),
};

/** @type {Container} */
const EMBEDDED = {
    name: "embedded value",
    close: "RightCurlyBrace",
    expected: "`}`",
    stop: new Set(["RightCurlyBrace"]),
};

/** @type {List} */
const ARRAY = {
    name: "array",
    close: "RightSquareBracket",
    expected: "`]`",
    stop: new Set(["Comma", "RightSquareBracket"]),
    separator: "Comma",
};

/** @type {List} */
const ARGUMENTS = {
    name: "modifier arguments",
    close: "RightParen",
    expected: "`)`",
    stop: new Set(["Comma", "RightParen"]),
    separator: "Comma",
};

/** @type {List} */
const RESOLVER = {
    name: "resolver",
    close: "RightParen",
    expected: "`)`",
    stop: new Set(["Pipe", "RightParen"]),
    separator: "Pipe",
};

/** What the escape sequences that stand for one character become. */
const ESCAPES = new Map([
    ['"', '"'],
    ["$", "$"],
    ["\\", "\\"],
    ["b", "\b"],
    ["f", "\f"],
    ["n", "\n"],
    ["r", "\r"],
    ["t", "\t"],
]);

/** Parses the source of one document. */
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
        const { document, diagnostics } = readDocument(
            () => lexer.nextToken(),
            () => lexer.nextArgumentToken(),
            this.#source,
            this.#opts,
        );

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
    return readDocument(
        () => tokens[index++] ?? END,
        (cursor) => {
            const token = tokens[index] ?? END;

            if (isWordStart(source, token.offset)) {
                const end = wordEnd(source, token.offset);
                const next = tokens[index + 1];
                const isModifier =
                    token.type === "Identifier" &&
                    next !== undefined &&
                    next.type === "LeftParen" &&
                    next.offset === end;

                if (isModifier) {
                    index++;
                    return token;
                }

                while (true) {
                    const following = tokens[index];
                    if (following === undefined || following.offset >= end) {
                        break;
                    }
                    index++;
                }

                const following = tokens[index];
                if (following !== undefined && following.offset === end && !endsWord(source, end)) {
                    const follower = String.fromCodePoint(source.codePointAt(end) ?? 0);
                    cursor.raise(
                        following,
                        "syntax.unexpected",
                        `Expected whitespace or a delimiter after the word but found ${quoteLiteral(follower)}`,
                    );

                    // Match the lexer's recovery: skip the malformed text up to the next boundary.
                    let boundary = end;
                    while (!endsWord(source, boundary)) {
                        boundary += (source.codePointAt(boundary) ?? 0) > 0xffff ? 2 : 1;
                    }
                    while (index < tokens.length) {
                        const skipped = tokens[index];
                        if (skipped === undefined || skipped.offset >= boundary) {
                            break;
                        }
                        index++;
                    }
                }

                return {
                    type: "Word",
                    literal: source.slice(token.offset, end),
                    offset: token.offset,
                };
            }

            index++;
            return token;
        },
        source,
        opts,
    );
}

/**
 * @param {() => Token} nextToken
 * @param {((cursor: TokenCursor) => Token) | undefined} nextArgumentToken
 * @param {string} source
 * @param {ParserOpts} opts
 * @returns {ParseResult}
 */
function readDocument(nextToken, nextArgumentToken, source, opts) {
    const { filename, endPositions } = opts;
    const cursor = new TokenCursor(nextToken, source, opts, nextArgumentToken);
    const body = readStatements(cursor, DOCUMENT);
    /** @type {DocumentNode} */
    const document = { type: "doc", body, source, start: 0 };

    if (endPositions) {
        document.end = cursor.peek().offset;
    }

    if (filename !== undefined) {
        document.filename = String(filename);
    }

    return { document, diagnostics: cursor.diagnostics };
}

/**
 * Parses a string such as `server.hosts[0]` as one key path. Throws a `BconfError` if the string is
 * anything else. Offsets and locations are relative to the string.
 *
 * @param {string} source
 * @returns {KeyPathNode}
 */
export function parseKeyPath(source) {
    const lexer = new Lexer(source);
    const cursor = new TokenCursor(() => lexer.nextToken(), source);
    const start = cursor.peek().offset;
    const path = readKeyPath(cursor);

    if (start > 0) {
        cursor.raise(
            { offset: 0 },
            "syntax.unexpected",
            "Unexpected whitespace before the key path",
        );
    }

    const next = cursor.peek();
    if (next.type !== "EOF") {
        cursor.raise(
            next,
            "syntax.unexpected",
            `Expected the end of the key path but found ${describeToken(next)}`,
        );
    }

    if (cursor.isAfterGap()) {
        cursor.raise(
            { offset: source.trimEnd().length },
            "syntax.unexpected",
            "Unexpected whitespace after the key path",
        );
    }

    return path;
}

/**
 * A position in the tokens, and what the grammar rules share while they read: the open containers,
 * the depth, and how errors are handled. It knows nothing about the rules themselves.
 */
class TokenCursor {
    /** @type {() => Token} */ #nextToken;
    /** @type {((cursor: TokenCursor) => Token) | undefined} */ #nextArgumentToken;
    /** @type {Token[]} The tokens around the current one */ #tokens = [];
    /** @type {string} */ #source;
    /** @type {LineIndex} */ #lines;
    /** @type {string | undefined} */ #filename;
    /** @type {boolean} */ #endPositions;
    /** @type {boolean} */ #recover;
    /** @type {number} */ #pos = 0;
    /** @type {number} */ #end = 0;
    /** @type {Container[]} Open containers, the current one last */ #containers = [DOCUMENT];
    /** @type {number | null} */ #lastErrorOffset = null;
    /** @type {number} */ maxDepth;
    /** @type {number} How many values the current one is nested in */ depth = 0;
    /** @type {Diagnostic[]} */ diagnostics = [];

    /**
     * @param {() => Token} nextToken
     * @param {string} source Source of the tokens
     * @param {ParserOpts} [opts]
     * @param {(cursor: TokenCursor) => Token} [nextArgumentToken]
     */
    constructor(nextToken, source, opts = {}, nextArgumentToken) {
        this.#nextToken = nextToken;
        this.#nextArgumentToken = nextArgumentToken;
        this.#source = source;
        this.#lines = new LineIndex(source);
        this.#recover = opts.recover ?? false;
        this.#endPositions = opts.endPositions ?? false;
        this.maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
    }

    /**
     * @param {number} [offset]
     * @returns {Token}
     */
    peek(offset = 0) {
        return this.#at(this.#pos + offset);
    }

    /** @returns {Token} The next token, read in a directive argument position if possible. */
    peekArgument() {
        return this.#at(this.#pos, true);
    }

    /**
     * @param {number} index
     * @param {boolean} [argument]
     * @returns {Token}
     */
    #at(index, argument = false) {
        while (index >= this.#tokens.length) {
            if (this.#tokens.at(-1)?.type === "EOF") {
                return END;
            }

            const token =
                argument && this.#nextArgumentToken !== undefined
                    ? this.#nextArgumentToken(this)
                    : this.#nextToken();
            this.#tokens.push(token);

            // A lexer that does not recover throws instead, so these come from `parseTokens`.
            if (token.type === "Illegal" && !this.#recover) {
                this.raise(token, "syntax.unexpected", `Unexpected ${describeToken(token)}`);
            }
        }

        return /** @type {Token} */ (this.#tokens[index]);
    }

    /** @returns {Token} */
    advance() {
        const token = this.peek();
        if (token.type !== "EOF") {
            this.#pos++;

            // Nothing looks back further than one token, so the ones before that can be freed.
            if (this.#pos > MAX_READ_TOKENS) {
                this.#tokens = this.#tokens.slice(this.#pos - 1);
                this.#pos = 1;
            }

            if (this.#endPositions && token.type !== "Newline" && token.type !== "Comment") {
                this.#end = token.offset + token.literal.length;
            }
        }

        return token;
    }

    /**
     * Skips newlines and comments.
     *
     * @returns {boolean} Whether there was a newline
     */
    skipLines() {
        let newline = false;

        while (true) {
            const { type } = this.peek();

            if (type === "Newline") {
                newline = true;
            } else if (type !== "Comment") {
                return newline;
            }

            this.advance();
        }
    }

    /** @returns {boolean} Whether whitespace comes before the current token. */
    isAfterGap() {
        const previous = this.#tokens[this.#pos - 1];
        return (
            previous !== undefined && this.peek().offset > previous.offset + previous.literal.length
        );
    }

    /** @returns {string | undefined} The character directly after the last consumed token. */
    charAfter() {
        const previous = this.#tokens[this.#pos - 1];
        return previous === undefined
            ? undefined
            : this.#source[previous.offset + previous.literal.length];
    }

    /** @returns {boolean} Whether the current token is the first one on its line. */
    isFirstOnLine() {
        return this.#tokens[this.#pos - 1]?.type === "Newline";
    }

    /**
     * Completes a node whose tokens were all consumed.
     *
     * @template {{ type: NodeType; start: number; end?: number }} T
     * @param {T} node
     * @returns {T}
     */
    finish(node) {
        if (this.#endPositions) {
            // A bad node that consumed nothing can start past the last token. Moving the end there
            // keeps it inside its parents.
            this.#end = Math.max(node.start, this.#end);
            node.end = this.#end;
        }

        return node;
    }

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
     * Reports an error. Throws it unless the parser recovers.
     *
     * @param {{ offset: number }} token
     * @param {ErrorCode} code
     * @param {string} reason Location-free description of the problem
     * @param {RelatedInformation[]} [related]
     */
    raise(token, code, reason, related) {
        const error = new BconfError(code, reason, {
            loc: this.#lines.locationAt(token.offset),
            filename: this.#filename,
            related,
        });

        if (!this.#recover) {
            throw error;
        }

        this.#lastErrorOffset = token.offset;
        this.diagnostics.push(error.toDiagnostic());
    }

    /**
     * Reports an error at the current token, then skips to where the container can continue.
     *
     * @param {ErrorCode} code
     * @param {string} reason Location-free description of the problem
     * @param {RelatedInformation[]} [related]
     * @param {ReadonlySet<TokenType>} [stop]
     * @returns {BadExpression}
     */
    fail(code, reason, related, stop) {
        const token = this.peek();

        // The lexer already reported an illegal token.
        if (token.type !== "Illegal") {
            this.raise(token, code, reason, related);
        }

        return this.skip({ type: "badExpression", start: token.offset }, stop);
    }

    /**
     * Fails because the current token is not what should come here.
     *
     * @param {string} what What should have come here, such as `a value`
     * @param {RelatedInformation[]} [related]
     * @param {ReadonlySet<TokenType>} [stop]
     * @returns {BadExpression}
     */
    expected(what, related, stop) {
        return this.fail(
            "syntax.unexpected",
            `Expected ${what} but found ${describeToken(this.peek())}`,
            related,
            stop,
        );
    }

    /**
     * Reports that a container has no closing token here.
     *
     * @param {Container} container
     * @param {Token} open
     * @param {{ separator?: string; stop?: ReadonlySet<TokenType> }} [opts] `separator` is what
     *   else could come here
     * @returns {BadExpression}
     */
    failUnclosed({ name, expected }, open, { separator, stop } = {}) {
        const related = [
            { reason: `${name} opened here`, loc: this.#lines.locationAt(open.offset) },
        ];

        return this.peek().type === "EOF"
            ? this.fail(
                  "syntax.unclosed",
                  `Unclosed ${name}: expected ${expected} before end of input`,
                  related,
              )
            : this.expected(
                  separator === undefined
                      ? `${expected} to close the ${name}`
                      : `${separator} or ${expected}`,
                  related,
                  stop,
              );
    }

    /** @returns {boolean} Whether the last error is at the current token. */
    isReported() {
        return this.#lastErrorOffset === this.peek().offset;
    }

    /**
     * Whether the current token cannot belong to the current container: it closes one around it, or
     * starts a statement on its own line. Only recovery gets this far, other errors are thrown.
     *
     * @returns {boolean}
     */
    isOutside() {
        const { type } = this.peek();
        const { close, stop } = this.#current;
        return (
            this.#recover &&
            ((type !== close && this.#closesOuter(type)) ||
                (stop !== STATEMENT_STOP && this.#startsStatement()))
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

        let index = this.#pos;

        while (index !== -1 && KEY_START.has(this.#typeAt(index))) {
            index = this.#skipBalanced(index);

            while (index !== -1 && this.#typeAt(index) === "LeftSquareBracket") {
                index = this.#skipBalanced(index);
            }

            if (index === -1 || this.#typeAt(index) !== "Dot") {
                return index !== -1 && AFTER_KEY_PATH.has(this.#typeAt(index));
            }

            index++;
        }

        return false;
    }

    /**
     * @param {number} index
     * @returns {TokenType}
     */
    #typeAt(index) {
        return this.#at(index).type;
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
            const type = this.#typeAt(i);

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
     * @param {ReadonlySet<TokenType>} [stop]
     * @returns {T}
     */
    skip(bad, stop = this.#current.stop) {
        /** @type {TokenType[]} */
        const expected = [];
        // How often each closer is in `expected`, so a mismatched one needs no search.
        /** @type {Map<TokenType | undefined, number>} */
        const counts = new Map();

        while (true) {
            const { type } = this.peek();

            if (type === "EOF" || (expected.length === 0 && stop.has(type))) {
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

/**
 * @param {TokenCursor} cursor
 * @returns {BlockLiteralNode}
 */
function readBlock(cursor) {
    const open = cursor.advance();
    cursor.enter(BLOCK);
    const body = readStatements(cursor, BLOCK);

    if (cursor.peek().type === BLOCK.close) {
        cursor.advance();
    } else {
        const bad = cursor.failUnclosed(BLOCK, open);
        body.push(cursor.finish({ type: "badStatement", start: bad.start }));
    }

    cursor.leave();
    return cursor.finish({ type: "block", body, start: open.offset });
}

/**
 * Reads the statements of a block or a document, up to its closing token.
 *
 * @param {TokenCursor} cursor
 * @param {Container} container
 * @returns {Statement[]}
 */
function readStatements(cursor, { close }) {
    /** @type {Statement[]} */
    const body = [];

    while (true) {
        cursor.skipLines();
        const token = cursor.peek();

        if (token.type === close || token.type === "EOF") {
            break;
        }

        if (token.type === "Semicolon") {
            cursor.advance();
            continue;
        }

        if (cursor.isOutside()) {
            cursor.expected("a statement");
            break;
        }

        body.push(readStatement(cursor));

        const isNextLine = cursor.skipLines() || cursor.isFirstOnLine();
        const next = cursor.peek();
        const isEnd =
            isNextLine || next.type === close || next.type === "Semicolon" || next.type === "EOF";

        // A statement that read nothing failed on this token already.
        if (isEnd && next !== token) {
            continue;
        }

        if (!cursor.isReported()) {
            cursor.expected("a newline or semicolon after the statement");
        }

        if (cursor.isOutside()) {
            break;
        }

        // Recovery can stop at the same token again, so move past it.
        if (cursor.peek() === next) {
            cursor.advance();
        }
    }

    // Copying it frees the room that `push` reserved for more items.
    return body.slice();
}

/**
 * @param {TokenCursor} cursor
 * @returns {Statement}
 */
function readStatement(cursor) {
    const { type, offset } = cursor.peek();

    if (KEY_START.has(type)) {
        return readKeyValue(cursor);
    }

    if (type === "Spread") {
        return readSpread(cursor);
    }

    if (type === "Directive") {
        return readDirective(cursor);
    }

    cursor.expected("a statement");
    return cursor.finish({ type: "badStatement", start: offset });
}

/**
 * @param {TokenCursor} cursor
 * @returns {KeyValueNode}
 */
function readKeyValue(cursor) {
    const start = cursor.peek().offset;
    const path = readKeyPath(cursor);
    const op = OPERATORS.get(cursor.peek().type) ?? null;

    if (op !== null) {
        cursor.advance();
    }

    return cursor.finish({
        type: "keyValue",
        path,
        op,
        value: op === null ? null : readValue(cursor),
        start,
    });
}

/**
 * @param {TokenCursor} cursor
 * @returns {KeyPathNode}
 */
function readKeyPath(cursor) {
    const start = cursor.peek().offset;
    return cursor.finish({ type: "keyPath", segments: readSegments(cursor), start });
}

/**
 * Reads a key and the `.key` and `[0]` parts after it. Directly written rather than after
 * whitespace only, except at the top level of a directive argument where whitespace starts the next
 * argument.
 *
 * @param {TokenCursor} cursor
 * @param {boolean} [argument]
 * @returns {KeyComponent[]}
 */
function readSegments(cursor, argument = false) {
    const segments = [readKey(cursor)];

    while (true) {
        if (argument) {
            const next = cursor.charAfter();
            if (next !== "." && next !== "[") {
                break;
            }
        }

        const { type } = cursor.peek();
        const isDot = type === "Dot";

        if (!isDot && type !== "LeftSquareBracket") {
            break;
        }

        if (segments.length >= cursor.maxDepth) {
            segments.push(
                cursor.fail("syntax.too-deep", `Nesting is deeper than ${cursor.maxDepth} levels`),
            );
            break;
        }

        if (cursor.isAfterGap()) {
            const position = isDot ? "before `.`" : "before `[`";
            segments.push(cursor.fail("syntax.unexpected", `Unexpected whitespace ${position}`));
            break;
        }

        if (!isDot) {
            segments.push(readIndex(cursor));
            continue;
        }

        cursor.advance();

        if (cursor.isAfterGap()) {
            segments.push(cursor.fail("syntax.unexpected", "Unexpected whitespace after `.`"));
            break;
        }

        segments.push(readKey(cursor));
    }

    // Copying it frees the room that `push` reserved for more items.
    return segments.slice();
}

/**
 * @param {TokenCursor} cursor
 * @returns {KeyComponent}
 */
function readKey(cursor) {
    const token = cursor.peek();

    switch (token.type) {
        case "Identifier":
        case "Integer":
        case "Float":
        case "Boolean":
        case "Null":
            cursor.advance();
            return cursor.finish({ type: "identifier", name: token.literal, start: token.offset });
        case "Variable":
            cursor.advance();
            return cursor.finish({ type: "variableKey", name: token.literal, start: token.offset });
        case "DoubleQuote":
        case "SingleQuote": {
            const key = readString(cursor);

            if (key.type === "string" && key.chunks.length === 0) {
                cursor.raise(token, "syntax.empty-key", "Quoted keys cannot be empty");
                return cursor.finish({ type: "badExpression", start: token.offset });
            }

            return key;
        }
        default:
            return cursor.expected("a key");
    }
}

/**
 * @param {TokenCursor} cursor
 * @returns {KeyComponent}
 */
function readIndex(cursor) {
    const open = cursor.advance();
    cursor.enter(INDEX);
    cursor.skipLines();

    const token = cursor.peek();
    /** @type {KeyComponent} */
    let index;

    if (token.type === "Integer") {
        cursor.advance();
        index = { type: "indexKey", index: parseNumericLiteral(token.literal), start: open.offset };
        cursor.skipLines();

        if (cursor.peek().type !== INDEX.close) {
            index = cursor.failUnclosed(INDEX, open, { stop: AFTER_INDEX });
        }
    } else {
        index = cursor.expected("an integer array index");
    }

    if (cursor.peek().type === INDEX.close) {
        cursor.advance();
    }

    cursor.leave();
    return index.type === "badExpression" ? index : cursor.finish(index);
}

/**
 * @param {TokenCursor} cursor
 * @param {boolean} [argument] Whether this is the top level of a directive argument
 * @returns {Expression}
 */
function readValue(cursor, argument = false) {
    if (cursor.depth >= cursor.maxDepth && NESTING.has(cursor.peek().type)) {
        return cursor.fail("syntax.too-deep", `Nesting is deeper than ${cursor.maxDepth} levels`);
    }

    cursor.depth++;
    const value = readValueOfType(cursor, cursor.peek(), argument);
    cursor.depth--;
    return value;
}

/**
 * @param {TokenCursor} cursor
 * @param {Token} token
 * @param {boolean} [argument]
 * @returns {Expression}
 */
function readValueOfType(cursor, token, argument = false) {
    switch (token.type) {
        case "DoubleQuote":
        case "TripleQuote":
        case "SingleQuote":
        case "TripleSingleQuote":
            return readString(cursor);
        case "Integer":
        case "Float":
            return readNumber(cursor);
        case "Boolean":
            cursor.advance();
            return cursor.finish({
                type: "boolean",
                value: token.literal === "true",
                start: token.offset,
            });
        case "Null":
            cursor.advance();
            return cursor.finish({ type: "null", start: token.offset });
        case "Variable":
            return cursor.finish({
                type: "variable",
                segments: readSegments(cursor, argument),
                start: token.offset,
            });
        case "Identifier":
            return readModifier(cursor);
        case "LeftParen":
            return readResolver(cursor);
        case "LeftCurlyBrace":
            return readBlock(cursor);
        case "LeftSquareBracket":
            return readArray(cursor);
        case "Directive":
            return readDirective(cursor);
        default:
            return cursor.expected("a value");
    }
}

/**
 * The lexer does not know whether `1.5` is a number or a key path, so it splits it into tokens.
 *
 * @param {TokenCursor} cursor
 * @returns {Expression}
 */
function readNumber(cursor) {
    const { type, literal, offset } = cursor.advance();
    let source = literal;
    // The lexer already told ints from floats, so only a number split at its dot is classified again.
    let isFloat = type === "Float";

    if (type === "Integer" && cursor.peek().type === "Dot") {
        const dot = cursor.peek();
        const fraction = cursor.peek(1);
        const joined = `${literal}.${fraction.literal}`;
        const kind =
            dot.offset === offset + literal.length && fraction.offset === dot.offset + 1
                ? literalKind(joined)
                : undefined;

        if (kind === "int" || kind === "float") {
            source = joined;
            isFloat = kind === "float";
            cursor.advance();
            cursor.advance();
        }
    }

    const node = literalNode(cursor, readNumberLiteral(source, isFloat), offset);
    if (node !== null) {
        return node;
    }

    cursor.raise(
        { offset },
        "syntax.number-out-of-range",
        `Numeric literal ${quoteLiteral(source)} is out of range`,
    );
    return cursor.finish({ type: "badExpression", start: offset });
}

/**
 * @param {TokenCursor} cursor
 * @param {Literal | undefined} literal
 * @param {number} start
 * @returns {WordNode["value"]} `null` if it is not a literal or is out of range
 */
function literalNode(cursor, literal, start) {
    switch (literal?.type) {
        case "int":
            return cursor.finish({ type: "int", value: literal.value, start });
        case "float":
            return cursor.finish({ type: "float", value: literal.value, start });
        case "boolean":
            return cursor.finish({ type: "boolean", value: literal.value, start });
        case "null":
            return cursor.finish({ type: "null", start });
        default:
            return null;
    }
}

/**
 * @param {TokenCursor} cursor
 * @returns {ArrayLiteralNode}
 */
function readArray(cursor) {
    const { offset } = cursor.peek();
    const values = readList(cursor, ARRAY, readValueOrSpread, (bad) => bad);
    return cursor.finish({ type: "array", values, start: offset });
}

/**
 * @param {TokenCursor} cursor
 * @returns {ModifierNode | BadExpression}
 */
function readModifier(cursor) {
    // A name on its own is not a value. It could be text without quotes or a modifier without `(`.
    if (cursor.peek(1).type !== "LeftParen") {
        return cursor.expected("a value");
    }

    const name = cursor.advance();
    if (cursor.isAfterGap()) {
        return cursor.fail("syntax.unexpected", "Unexpected whitespace before `(`");
    }

    const args = readList(cursor, ARGUMENTS, readValueOrSpread, (bad) => bad);
    return cursor.finish({ type: "modifier", name: name.literal, args, start: name.offset });
}

/**
 * @param {TokenCursor} cursor
 * @returns {ResolverNode}
 */
function readResolver(cursor) {
    const { offset } = cursor.peek();
    const branches = readList(cursor, RESOLVER, readBranch, (bad) =>
        cursor.finish({
            type: "resolverBranch",
            value: bad,
            start: bad.start,
        }),
    );
    return cursor.finish({ type: "resolver", branches, start: offset });
}

/**
 * @param {TokenCursor} cursor
 * @returns {ResolverBranchNode}
 */
function readBranch(cursor) {
    const first = cursor.peek();
    let value = readValue(cursor);
    /** @type {Expression | undefined} */
    let condition;

    cursor.skipLines();

    if (cursor.peek().type === "Arrow") {
        condition = value;

        switch (value.type) {
            case "boolean":
            case "variable":
            case "modifier":
            case "resolver":
            case "directive":
            case "badExpression":
                break;
            default: {
                cursor.raise(
                    first,
                    "syntax.invalid-value",
                    "Resolver conditions must be a boolean or dynamic value",
                );
                condition = cursor.finish({ type: "badExpression", start: value.start });
            }
        }

        cursor.advance();
        cursor.skipLines();
        value = readValue(cursor);
        cursor.skipLines();
    }

    const { offset: start } = first;
    return cursor.finish(
        condition === undefined
            ? { type: "resolverBranch", value, start }
            : { type: "resolverBranch", condition, value, start },
    );
}

/**
 * @param {TokenCursor} cursor
 * @returns {DirectiveNode}
 */
function readDirective(cursor) {
    const name = cursor.advance();
    /** @type {DirectiveNode["args"]} */
    const args = [];

    // An argument can end on a later line, and recovery inside one can read past its line.
    while (true) {
        const token = cursor.peekArgument();
        if (!ARGUMENT_START.has(token.type) || cursor.isFirstOnLine()) {
            break;
        }
        const { type, literal, offset } = token;

        if (!cursor.isAfterGap()) {
            args.push(
                cursor.fail(
                    "syntax.unexpected",
                    "Expected whitespace before the directive argument",
                ),
            );
            break;
        }

        if (
            type === "Word" ||
            type === "Integer" ||
            type === "Float" ||
            type === "Boolean" ||
            type === "Null"
        ) {
            cursor.advance();
            const value = literalNode(cursor, classifyLiteral(literal), offset);
            args.push(cursor.finish({ type: "word", text: literal, value, start: offset }));
        } else {
            args.push(readValue(cursor, true));
        }
    }

    return cursor.finish({
        type: "directive",
        name: name.literal,
        // Copying it frees the room that `push` reserved for more items.
        args: args.slice(),
        start: name.offset,
    });
}

/**
 * Reads the items of a list, up to and including its closing token. Arrays, modifier arguments and
 * resolver branches all use it, so they recover from errors in the same way.
 *
 * @template T
 * @param {TokenCursor} cursor At the opening token
 * @param {List} list
 * @param {(cursor: TokenCursor) => T} readItem
 * @param {(bad: BadExpression) => T} badItem Turns a bad expression into an item
 * @returns {T[]}
 */
function readList(cursor, list, readItem, badItem) {
    const open = cursor.advance();
    // Only lists with commas can be empty or end with a separator. The others can start with one.
    const hasCommas = list.separator === "Comma";
    /** @type {T[]} */
    const items = [];

    cursor.enter(list);
    cursor.skipLines();

    if (!hasCommas && cursor.peek().type === list.separator) {
        cursor.advance();
        cursor.skipLines();
    }

    while (true) {
        if (hasCommas && cursor.peek().type === list.close) {
            break;
        }

        if (cursor.isOutside()) {
            items.push(badItem(cursor.expected("a value")));
            break;
        }

        if (cursor.peek().type !== "EOF") {
            items.push(readItem(cursor));
            cursor.skipLines();
        }

        const { type } = cursor.peek();

        if (type !== list.separator && type !== list.close) {
            // The item may have stopped at a token it already reported.
            if (type !== "EOF" && cursor.isReported()) {
                break;
            }

            const separator = hasCommas ? "`,`" : "`|`";
            items.push(badItem(cursor.failUnclosed(list, open, { separator })));
        }

        if (cursor.peek().type !== list.separator) {
            break;
        }

        cursor.advance();
        cursor.skipLines();
    }

    if (cursor.peek().type === list.close) {
        cursor.advance();
    }

    cursor.leave();
    // Copying it frees the room that `push` reserved for more items.
    return items.slice();
}

/**
 * Reads an array item or a modifier argument.
 *
 * @param {TokenCursor} cursor
 * @returns {Expression | SpreadNode}
 */
function readValueOrSpread(cursor) {
    return cursor.peek().type === "Spread" ? readSpread(cursor) : readValue(cursor);
}

/**
 * @param {TokenCursor} cursor
 * @returns {SpreadNode}
 */
function readSpread(cursor) {
    const { offset } = cursor.advance();
    const token = cursor.peek();
    /** @type {Expression} */
    let source;

    if (cursor.isAfterGap()) {
        source = cursor.fail("syntax.unexpected", "Unexpected whitespace after `...`");
    } else if (SPREADABLE.has(token.type)) {
        source = readValue(cursor);
    } else {
        source = cursor.expected("a value");
    }

    return cursor.finish({ type: "spread", source, start: offset });
}

/**
 * @param {TokenCursor} cursor
 * @returns {StringLiteralNode | BadExpression}
 */
function readString(cursor) {
    const open = cursor.advance();
    const isMulti = open.type === "TripleQuote" || open.type === "TripleSingleQuote";
    const isRaw = open.type === "SingleQuote" || open.type === "TripleSingleQuote";
    /** @type {StringChunk[]} */
    const chunks = [];

    while (true) {
        const token = cursor.peek();

        switch (token.type) {
            case open.type: {
                cursor.advance();
                return cursor.finish({
                    type: "string",
                    // Copying it frees the room that `push` reserved for more items.
                    chunks: isMulti ? trimMultiLine(chunks) : chunks.slice(),
                    isMulti,
                    isRaw,
                    start: open.offset,
                });
            }
            case "Text":
                cursor.advance();
                chunks.push(
                    cursor.finish({
                        type: "textChunk",
                        text: isMulti ? token.literal : token.literal.replaceAll("\r\n", "\n"),
                        start: token.offset,
                    }),
                );
                break;
            case "EscapeSequence": {
                cursor.advance();
                const { value, problem } = decodeEscape(token.literal);

                if (problem !== undefined) {
                    cursor.raise(
                        token,
                        "syntax.invalid-escape",
                        `Invalid escape sequence ${quoteLiteral(token.literal)}: ${problem}`,
                    );
                }

                chunks.push(
                    cursor.finish(
                        value === undefined
                            ? { type: "badExpression", start: token.offset }
                            : { type: "escapeSequenceChunk", value, start: token.offset },
                    ),
                );
                break;
            }
            case "DollarLeftCurlyBrace":
                chunks.push(readEmbeddedValue(cursor));
                break;
            case "Illegal":
                cursor.advance();
                chunks.push(cursor.finish({ type: "badExpression", start: token.offset }));
                break;
            default:
                return cursor.failUnclosed(
                    {
                        name: "string",
                        close: open.type,
                        expected: "a closing quote",
                        stop: new Set([open.type]),
                    },
                    open,
                );
        }
    }
}

/**
 * @param {TokenCursor} cursor
 * @returns {StringChunk}
 */
function readEmbeddedValue(cursor) {
    const open = cursor.advance();
    cursor.enter(EMBEDDED);
    cursor.skipLines();

    const { type } = cursor.peek();
    const value =
        type === "LeftCurlyBrace" || type === "LeftSquareBracket"
            ? cursor.fail(
                  "syntax.invalid-value",
                  "Embedded values cannot contain block or array literals",
              )
            : readValue(cursor);

    cursor.skipLines();

    /** @type {StringChunk} */
    let chunk = { type: "embeddedValueChunk", value, start: open.offset };

    if (cursor.peek().type !== EMBEDDED.close) {
        chunk = cursor.failUnclosed(EMBEDDED, open);
    }

    if (cursor.peek().type === EMBEDDED.close) {
        cursor.advance();
    }

    cursor.leave();
    return cursor.finish(chunk);
}

/**
 * Removes the whitespace at the start and the end of a multi-line string, then turns each CRLF into
 * LF. Only text is trimmed: an escape sequence or embedded value at either end stays.
 *
 * @param {StringChunk[]} chunks
 * @returns {StringChunk[]}
 */
function trimMultiLine(chunks) {
    const first = chunks[0];
    if (first?.type === "textChunk") {
        const text = first.text.replace(/^[ \t\r\n]+/, "");
        first.start += first.text.length - text.length;
        first.text = text;
    }

    const last = chunks.at(-1);
    if (last?.type === "textChunk") {
        const text = last.text.replace(/[ \t\r\n]+$/, "");
        if (last.end !== undefined) {
            last.end -= last.text.length - text.length;
        }
        last.text = text;
    }

    /** @type {StringChunk[]} */
    const result = [];
    for (const chunk of chunks) {
        if (chunk.type !== "textChunk") {
            result.push(chunk);
        } else if (chunk.text !== "") {
            chunk.text = chunk.text.replaceAll("\r\n", "\n");
            result.push(chunk);
        }
    }

    return result;
}

/**
 * @param {string} sequence
 * @returns {{ value?: string; problem?: string }}
 */
function decodeEscape(sequence) {
    const kind = sequence.charAt(1);

    if (kind !== "u" && kind !== "U") {
        const value = ESCAPES.get(kind);
        return value === undefined ? { problem: "unknown escape sequence" } : { value };
    }

    // The lexer only puts hexadecimal digits after a `\u` or `\U`.
    const digits = kind === "u" ? 4 : 8;
    if (sequence.length !== 2 + digits) {
        return { problem: `expected ${digits} hexadecimal digits` };
    }

    const codePoint = Number.parseInt(sequence.slice(2), 16);
    return codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? { problem: "not a valid Unicode scalar value" }
        : { value: String.fromCodePoint(codePoint) };
}
