/**
 * @import {
 *   Diagnostic,
 *   RelatedInformation
 * } from "../diagnostics/index.d.ts"
 * @import {
 *   ErrorCode,
 *   ErrorParams
 * } from "../diagnostics/types.d.ts"
 * @import {
 *   Token,
 *   TokenType
 * } from "../lexer/index.d.ts"
 * @import {
 *   ArrayLiteralNode,
 *   AssignmentOperator,
 *   BadExpression,
 *   BadStatement,
 *   BlockLiteralNode,
 *   CommentNode,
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
 *   StringLiteralNode
 * } from "./ast.d.ts"
 * @import {
 *   Commentable,
 *   Container,
 *   InnerCommentableNode,
 *   List,
 *   NodeType,
 *   ParseResult,
 *   ParserOpts
 * } from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { describeToken } from "../diagnostics/utils.js";
import { Lexer } from "../lexer/lexer.js";
import { parseNumericLiteral, VALID_NUMBER_REGEX } from "../lexer/utils.js";

/**
 * How many segments a key path can have, and how deep values can nest. Parsing and evaluation
 * recurse once per level, so without a limit deep input would overflow the stack.
 */
const DEFAULT_MAX_DEPTH = 256;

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
    ["AppendOp", "<<"],
]);

/** @type {ReadonlySet<TokenType>} What can follow the key path of a statement with a value */
const AFTER_KEY_PATH = new Set([...OPERATORS.keys(), "LeftCurlyBrace"]);

/** @type {ReadonlySet<TokenType>} */
const KEY_START = new Set([
    "Identifier",
    "Integer",
    "Float",
    "Boolean",
    "Null",
    "Variable",
    "DoubleQuote",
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
]);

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
const ARGUMENT_START = new Set([...KEY_START, ...NESTING]);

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
        const { filename, endPositions } = this.#opts;
        const { tokens, diagnostics } = new Lexer(this.#source, this.#opts).tokenize();
        const cursor = new TokenCursor(tokens, this.#source, this.#opts);
        const { body, comments } = readStatements(cursor, DOCUMENT);
        /** @type {DocumentNode} */
        const document = { type: "doc", body, source: this.#source, start: 0 };

        if (endPositions) {
            document.end = cursor.peek().offset;
        }

        if (filename !== undefined) {
            document.filename = String(filename);
        }

        const rest = comments.rest();
        if (rest.length > 0) {
            document.comments = rest;
        }

        return { document, tokens, diagnostics: [...diagnostics, ...cursor.diagnostics] };
    }
}

/**
 * Parses a string such as `server.hosts[0]` as one key path. Throws a `BconfError` if the string is
 * anything else. Offsets and locations are relative to the string.
 *
 * @param {string} source
 * @returns {KeyPathNode}
 */
export function parseKeyPath(source) {
    const cursor = new TokenCursor(new Lexer(source).tokenize().tokens, source);
    const start = cursor.peek().offset;
    const path = readKeyPath(cursor);

    if (start > 0) {
        cursor.raise({ offset: 0 }, "syntax.unexpected-whitespace", {
            position: "before the key path",
        });
    }

    const next = cursor.peek();
    if (next.type !== "EOF") {
        cursor.raise(next, "syntax.expected-token", {
            expected: "the end of the key path",
            found: describeToken(next),
        });
    }

    if (cursor.isAfterGap()) {
        cursor.raise({ offset: source.trimEnd().length }, "syntax.unexpected-whitespace", {
            position: "after the key path",
        });
    }

    return path;
}

/**
 * A position in the tokens, and what the grammar rules share while they read: the open containers,
 * the depth, and how errors are handled. It knows nothing about the rules themselves.
 */
class TokenCursor {
    /** @type {readonly Token[]} */ #tokens;
    /** @type {LineIndex} */ #lines;
    /** @type {string | undefined} */ #filename;
    /** @type {boolean} */ #endPositions;
    /** @type {boolean} */ #comments;
    /** @type {boolean} */ #recover;
    /** @type {number} */ #pos = 0;
    /** @type {number} */ #end = 0;
    /** @type {Container[]} Open containers, the current one last */ #containers = [DOCUMENT];
    /** @type {number | null} */ #lastErrorOffset = null;
    /** @type {number} */ maxDepth;
    /** @type {number} How many values the current one is nested in */ depth = 0;
    /** @type {Diagnostic[]} */ diagnostics = [];

    /**
     * @param {readonly Token[]} tokens
     * @param {string} source Source of the tokens
     * @param {ParserOpts} [opts]
     */
    constructor(tokens, source, opts = {}) {
        this.#tokens = tokens;
        this.#lines = new LineIndex(source);
        this.#recover = opts.recover ?? false;
        this.#endPositions = opts.endPositions ?? false;
        this.#comments = opts.comments ?? false;
        this.maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
    }

    /**
     * @param {number} [offset]
     * @returns {Token}
     */
    peek(offset = 0) {
        return this.#tokens[this.#pos + offset] ?? END;
    }

    /** @returns {Token} */
    advance() {
        const token = this.peek();
        if (token.type !== "EOF") {
            this.#pos++;

            if (this.#endPositions && token.type !== "Newline") {
                this.#end = token.offset + token.literal.length;
            }
        }

        return token;
    }

    /** @returns {boolean} Whether whitespace comes before the current token. */
    isAfterGap() {
        const previous = this.#tokens[this.#pos - 1];
        return (
            previous !== undefined && this.peek().offset > previous.offset + previous.literal.length
        );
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
     * @template {ErrorCode} C
     * @param {{ offset: number }} token
     * @param {C} code
     * @param {ErrorParams[C]} params
     * @param {RelatedInformation[]} [related]
     */
    raise(token, code, params, related) {
        const error = new BconfError(code, params, {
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
     * @template {ErrorCode} C
     * @param {C} code
     * @param {ErrorParams[C]} params
     * @param {RelatedInformation[]} [related]
     * @param {ReadonlySet<TokenType>} [stop]
     * @returns {BadExpression}
     */
    fail(code, params, related, stop) {
        const token = this.peek();

        // The lexer already reported an illegal token.
        if (token.type !== "Illegal") {
            this.raise(token, code, params, related);
        }

        return this.skip({ type: "badExpression", start: token.offset }, stop);
    }

    /**
     * Fails because the current token is not what should come here.
     *
     * @param {"syntax.expected-statement"
     *     | "syntax.expected-statement-terminator"
     *     | "syntax.expected-key"
     *     | "syntax.expected-value"} code
     * @returns {BadExpression}
     */
    expected(code) {
        return this.fail(code, { found: describeToken(this.peek()) });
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
        const found = this.peek();
        const related = [
            { reason: `${name} opened here`, loc: this.#lines.locationAt(open.offset) },
        ];

        return found.type === "EOF"
            ? this.fail("syntax.unclosed", { construct: name, expected }, related)
            : this.fail(
                  "syntax.expected-token",
                  {
                      expected:
                          separator === undefined
                              ? `${expected} to close the ${name}`
                              : `${separator} or ${expected}`,
                      found: describeToken(found),
                  },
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
        return (this.#tokens[index] ?? END).type;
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

        for (let i = index; i < this.#tokens.length; i++) {
            const type = this.#typeAt(i);

            if (type === "Newline") {
                return -1;
            }

            if (type === expected.at(-1)) {
                expected.pop();
            } else if (type === "DoubleQuote" || type === "TripleQuote") {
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

        return -1;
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

            if (type === "Comment") {
                const comment = this.readComment();
                if (comment !== null) {
                    (bad.trailingComments ??= []).push(comment);
                }
                continue;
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

    /** @returns {CommentNode | null} The current comment, or `null` if comments are not kept */
    readComment() {
        const { offset, literal } = this.peek();
        this.#pos++;

        if (!this.#comments) {
            return null;
        }

        /** @type {CommentNode} */
        const comment = { type: "comment", text: literal, start: offset };
        if (this.#endPositions) {
            comment.end = offset + literal.length;
        }
        return comment;
    }
}

/** Comments read between the parts of one construct, until it is known which node they belong to. */
class Comments {
    /** @type {CommentNode[]} */ #pending = [];
    /** @type {CommentNode[]} */ #inner = [];
    /** @type {number} */ #newlines = 0;

    /**
     * Skips newlines and comments. A comment on the same line as `previous` belongs to it.
     *
     * @param {TokenCursor} cursor
     * @param {Commentable | null} previous
     * @returns {boolean} Whether there was a newline
     */
    skip(cursor, previous) {
        let newline = false;

        while (true) {
            const { type } = cursor.peek();

            if (type === "Newline") {
                newline = true;
                cursor.advance();

                if (this.#pending.length > 0 && ++this.#newlines > 1) {
                    this.flush();
                }
            } else if (type === "Comment") {
                const isTrailing = previous !== null && !cursor.isFirstOnLine();
                const comment = cursor.readComment();

                if (comment !== null && isTrailing) {
                    (previous.trailingComments ??= []).push(comment);
                } else if (comment !== null) {
                    this.#pending.push(comment);
                }
                this.#newlines = 0;
            } else {
                return newline;
            }
        }
    }

    /** Gives up on finding a node after the pending comments. */
    flush() {
        if (this.#pending.length > 0) {
            this.#inner.push(...this.#pending.splice(0));
        }
        this.#newlines = 0;
    }

    /** @param {Commentable} node Node after the pending comments */
    attachTo(node) {
        if (this.#pending.length > 0) {
            node.leadingComments = this.#pending.splice(0);
            this.#newlines = 0;
        }
    }

    /** @param {BadExpression} bad Node for the end of a construct that is not closed */
    attachAfter(bad) {
        this.flush();
        if (this.#inner.length > 0) {
            (bad.trailingComments ??= []).push(...this.#inner.splice(0));
        }
    }

    /** @returns {CommentNode[]} Comments that belong to no node inside the construct. */
    rest() {
        this.flush();
        return this.#inner.splice(0);
    }

    /** @param {InnerCommentableNode} node The construct itself */
    attachInside(node) {
        this.flush();
        if (this.#inner.length > 0) {
            node.innerComments = this.#inner;
        }
    }
}

/**
 * @param {TokenCursor} cursor
 * @returns {BlockLiteralNode}
 */
function readBlock(cursor) {
    const open = cursor.advance();
    cursor.enter(BLOCK);
    const { body, comments } = readStatements(cursor, BLOCK);

    if (cursor.peek().type === BLOCK.close) {
        cursor.advance();
    } else {
        const bad = cursor.failUnclosed(BLOCK, open);
        body.push(cursor.finish({ type: "badStatement", start: bad.start }));
    }

    cursor.leave();
    const block = cursor.finish({ type: "block", body, start: open.offset });
    comments.attachInside(block);
    return block;
}

/**
 * Reads the statements of a block or a document, up to its closing token.
 *
 * @param {TokenCursor} cursor
 * @param {Container} container
 * @returns {{ body: Statement[]; comments: Comments }}
 */
function readStatements(cursor, { close }) {
    const comments = new Comments();
    /** @type {Statement[]} */
    const body = [];
    /** @type {Statement | null} */
    let previous = null;

    while (true) {
        comments.skip(cursor, previous);
        const token = cursor.peek();

        if (token.type === close || token.type === "EOF") {
            break;
        }

        if (token.type === "Semicolon") {
            comments.flush();
            cursor.advance();
            continue;
        }

        if (cursor.isOutside()) {
            cursor.expected("syntax.expected-statement");
            break;
        }

        previous = readStatement(cursor);
        comments.attachTo(previous);
        body.push(previous);

        const isNextLine = comments.skip(cursor, previous) || cursor.isFirstOnLine();
        const next = cursor.peek();
        const isEnd =
            isNextLine || next.type === close || next.type === "Semicolon" || next.type === "EOF";

        // A statement that read nothing failed on this token already.
        if (isEnd && next !== token) {
            continue;
        }

        if (!cursor.isReported()) {
            cursor.expected("syntax.expected-statement-terminator");
        }

        if (cursor.isOutside()) {
            break;
        }

        // Recovery can stop at the same token again, so move past it.
        if (cursor.peek() === next) {
            cursor.advance();
        }
    }

    return { body, comments };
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

    const { trailingComments } = cursor.expected("syntax.expected-statement");
    /** @type {BadStatement} */
    const bad = cursor.finish({ type: "badStatement", start: offset });
    if (trailingComments !== undefined) {
        bad.trailingComments = trailingComments;
    }
    return bad;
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

    const hasValue = op !== null || cursor.peek().type === "LeftCurlyBrace";
    return cursor.finish({
        type: "keyValue",
        path,
        op,
        value: hasValue ? readValue(cursor) : null,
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
 * Reads a key and the `.key` and `[0]` parts after it.
 *
 * @param {TokenCursor} cursor
 * @returns {KeyComponent[]}
 */
function readSegments(cursor) {
    const segments = [readKey(cursor)];

    while (true) {
        const { type } = cursor.peek();
        const isDot = type === "Dot";

        if (!isDot && type !== "LeftSquareBracket") {
            return segments;
        }

        if (segments.length >= cursor.maxDepth) {
            segments.push(cursor.fail("syntax.too-deep", { limit: cursor.maxDepth }));
            return segments;
        }

        if (cursor.isAfterGap()) {
            const position = isDot ? "before `.`" : "before `[`";
            segments.push(cursor.fail("syntax.unexpected-whitespace", { position }));
            return segments;
        }

        if (!isDot) {
            segments.push(readIndex(cursor));
            continue;
        }

        cursor.advance();

        if (cursor.isAfterGap()) {
            segments.push(cursor.fail("syntax.unexpected-whitespace", { position: "after `.`" }));
            return segments;
        }

        segments.push(readKey(cursor));
    }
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
        case "DoubleQuote": {
            const key = readString(cursor);

            if (key.type === "string" && key.chunks.length === 0) {
                cursor.raise(token, "syntax.empty-key", {});
                return cursor.finish({ type: "badExpression", start: token.offset });
            }

            return key;
        }
        default:
            return cursor.expected("syntax.expected-key");
    }
}

/**
 * @param {TokenCursor} cursor
 * @returns {KeyComponent}
 */
function readIndex(cursor) {
    const open = cursor.advance();
    const comments = new Comments();
    cursor.enter(INDEX);
    comments.skip(cursor, null);

    const token = cursor.peek();
    /** @type {KeyComponent} */
    let index;

    if (token.type === "Integer") {
        cursor.advance();
        index = { type: "indexKey", index: parseNumericLiteral(token.literal), start: open.offset };
        comments.attachTo(index);
        comments.skip(cursor, index);

        if (cursor.peek().type === INDEX.close) {
            comments.attachInside(index);
        } else {
            index = cursor.failUnclosed(INDEX, open, { stop: AFTER_INDEX });
        }
    } else {
        const found = describeToken(token);
        index = cursor.fail("syntax.expected-token", { expected: "an integer array index", found });
    }

    if (index.type === "badExpression") {
        comments.attachAfter(index);
    }

    if (cursor.peek().type === INDEX.close) {
        cursor.advance();
    }

    cursor.leave();
    return index.type === "badExpression" ? index : cursor.finish(index);
}

/**
 * @param {TokenCursor} cursor
 * @returns {Expression}
 */
function readValue(cursor) {
    if (cursor.depth >= cursor.maxDepth && NESTING.has(cursor.peek().type)) {
        return cursor.fail("syntax.too-deep", { limit: cursor.maxDepth });
    }

    cursor.depth++;
    const value = readValueOfType(cursor, cursor.peek());
    cursor.depth--;
    return value;
}

/**
 * @param {TokenCursor} cursor
 * @param {Token} token
 * @returns {Expression}
 */
function readValueOfType(cursor, token) {
    switch (token.type) {
        case "DoubleQuote":
        case "TripleQuote":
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
                segments: readSegments(cursor),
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
            return cursor.expected("syntax.expected-value");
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

    if (type === "Integer" && cursor.peek().type === "Dot") {
        const dot = cursor.peek();
        const fraction = cursor.peek(1);
        const joined = `${literal}.${fraction.literal}`;

        if (
            dot.offset === offset + literal.length &&
            fraction.offset === dot.offset + 1 &&
            VALID_NUMBER_REGEX.test(joined)
        ) {
            source = joined;
            cursor.advance();
            cursor.advance();
        }
    }

    const value = parseNumericLiteral(source);

    if (!Number.isFinite(value)) {
        cursor.raise({ offset }, "syntax.number-out-of-range", { literal: source });
        return cursor.finish({ type: "badExpression", start: offset });
    }

    return cursor.finish(
        type === "Float" || source !== literal
            ? { type: "float", value, start: offset }
            : // Integers have no negative zero.
              { type: "int", value: value === 0 ? 0 : value, start: offset },
    );
}

/**
 * @param {TokenCursor} cursor
 * @returns {ArrayLiteralNode}
 */
function readArray(cursor) {
    const { offset } = cursor.peek();
    const { items, comments } = readList(cursor, ARRAY, readValueOrSpread, (bad) => bad);
    const array = cursor.finish({ type: "array", values: items, start: offset });
    comments.attachInside(array);
    return array;
}

/**
 * @param {TokenCursor} cursor
 * @returns {ModifierNode | BadExpression}
 */
function readModifier(cursor) {
    const name = cursor.advance();
    const open = cursor.peek();

    if (open.type !== "LeftParen" || cursor.isAfterGap()) {
        return cursor.fail("syntax.expected-token", {
            expected: "`(` immediately after the modifier name",
            found: describeToken(cursor.peek()),
        });
    }

    const { items, comments } = readList(cursor, ARGUMENTS, readValueOrSpread, (bad) => bad);
    const modifier = cursor.finish({
        type: "modifier",
        name: name.literal,
        args: items,
        start: name.offset,
    });
    comments.attachInside(modifier);
    return modifier;
}

/**
 * @param {TokenCursor} cursor
 * @returns {ResolverNode}
 */
function readResolver(cursor) {
    const { offset } = cursor.peek();
    const { items, comments } = readList(cursor, RESOLVER, readBranch, (bad) =>
        cursor.finish({
            type: "resolverBranch",
            value: bad,
            start: bad.start,
        }),
    );
    const resolver = cursor.finish({ type: "resolver", branches: items, start: offset });
    comments.attachInside(resolver);
    return resolver;
}

/**
 * @param {TokenCursor} cursor
 * @returns {ResolverBranchNode}
 */
function readBranch(cursor) {
    const first = cursor.peek();
    const comments = new Comments();
    let value = readValue(cursor);
    /** @type {Expression | undefined} */
    let condition;

    comments.skip(cursor, value);
    comments.flush();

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
                cursor.raise(first, "syntax.invalid-resolver-condition", {});
                condition = cursor.finish({ type: "badExpression", start: value.start });
                if (value.trailingComments) {
                    condition.trailingComments = value.trailingComments;
                }
            }
        }

        cursor.advance();
        comments.skip(cursor, null);
        value = readValue(cursor);
        comments.attachTo(value);
        comments.skip(cursor, value);
    }

    const { offset: start } = first;
    const branch = cursor.finish(
        condition === undefined
            ? { type: "resolverBranch", value, start }
            : { type: "resolverBranch", condition, value, start },
    );
    comments.attachInside(branch);
    return branch;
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
    while (ARGUMENT_START.has(cursor.peek().type) && !cursor.isFirstOnLine()) {
        const { type, literal, offset } = cursor.peek();
        const next = cursor.peek(1);

        if (!cursor.isAfterGap()) {
            args.push(cursor.fail("syntax.missing-whitespace", {}));
            break;
        }

        const isModifier = next.type === "LeftParen" && next.offset === offset + literal.length;

        if (type === "Identifier" && !isModifier) {
            cursor.advance();
            args.push(cursor.finish({ type: "identifier", name: literal, start: offset }));
        } else {
            args.push(readValue(cursor));
        }
    }

    return cursor.finish({ type: "directive", name: name.literal, args, start: name.offset });
}

/**
 * Reads the items of a list, up to and including its closing token. Arrays, modifier arguments and
 * resolver branches all use it, so they recover from errors in the same way.
 *
 * @template {Commentable} T
 * @param {TokenCursor} cursor At the opening token
 * @param {List} list
 * @param {(cursor: TokenCursor) => T} readItem
 * @param {(bad: BadExpression) => T} badItem Turns a bad expression into an item
 * @returns {{ items: T[]; comments: Comments }}
 */
function readList(cursor, list, readItem, badItem) {
    const open = cursor.advance();
    const comments = new Comments();
    // Only lists with commas can be empty or end with a separator. The others can start with one.
    const hasCommas = list.separator === "Comma";
    /** @type {T[]} */
    const items = [];
    /** @type {T | null} */
    let previous = null;

    cursor.enter(list);
    comments.skip(cursor, previous);

    if (!hasCommas && cursor.peek().type === list.separator) {
        comments.flush();
        cursor.advance();
        comments.skip(cursor, previous);
    }

    while (true) {
        if (hasCommas && cursor.peek().type === list.close) {
            break;
        }

        if (cursor.isOutside()) {
            const bad = cursor.expected("syntax.expected-value");
            comments.attachTo(bad);
            items.push(badItem(bad));
            break;
        }

        if (cursor.peek().type !== "EOF") {
            previous = readItem(cursor);
            comments.attachTo(previous);
            items.push(previous);
            comments.skip(cursor, previous);
        }

        const { type } = cursor.peek();

        if (type !== list.separator && type !== list.close) {
            // The item may have stopped at a token it already reported.
            if (type !== "EOF" && cursor.isReported()) {
                break;
            }

            const separator = hasCommas ? "`,`" : "`|`";
            const bad = cursor.failUnclosed(list, open, { separator });
            comments.attachAfter(bad);
            items.push(badItem(bad));
        }

        if (cursor.peek().type !== list.separator) {
            break;
        }

        comments.flush();
        cursor.advance();
        previous = null;
        comments.skip(cursor, previous);
    }

    if (cursor.peek().type === list.close) {
        comments.flush();
        cursor.advance();
    }

    cursor.leave();
    return { items, comments };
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
        source = cursor.fail("syntax.unexpected-whitespace", { position: "after `...`" });
    } else if (SPREADABLE.has(token.type)) {
        source = readValue(cursor);
    } else {
        source = cursor.expected("syntax.expected-value");
    }

    return cursor.finish({ type: "spread", source, start: offset });
}

/**
 * @param {TokenCursor} cursor
 * @returns {StringLiteralNode | BadExpression}
 */
function readString(cursor) {
    const open = cursor.advance();
    /** @type {StringChunk[]} */
    const chunks = [];

    while (true) {
        const token = cursor.peek();

        switch (token.type) {
            case open.type:
                cursor.advance();
                return cursor.finish({
                    type: "string",
                    chunks,
                    isMulti: open.type === "TripleQuote",
                    start: open.offset,
                });
            case "Text":
                cursor.advance();
                chunks.push(
                    cursor.finish({
                        type: "textChunk",
                        text: token.literal.replaceAll("\r\n", "\n"),
                        start: token.offset,
                    }),
                );
                break;
            case "EscapeSequence": {
                cursor.advance();
                const { value, problem } = decodeEscape(token.literal);

                if (problem !== undefined) {
                    cursor.raise(token, "syntax.invalid-escape", {
                        sequence: token.literal,
                        detail: problem,
                    });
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
    const comments = new Comments();
    cursor.enter(EMBEDDED);
    comments.skip(cursor, null);

    const { type } = cursor.peek();
    const value =
        type === "LeftCurlyBrace" || type === "LeftSquareBracket"
            ? cursor.fail("syntax.invalid-embedded-value", {})
            : readValue(cursor);

    comments.attachTo(value);
    comments.skip(cursor, value);

    /** @type {StringChunk} */
    let chunk = { type: "embeddedValueChunk", value, start: open.offset };

    if (cursor.peek().type === EMBEDDED.close) {
        comments.attachInside(chunk);
    } else {
        chunk = cursor.failUnclosed(EMBEDDED, open);
        comments.attachAfter(chunk);
    }

    if (cursor.peek().type === EMBEDDED.close) {
        cursor.advance();
    }

    cursor.leave();
    return cursor.finish(chunk);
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
