/**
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
 *   IdentifierNode,
 *   IndexKeyComponent,
 *   InnerCommentableNode,
 *   KeyComponent,
 *   KeyPathNode,
 *   KeyValueNode,
 *   ModifierNode,
 *   Node,
 *   ResolverBranchNode,
 *   ResolverNode,
 *   SpreadNode,
 *   Statement,
 *   StringChunk,
 *   StringLiteralNode,
 *   VariablePathNode
 * } from "../ast/index.d.ts"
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
 * @import {ParserOpts} from "./types.d.ts"
 */

import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { describeToken } from "../diagnostics/utils.js";
import { Char, Lexer, TokenTypes } from "../lexer/lexer.js";
import { parseNumericLiteral, VALID_NUMBER_REGEX } from "../lexer/utils.js";
import {
    createArrayLiteralNode,
    createBadExpression,
    createBadStatement,
    createBlockLiteralNode,
    createBooleanLiteralNode,
    createCommentNode,
    createDirectiveNode,
    createDocumentNode,
    createEmbeddedValueChunk,
    createEscapeSequenceChunk,
    createFloatLiteralNode,
    createIdentifierNode,
    createIndexKeyComponent,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    createModifierNode,
    createNullLiteralNode,
    createResolverBranchNode,
    createResolverNode,
    createSpreadNode,
    createStringLiteralNode,
    createTextChunk,
    createVariableKeyComponent,
    createVariablePathNode,
} from "../ast/builders.js";

/**
 * @typedef {{
 *     pending: CommentNode[];
 *     inner: CommentNode[];
 *     newlines: number;
 * }} CommentState
 */

/** @type {Token} */
const SYNTHETIC_EOF = {
    type: TokenTypes.EOF,
    literal: "",
    offset: 0,
};

/** @type {ReadonlyMap<TokenType, TokenType>} */
const OPEN_TO_CLOSE = new Map([
    [TokenTypes.LeftParen, TokenTypes.RightParen],
    [TokenTypes.LeftSquareBracket, TokenTypes.RightSquareBracket],
    [TokenTypes.LeftCurlyBrace, TokenTypes.RightCurlyBrace],
    [TokenTypes.DollarLeftCurlyBrace, TokenTypes.RightCurlyBrace],
]);

/** @type {ReadonlySet<TokenType>} */
const STATEMENT_STOP = new Set([
    TokenTypes.Newline,
    TokenTypes.Semicolon,
    TokenTypes.RightCurlyBrace,
    TokenTypes.EOF,
]);

/** @type {ReadonlySet<TokenType>} */
const ARRAY_STOP = new Set([TokenTypes.Comma, TokenTypes.RightSquareBracket]);

/** @type {ReadonlySet<TokenType>} */
const MODIFIER_STOP = new Set([TokenTypes.Comma, TokenTypes.RightParen]);

/** @type {ReadonlySet<TokenType>} */
const RESOLVER_STOP = new Set([TokenTypes.Pipe, TokenTypes.RightParen]);

/** @type {ReadonlySet<TokenType>} */
const INDEX_STOP = new Set([TokenTypes.RightSquareBracket]);

/**
 * Recovery from a missing `]` after an index stops where the surrounding key path can continue,
 * like the assignment operator or the end of the line.
 *
 * @type {ReadonlySet<TokenType>}
 */
const INDEX_CLOSE_STOP = new Set([
    TokenTypes.RightSquareBracket,
    TokenTypes.AssignOp,
    TokenTypes.ConditionalAssignmentOp,
    TokenTypes.AppendOp,
    TokenTypes.LeftCurlyBrace,
    TokenTypes.Semicolon,
    TokenTypes.RightCurlyBrace,
    TokenTypes.Newline,
]);

/** @type {ReadonlySet<TokenType>} */
const CLOSING_DELIMITERS = new Set([
    TokenTypes.RightSquareBracket,
    TokenTypes.RightParen,
    TokenTypes.RightCurlyBrace,
]);

/** @type {ReadonlySet<TokenType>} */
const KEY_START = new Set([
    TokenTypes.Identifier,
    TokenTypes.Integer,
    TokenTypes.Float,
    TokenTypes.Boolean,
    TokenTypes.Null,
    TokenTypes.MutableVar,
    TokenTypes.ConstantVar,
    TokenTypes.DoubleQuote,
]);

/** @type {ReadonlySet<TokenType>} */
const STATEMENT_OPERATOR = new Set([
    TokenTypes.AssignOp,
    TokenTypes.ConditionalAssignmentOp,
    TokenTypes.AppendOp,
    TokenTypes.LeftCurlyBrace,
]);

/** @type {ReadonlySet<TokenType>} */
const EMBEDDED_STOP = new Set([TokenTypes.RightCurlyBrace]);

/**
 * How deep values can nest, and how many segments a key path can have. Parsing and evaluation
 * recurse once per level, so without a limit deep input would overflow the stack.
 */
const MAX_DEPTH = 256;

/**
 * Tokens that start a value which can contain other values. Strings are checked at each `${`.
 *
 * @type {ReadonlySet<TokenType>}
 */
const NESTING_START = new Set([
    TokenTypes.LeftParen,
    TokenTypes.LeftCurlyBrace,
    TokenTypes.LeftSquareBracket,
    TokenTypes.Identifier,
    TokenTypes.Directive,
]);

/**
 * Parses tokens, whichever source they came from. `Parser` and `parseKeyPath` run the lexer and
 * hand the tokens to this class.
 */
class TokenParser {
    /** @type {readonly Token[]} */ #tokens;
    /** @type {string} */ #source;
    /** @type {LineIndex} */ #lines;
    /** @type {boolean} */ #recover;
    /** @type {boolean} */ #endPositions;
    /** @type {string | undefined} */ #filename;
    /** @type {number} */ #pos = 0;
    /** @type {Token | null} */ #lastToken = null;
    /** @type {number} */ #end = 0;
    /** @type {number | null} */ #lastErrorOffset = null;
    /** @type {TokenType[]} */ #openDelimiters = [];
    /** @type {number} */ #directiveDepth = 0;
    /** @type {Diagnostic[]} */ diagnostics = [];

    /**
     * @param {readonly Token[]} tokens
     * @param {string} source Source of the tokens
     * @param {ParserOpts} [opts]
     */
    constructor(tokens, source, opts = {}) {
        this.#tokens = tokens;
        this.#source = source;
        this.#lines = new LineIndex(source);
        this.#recover = opts.recover ?? false;
        this.#endPositions = opts.endPositions ?? false;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
    }

    /**
     * @param {number} [offset]
     * @returns {Token}
     */
    #peek(offset = 0) {
        return this.#tokens[this.#pos + offset] ?? SYNTHETIC_EOF;
    }

    /** @returns {Token} */
    #advance() {
        const token = this.#peek();
        if (token.type !== TokenTypes.EOF) {
            this.#pos++;
        }

        if (this.#endPositions) {
            this.#trackEnd(token);
        }

        this.#lastToken = token;
        return token;
    }

    /** @param {Token} token */
    #trackEnd(token) {
        if (token.type !== TokenTypes.Newline && token.type !== TokenTypes.EOF) {
            this.#end = token.offset + token.literal.length;
        }
    }

    /**
     * End offset for a node whose tokens were all consumed. Returns `undefined` when end positions
     * are off, so builders can omit the key.
     *
     * @param {number} start
     * @returns {number | undefined}
     */
    #endAt(start) {
        if (!this.#endPositions) {
            return undefined;
        }

        // A bad node that consumed nothing can start past the last token. Moving the end there
        // keeps it inside its parents.
        this.#end = Math.max(start, this.#end);
        return this.#end;
    }

    /**
     * Adds an end offset to a node that was built before its last token was consumed.
     *
     * @template {{ end?: number }} T
     * @param {T} node
     * @param {number} start
     * @returns {T}
     */
    #withEnd(node, start) {
        const end = this.#endAt(start);
        if (end !== undefined) {
            node.end = end;
        }
        return node;
    }

    /** @returns {CommentNode} */
    #parseComment() {
        const start = this.#peek();
        const outerEnd = this.#end;
        this.#advance();

        let text = start.literal;
        let invalid = false;

        while (true) {
            const token = this.#peek();

            if (token.type === TokenTypes.Newline || token.type === TokenTypes.EOF) {
                break;
            }

            if (token.type === TokenTypes.Text) {
                text += token.literal;
                this.#advance();
                continue;
            }

            if (token.type === TokenTypes.Illegal) {
                invalid = true;
                text += token.literal;
                this.#advance();
                continue;
            }

            // Comment contexts should only produce Text, Illegal, or Newline tokens, but preserve
            // anything unexpected rather than dropping source information.
            invalid = true;
            text += token.literal;
            this.#advance();
        }

        const comment = createCommentNode(text, start.offset, this.#endAt(start.offset));
        this.#end = outerEnd;

        if (invalid) {
            comment.invalid = true;
        }

        return comment;
    }

    /** @returns {CommentState} */
    #createCommentState() {
        return { pending: [], inner: [], newlines: 0 };
    }

    /** @param {CommentState} state */
    #flushPendingComments(state) {
        if (state.pending.length > 0) {
            state.inner.push(...state.pending.splice(0));
        }

        state.newlines = 0;
    }

    /**
     * @param {CommentState} state
     * @param {Node | ResolverBranchNode | IndexKeyComponent | null} previous
     * @returns {CommentNode}
     */
    #collectComment(state, previous) {
        const inline =
            previous !== null &&
            this.#lastToken !== null &&
            !this.#lastToken.literal.includes("\n");
        const comment = this.#parseComment();

        if (inline && previous !== null) {
            (previous.trailingComments ??= []).push(comment);
        } else {
            state.pending.push(comment);
        }

        state.newlines = 0;
        return comment;
    }

    /**
     * @param {CommentState} state
     * @param {Node | ResolverBranchNode | IndexKeyComponent | null} previous
     * @returns {boolean} Whether at least one newline was consumed.
     */
    #skipTrivia(state, previous) {
        let sawNewline = false;

        while (true) {
            const token = this.#peek();

            if (token.type === TokenTypes.Newline) {
                sawNewline = true;
                this.#advance();

                if (state.pending.length > 0) {
                    state.newlines++;

                    if (state.newlines > 1) {
                        this.#flushPendingComments(state);
                    }
                }

                continue;
            }

            if (token.type === TokenTypes.Comment) {
                this.#collectComment(state, previous);
                continue;
            }

            break;
        }

        return sawNewline;
    }

    /**
     * @param {Node | ResolverBranchNode | IndexKeyComponent} node
     * @param {CommentState} state
     */
    #attachLeadingComments(node, state) {
        if (state.pending.length === 0) {
            return;
        }

        node.leadingComments = state.pending.splice(0);
        state.newlines = 0;
    }

    /**
     * @param {Node | ResolverBranchNode | IndexKeyComponent} node
     * @param {CommentNode[]} pending
     */
    #attachTrailingComments(node, pending) {
        if (pending.length === 0) {
            return;
        }

        (node.trailingComments ??= []).push(...pending.splice(0));
    }

    /**
     * @param {InnerCommentableNode} node
     * @param {CommentNode[]} pending
     */
    #attachInnerComments(node, pending) {
        if (pending.length === 0) {
            return;
        }

        node.innerComments = pending.splice(0);
    }

    /** @returns {boolean} Whether another nested value would go past the limit. */
    #isAtMaxDepth() {
        return this.#openDelimiters.length + this.#directiveDepth >= MAX_DEPTH;
    }

    /** @returns {boolean} Whether the current token is the first token on its line. */
    #isFirstOnLine() {
        return this.#pos > 0 && this.#tokens[this.#pos - 1]?.type === TokenTypes.Newline;
    }

    /**
     * Whether one of the containers enclosing the current one is waiting for `type`.
     *
     * @param {TokenType} type
     * @returns {boolean}
     */
    #closesOuterContainer(type) {
        // The top of the stack belongs to the container currently being parsed.
        for (let i = this.#openDelimiters.length - 2; i >= 0; i--) {
            if (this.#openDelimiters[i] === type) {
                return true;
            }
        }

        return false;
    }

    /**
     * Whether the token at `pos` starts a key-value statement: a key, any `.key` or `[...]` parts,
     * then an assignment operator or a block. Directives and spreads are values, so they do not
     * start a statement here.
     *
     * @param {number} [pos]
     * @returns {boolean}
     */
    #startsStatement(pos = this.#pos) {
        const token = this.#tokens[pos];

        if (token === undefined || !KEY_START.has(token.type)) {
            return false;
        }

        let i = pos;
        if (token.type === TokenTypes.DoubleQuote) {
            i = this.#skipBalanced(i);
            if (i === -1) {
                return false;
            }
        } else {
            i++;
        }

        while (true) {
            const next = this.#tokens[i];

            if (next === undefined) {
                return false;
            }

            if (next.type === TokenTypes.Dot) {
                const key = this.#tokens[i + 1];

                if (key === undefined || !KEY_START.has(key.type)) {
                    return false;
                }

                if (key.type === TokenTypes.DoubleQuote) {
                    i = this.#skipBalanced(i + 1);
                    if (i === -1) {
                        return false;
                    }
                } else {
                    i += 2;
                }

                continue;
            }

            if (next.type === TokenTypes.LeftSquareBracket) {
                i = this.#skipBalanced(i);
                if (i === -1) {
                    return false;
                }

                continue;
            }

            break;
        }

        const operator = this.#tokens[i];
        return operator !== undefined && STATEMENT_OPERATOR.has(operator.type);
    }

    /**
     * Returns the index just past the closer that matches the token at `index`, or `-1` when it is
     * not on the same line. Looking no further than the line keeps recovery linear when many
     * delimiters are left open.
     *
     * @param {number} index
     * @returns {number}
     */
    #skipBalanced(index) {
        /** @type {TokenType[]} */
        const expected = [];

        for (let i = index; i < this.#tokens.length; i++) {
            const { type } = /** @type {Token} */ (this.#tokens[i]);

            if (type === TokenTypes.Newline) {
                return -1;
            }

            if (type === expected[expected.length - 1]) {
                expected.pop();
                if (expected.length === 0) {
                    return i + 1;
                }
                continue;
            }

            const isQuote = type === TokenTypes.DoubleQuote || type === TokenTypes.TripleQuote;
            const close = isQuote ? type : OPEN_TO_CLOSE.get(type);
            if (close !== undefined) {
                expected.push(close);
            }
        }

        return -1;
    }

    /**
     * Whether the current token cannot belong to the container being parsed: it closes a container
     * around the current one, or it starts a new statement on its own line. EOF is handled by the
     * callers.
     *
     * @param {TokenType} endType Closer of the container being parsed.
     * @param {boolean} isBlock
     * @returns {boolean}
     */
    #belongsOutside(endType, isBlock) {
        const token = this.#peek();

        if (
            token.type !== endType &&
            CLOSING_DELIMITERS.has(token.type) &&
            this.#closesOuterContainer(token.type)
        ) {
            return true;
        }

        return !isBlock && this.#isFirstOnLine() && this.#startsStatement();
    }

    /**
     * Whether the last reported error is at `token`. The list parsers use it to avoid reporting the
     * same token twice when an item already recovered up to it.
     *
     * @param {Token} token
     * @returns {boolean}
     */
    #reportedAt(token) {
        return this.#lastErrorOffset === token.offset;
    }

    /**
     * @param {ReadonlySet<TokenType>} stopAt
     * @param {BadExpression | BadStatement} badNode
     */
    #synchronize(stopAt, badNode) {
        /** @type {TokenType[]} */
        const closingDelimiters = [];
        // How often each closer is in `closingDelimiters`, so a mismatched one needs no search.
        /** @type {Map<TokenType | undefined, number>} */
        const counts = new Map();

        while (true) {
            const token = this.#peek();

            if (token.type === TokenTypes.EOF) {
                return;
            }

            if (token.type === TokenTypes.Comment) {
                const comment = this.#parseComment();
                (badNode.trailingComments ??= []).push(comment);
                continue;
            }

            if (closingDelimiters.length > 0) {
                const innermost = closingDelimiters[closingDelimiters.length - 1];

                const nestedClose = OPEN_TO_CLOSE.get(token.type);
                if (nestedClose !== undefined) {
                    closingDelimiters.push(nestedClose);
                    counts.set(nestedClose, (counts.get(nestedClose) ?? 0) + 1);
                    this.#advance();
                    continue;
                }

                if (CLOSING_DELIMITERS.has(token.type)) {
                    // A matching closer also closes everything left open inside it.
                    if ((counts.get(token.type) ?? 0) > 0) {
                        let closed;
                        do {
                            closed = closingDelimiters.pop();
                            counts.set(closed, (counts.get(closed) ?? 0) - 1);
                        } while (closed !== token.type);
                        this.#advance();
                        continue;
                    }

                    // A closer that only an enclosing container waits for ends the skipping.
                    if (this.#closesOuterContainer(token.type)) {
                        return;
                    }
                }

                if (
                    innermost !== TokenTypes.RightCurlyBrace &&
                    this.#isFirstOnLine() &&
                    this.#startsStatement()
                ) {
                    return;
                }

                this.#advance();
                continue;
            }

            if (stopAt.has(token.type)) {
                return;
            }

            if (CLOSING_DELIMITERS.has(token.type) && this.#closesOuterContainer(token.type)) {
                return;
            }

            if (this.#isFirstOnLine() && this.#startsStatement()) {
                return;
            }

            const close = OPEN_TO_CLOSE.get(token.type);
            if (close !== undefined) {
                closingDelimiters.push(close);
                counts.set(close, (counts.get(close) ?? 0) + 1);
            }

            this.#advance();
        }
    }

    /**
     * Builds an error at `token`, throws it in fail-fast mode, or records it as a diagnostic in
     * recovery mode.
     *
     * @template {ErrorCode} C
     * @param {{ offset: number }} token
     * @param {C} code
     * @param {ErrorParams[C]} params
     * @param {{
     *     related?: RelatedInformation[];
     * }} [opts]
     * @returns {BconfError<C>}
     */
    #raise(token, code, params, opts = {}) {
        const error = new BconfError(code, params, {
            loc: this.#lines.locationAt(token.offset),
            filename: this.#filename,
            ...opts,
        });

        if (!this.#recover) {
            throw error;
        }

        this.#lastErrorOffset = token.offset;
        this.#report(error.toDiagnostic());
        return error;
    }

    /** @param {Diagnostic} diagnostic */
    #report(diagnostic) {
        this.diagnostics.push(diagnostic);
    }

    /**
     * Replaces an illegal token with a bad node. Recovery adds no diagnostic, because the lexer
     * already reported the token.
     *
     * @template {BadExpression | BadStatement} T
     * @param {Token} token
     * @param {(start: number) => T} createNode
     * @param {ReadonlySet<TokenType>} [stopAt]
     * @returns {T}
     */
    #illegalAt(token, createNode, stopAt = STATEMENT_STOP) {
        const badNode = createNode(token.offset);
        this.#synchronize(stopAt, badNode);
        return this.#withEnd(badNode, token.offset);
    }

    /**
     * @template {BadExpression | BadStatement} T
     * @template {ErrorCode} C
     * @param {Token} token
     * @param {C} code
     * @param {ErrorParams[C]} params
     * @param {(start: number) => T} createNode
     * @param {ReadonlySet<TokenType>} [stopAt]
     * @param {{ related?: RelatedInformation[] }} [opts]
     * @returns {T}
     */
    #errorAt(token, code, params, createNode, stopAt = STATEMENT_STOP, opts = {}) {
        this.#raise(token, code, params, opts);
        const badNode = createNode(token.offset);
        this.#synchronize(stopAt, badNode);
        return this.#withEnd(badNode, token.offset);
    }

    /**
     * @param {TokenType} endType
     * @returns {{ body: Statement[]; innerComments: CommentNode[]; unterminated: boolean }}
     */
    #parseBlockBody(endType) {
        /** @type {Statement[]} */
        const statements = [];
        const comments = this.#createCommentState();
        /** @type {Statement | null} */
        let previous = null;

        while (true) {
            this.#skipTrivia(comments, previous);

            const token = this.#peek();

            if (token.type === endType) {
                break;
            }

            if (token.type === TokenTypes.EOF) {
                if (endType === TokenTypes.EOF) {
                    break;
                }

                this.#flushPendingComments(comments);
                return {
                    body: statements,
                    innerComments: comments.inner,
                    unterminated: true,
                };
            }

            if (this.#recover && this.#belongsOutside(endType, true)) {
                // A closer of an enclosing container ends the block it did not close. Report
                // what strict mode reports for this statement position, then let the caller
                // report the unclosed block.
                this.#errorAt(
                    token,
                    "syntax.expected-statement",
                    { found: describeToken(token) },
                    createBadStatement,
                );
                this.#flushPendingComments(comments);
                return {
                    body: statements,
                    innerComments: comments.inner,
                    unterminated: true,
                };
            }

            if (token.type === TokenTypes.Semicolon) {
                this.#flushPendingComments(comments);
                this.#advance();
                continue;
            }

            const statementStart = this.#pos;
            const statement = this.#parseStatement();
            this.#attachLeadingComments(statement, comments);
            statements.push(statement);
            previous = statement;

            const sawNewline = this.#skipTrivia(comments, previous);

            const terminator = this.#peek();

            if (terminator.type === TokenTypes.Semicolon) {
                this.#flushPendingComments(comments);
                this.#advance();
                continue;
            }

            if (terminator.type === endType || terminator.type === TokenTypes.EOF) {
                continue;
            }

            // A container inside the statement may have consumed the newline before it stopped.
            // Only accept that when the statement itself made progress; otherwise the token is
            // the one it already failed on.
            if (sawNewline || (this.#pos !== statementStart && this.#isFirstOnLine())) {
                continue;
            }

            if (!(this.#recover && this.#reportedAt(terminator))) {
                this.#errorAt(
                    terminator,
                    "syntax.expected-statement-terminator",
                    { found: describeToken(terminator) },
                    createBadStatement,
                );
            }

            if (this.#recover && this.#belongsOutside(endType, true)) {
                this.#flushPendingComments(comments);
                return {
                    body: statements,
                    innerComments: comments.inner,
                    unterminated: true,
                };
            }

            // Recovery may stop on the offending token itself. Consume it so the body loop
            // always makes progress.
            if (this.#peek() === terminator) {
                this.#advance();
            }
        }

        this.#flushPendingComments(comments);
        return { body: statements, innerComments: comments.inner, unterminated: false };
    }

    /** @returns {Statement} */
    #parseStatement() {
        const token = this.#peek();

        switch (token.type) {
            case TokenTypes.Spread:
                return this.#parseSpread(STATEMENT_STOP, createBadStatement);
            case TokenTypes.Directive:
                return this.#parseDirective(createBadStatement);
            case TokenTypes.Identifier:
            case TokenTypes.Integer:
            case TokenTypes.Float:
            case TokenTypes.Boolean:
            case TokenTypes.Null:
            case TokenTypes.MutableVar:
            case TokenTypes.ConstantVar:
            case TokenTypes.DoubleQuote:
                return this.#parseKeyValue();
            default:
                if (token.type === TokenTypes.Illegal) {
                    return this.#illegalAt(token, createBadStatement);
                }

                return this.#errorAt(
                    token,
                    "syntax.expected-statement",
                    { found: describeToken(token) },
                    createBadStatement,
                );
        }
    }

    /** @returns {KeyValueNode} */
    #parseKeyValue() {
        const start = this.#peek().offset;
        const path = this.#parseKeyPath();
        /** @type {AssignmentOperator} */
        let op;

        switch (this.#peek().type) {
            case TokenTypes.AssignOp:
                op = "=";
                break;
            case TokenTypes.ConditionalAssignmentOp:
                op = "?=";
                break;
            case TokenTypes.AppendOp:
                op = "<<";
                break;
            case TokenTypes.LeftCurlyBrace:
                // The block is the value, so there is no operator to consume.
                return createKeyValueNode(
                    path,
                    null,
                    this.#parseValue(),
                    start,
                    this.#endAt(start),
                );
            default:
                return createKeyValueNode(path, null, null, start, this.#endAt(start));
        }

        this.#advance();
        return createKeyValueNode(path, op, this.#parseValue(), start, this.#endAt(start));
    }

    /** @returns {KeyPathNode} */
    #parseKeyPath() {
        const start = this.#peek().offset;
        const segments = [this.#parseKeyComponent()];
        this.#parsePathTail(segments);
        return createKeyPathNode(segments, start, this.#endAt(start));
    }

    /**
     * Parses the `.key` and `[0]` parts that follow the first segment of a key or variable path.
     *
     * @param {KeyComponent[]} segments Path so far. The new segments are added to it.
     */
    #parsePathTail(segments) {
        while (true) {
            const token = this.#peek();
            const previous = this.#lastToken;

            if (
                segments.length >= MAX_DEPTH &&
                (token.type === TokenTypes.Dot || token.type === TokenTypes.LeftSquareBracket)
            ) {
                segments.push(
                    this.#errorAt(
                        token,
                        "syntax.too-deep",
                        { limit: MAX_DEPTH },
                        createBadExpression,
                    ),
                );
                break;
            }

            if (token.type === TokenTypes.Dot) {
                if (previous !== null && !isAdjacent(previous, token)) {
                    segments.push(
                        this.#errorAt(
                            token,
                            "syntax.unexpected-whitespace",
                            { position: "before `.`" },
                            createBadExpression,
                        ),
                    );
                    break;
                }

                this.#advance();

                const next = this.#peek();
                if (!isAdjacent(token, next)) {
                    segments.push(
                        this.#errorAt(
                            next,
                            "syntax.unexpected-whitespace",
                            { position: "after `.`" },
                            createBadExpression,
                        ),
                    );
                    break;
                }

                segments.push(this.#parseKeyComponent());
                continue;
            }

            if (token.type === TokenTypes.LeftSquareBracket) {
                if (previous !== null && !isAdjacent(previous, token)) {
                    segments.push(
                        this.#errorAt(
                            token,
                            "syntax.unexpected-whitespace",
                            { position: "before `[`" },
                            createBadExpression,
                        ),
                    );
                    break;
                }

                segments.push(this.#parseIndexComponent());
                continue;
            }

            break;
        }
    }

    /** @returns {KeyComponent} */
    #parseKeyComponent() {
        const token = this.#peek();

        switch (token.type) {
            case TokenTypes.Identifier:
            case TokenTypes.Integer:
            case TokenTypes.Float:
            case TokenTypes.Boolean:
            case TokenTypes.Null:
                this.#advance();
                return createIdentifierNode(token.literal, token.offset, this.#endAt(token.offset));
            case TokenTypes.MutableVar:
            case TokenTypes.ConstantVar:
                this.#advance();
                return createVariableKeyComponent(
                    token.literal,
                    token.type === TokenTypes.ConstantVar,
                    token.offset,
                    this.#endAt(token.offset),
                );
            case TokenTypes.DoubleQuote: {
                const key = this.#parseString();

                if (key.type === "string" && key.chunks.length === 0) {
                    this.#raise(token, "syntax.empty-key", {});
                    return createBadExpression(token.offset, this.#endAt(token.offset));
                }

                return key;
            }
            default:
                return this.#errorAt(
                    token,
                    "syntax.expected-key",
                    { found: describeToken(token) },
                    createBadExpression,
                );
        }
    }

    /** @returns {KeyComponent} */
    #parseIndexComponent() {
        const open = this.#peek();
        this.#advance();
        this.#openDelimiters.push(TokenTypes.RightSquareBracket);
        const comments = this.#createCommentState();
        this.#skipTrivia(comments, null);

        const token = this.#peek();
        if (token.type !== TokenTypes.Integer) {
            this.#flushPendingComments(comments);
            const bad = this.#errorAt(
                token,
                "syntax.expected-token",
                { expected: "an integer array index", found: describeToken(token) },
                createBadExpression,
                INDEX_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);

            // The index parser is not a list loop, so consume its closing bracket after recovery
            // to let the surrounding key path continue from the assignment operator.
            if (this.#peek().type === TokenTypes.RightSquareBracket) {
                this.#advance();
            }

            this.#openDelimiters.pop();
            return bad;
        }

        this.#advance();
        const index = parseNumericLiteral(token.literal);
        const component = createIndexKeyComponent(index, open.offset);
        this.#attachLeadingComments(component, comments);

        this.#skipTrivia(comments, component);

        const close = this.#peek();
        if (close.type !== TokenTypes.RightSquareBracket) {
            this.#flushPendingComments(comments);
            const bad = this.#errorAt(
                close,
                "syntax.expected-token",
                { expected: "`]` to close the array index", found: describeToken(close) },
                createBadExpression,
                INDEX_CLOSE_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);

            if (this.#peek().type === TokenTypes.RightSquareBracket) {
                this.#advance();
            }

            this.#openDelimiters.pop();
            return bad;
        }

        this.#flushPendingComments(comments);
        this.#attachInnerComments(component, comments.inner);
        this.#advance();
        this.#openDelimiters.pop();
        return this.#withEnd(component, open.offset);
    }

    /** @returns {Expression} */
    #parseEmbeddedValue() {
        const token = this.#peek();

        if (
            token.type === TokenTypes.LeftCurlyBrace ||
            token.type === TokenTypes.LeftSquareBracket
        ) {
            return this.#errorAt(
                token,
                "syntax.invalid-embedded-value",
                {},
                createBadExpression,
                EMBEDDED_STOP,
            );
        }

        return this.#parseValue(EMBEDDED_STOP);
    }

    /**
     * @param {ReadonlySet<TokenType>} [stopAt]
     * @returns {Expression}
     */
    #parseValue(stopAt = STATEMENT_STOP) {
        const token = this.#peek();

        if (this.#isAtMaxDepth() && NESTING_START.has(token.type)) {
            return this.#errorAt(
                token,
                "syntax.too-deep",
                { limit: MAX_DEPTH },
                createBadExpression,
                stopAt,
            );
        }

        switch (token.type) {
            case TokenTypes.DoubleQuote:
            case TokenTypes.TripleQuote:
                return this.#parseString();
            case TokenTypes.Integer:
            case TokenTypes.Float:
                return this.#parseNumber();
            case TokenTypes.Boolean:
                this.#advance();
                return createBooleanLiteralNode(
                    token.literal === "true",
                    token.offset,
                    this.#endAt(token.offset),
                );
            case TokenTypes.Null:
                this.#advance();
                return createNullLiteralNode(token.offset, this.#endAt(token.offset));
            case TokenTypes.MutableVar:
            case TokenTypes.ConstantVar:
                return this.#parseVariable();
            case TokenTypes.Identifier:
                return this.#parseModifier();
            case TokenTypes.LeftParen:
                return this.#parseResolver();
            case TokenTypes.LeftCurlyBrace:
                return this.#parseBlock();
            case TokenTypes.LeftSquareBracket:
                return this.#parseArray();
            case TokenTypes.Directive:
                return this.#parseDirective(createBadExpression);
            default:
                if (token.type === TokenTypes.Illegal) {
                    return this.#illegalAt(token, createBadExpression, stopAt);
                }

                return this.#errorAt(
                    token,
                    "syntax.expected-value",
                    { found: describeToken(token) },
                    createBadExpression,
                    stopAt,
                );
        }
    }

    /** @returns {Expression} */
    #parseNumber() {
        const token = this.#peek();

        if (token.type === TokenTypes.Float) {
            this.#advance();
            return this.#createNumberLiteral(token, token.literal, true);
        }

        this.#advance();
        const dot = this.#peek();
        const fraction = this.#peek(1);

        if (
            dot.type === TokenTypes.Dot &&
            isAdjacent(token, dot) &&
            (fraction.type === TokenTypes.Integer ||
                fraction.type === TokenTypes.Float ||
                fraction.type === TokenTypes.Identifier) &&
            isAdjacent(dot, fraction)
        ) {
            const source = `${token.literal}.${fraction.literal}`;

            if (VALID_NUMBER_REGEX.test(source)) {
                this.#advance();
                this.#advance();

                return this.#createNumberLiteral(token, source, true);
            }
        }

        return this.#createNumberLiteral(token, token.literal, false);
    }

    /**
     * @param {Token} token
     * @param {string} source
     * @param {boolean} isFloat
     * @returns {Expression}
     */
    #createNumberLiteral(token, source, isFloat) {
        const value = parseNumericLiteral(source);

        if (!Number.isFinite(value)) {
            return this.#errorAt(
                token,
                "syntax.number-out-of-range",
                { literal: source },
                createBadExpression,
            );
        }

        return isFloat
            ? createFloatLiteralNode(value, token.offset, this.#endAt(token.offset))
            : createIntLiteralNode(value, token.offset, this.#endAt(token.offset));
    }

    /** @returns {StringLiteralNode | BadExpression} */
    #parseString() {
        const open = this.#peek();
        this.#advance();
        /** @type {StringChunk[]} */
        const chunks = [];
        /** @type {ReadonlySet<TokenType>} */
        const stringStop = new Set([open.type, TokenTypes.EOF]);

        while (true) {
            const token = this.#peek();

            if (token.type === open.type) {
                this.#advance();
                return createStringLiteralNode(
                    chunks,
                    open.type === TokenTypes.TripleQuote,
                    open.offset,
                    this.#endAt(open.offset),
                );
            }

            if (token.type === TokenTypes.EOF) {
                return this.#errorAt(
                    token,
                    "syntax.unclosed",
                    { construct: "string", expected: "a closing quote" },
                    createBadExpression,
                    stringStop,
                    {
                        related: [
                            {
                                reason: "string opened here",
                                loc: this.#lines.locationAt(open.offset),
                            },
                        ],
                    },
                );
            }

            switch (token.type) {
                case TokenTypes.Text:
                    this.#advance();
                    chunks.push(
                        createTextChunk(
                            token.literal.replaceAll("\r\n", "\n"),
                            token.offset,
                            this.#endAt(token.offset),
                        ),
                    );
                    break;
                case TokenTypes.EscapeSequence: {
                    this.#advance();
                    const decoded = decodeEscapeSequence(token.literal);
                    if (!decoded.ok) {
                        const error = new BconfError(
                            "syntax.invalid-escape",
                            { sequence: token.literal, detail: decoded.error },
                            {
                                loc: this.#lines.locationAt(token.offset),
                                filename: this.#filename,
                            },
                        );

                        if (!this.#recover) {
                            throw error;
                        }

                        this.#report(error.toDiagnostic());
                        chunks.push(createBadExpression(token.offset, this.#endAt(token.offset)));
                        break;
                    }

                    chunks.push(
                        createEscapeSequenceChunk(
                            decoded.value,
                            token.offset,
                            this.#endAt(token.offset),
                        ),
                    );
                    break;
                }
                case TokenTypes.DollarLeftCurlyBrace: {
                    if (this.#isAtMaxDepth()) {
                        chunks.push(
                            this.#errorAt(
                                token,
                                "syntax.too-deep",
                                { limit: MAX_DEPTH },
                                createBadExpression,
                                stringStop,
                            ),
                        );
                        break;
                    }

                    this.#advance();
                    this.#openDelimiters.push(TokenTypes.RightCurlyBrace);
                    const comments = this.#createCommentState();
                    this.#skipTrivia(comments, null);

                    const embedded = this.#parseEmbeddedValue();
                    this.#attachLeadingComments(embedded, comments);
                    this.#skipTrivia(comments, embedded);

                    const close = this.#peek();
                    if (close.type !== TokenTypes.RightCurlyBrace) {
                        this.#flushPendingComments(comments);
                        const bad =
                            close.type === TokenTypes.EOF
                                ? this.#errorAt(
                                      close,
                                      "syntax.unclosed",
                                      { construct: "embedded value", expected: "`}`" },
                                      createBadExpression,
                                      stringStop,
                                      {
                                          related: [
                                              {
                                                  reason: "embedded value opened here",
                                                  loc: this.#lines.locationAt(token.offset),
                                              },
                                          ],
                                      },
                                  )
                                : this.#errorAt(
                                      close,
                                      "syntax.expected-token",
                                      {
                                          expected: "`}` to close the embedded value",
                                          found: describeToken(close),
                                      },
                                      createBadExpression,
                                      stringStop,
                                      {
                                          related: [
                                              {
                                                  reason: "embedded value opened here",
                                                  loc: this.#lines.locationAt(token.offset),
                                              },
                                          ],
                                      },
                                  );
                        this.#attachTrailingComments(bad, comments.inner);
                        this.#openDelimiters.pop();
                        return bad;
                    }

                    this.#flushPendingComments(comments);
                    this.#advance();
                    this.#openDelimiters.pop();
                    const chunk = createEmbeddedValueChunk(
                        embedded,
                        token.offset,
                        this.#endAt(token.offset),
                    );
                    this.#attachInnerComments(chunk, comments.inner);
                    chunks.push(chunk);
                    break;
                }
                default:
                    if (token.type === TokenTypes.Illegal) {
                        this.#advance();
                        chunks.push(createBadExpression(token.offset, this.#endAt(token.offset)));
                        break;
                    }

                    return this.#errorAt(
                        token,
                        "syntax.expected-token",
                        { expected: "the end of the string", found: describeToken(token) },
                        createBadExpression,
                        stringStop,
                    );
            }
        }
    }

    /** @returns {VariablePathNode | BadExpression} */
    #parseVariable() {
        const token = this.#peek();
        this.#advance();

        /** @type {KeyComponent[]} */
        const segments = [
            createVariableKeyComponent(
                token.literal,
                token.type === TokenTypes.ConstantVar,
                token.offset,
                this.#endAt(token.offset),
            ),
        ];

        this.#parsePathTail(segments);
        return createVariablePathNode(segments, token.offset, this.#endAt(token.offset));
    }

    /** @returns {ModifierNode | BadExpression} */
    #parseModifier() {
        const name = this.#peek();
        this.#advance();

        const open = this.#peek();
        if (open.type !== TokenTypes.LeftParen || !isAdjacent(name, open)) {
            return this.#errorAt(
                open,
                "syntax.expected-token",
                {
                    expected: "`(` immediately after the modifier name",
                    found: describeToken(open),
                },
                createBadExpression,
                MODIFIER_STOP,
            );
        }

        this.#advance();
        this.#openDelimiters.push(TokenTypes.RightParen);
        /** @type {(Expression | SpreadNode)[]} */
        const args = [];
        const comments = this.#createCommentState();
        /** @type {Expression | SpreadNode | null} */
        let previous = null;

        while (true) {
            this.#skipTrivia(comments, previous);

            const token = this.#peek();

            if (token.type === TokenTypes.RightParen) {
                this.#flushPendingComments(comments);
                this.#advance();
                return this.#finishModifier(name, args, comments);
            }

            if (this.#recover && this.#belongsOutside(TokenTypes.RightParen, false)) {
                const bad = this.#errorAt(
                    token,
                    "syntax.expected-value",
                    { found: describeToken(token) },
                    createBadExpression,
                    MODIFIER_STOP,
                );
                this.#attachLeadingComments(bad, comments);
                args.push(bad);
                return this.#finishModifier(name, args, comments);
            }

            const arg = this.#parseArgument(MODIFIER_STOP);
            this.#attachLeadingComments(arg, comments);
            args.push(arg);
            previous = arg;

            this.#skipTrivia(comments, previous);

            const next = this.#peek();

            if (next.type === TokenTypes.Comma) {
                this.#flushPendingComments(comments);
                this.#advance();
                previous = null;
                continue;
            }

            if (next.type === TokenTypes.RightParen) {
                this.#flushPendingComments(comments);
                this.#advance();
                return this.#finishModifier(name, args, comments);
            }

            if (this.#recover && next.type !== TokenTypes.EOF && this.#reportedAt(next)) {
                this.#flushPendingComments(comments);
                return this.#finishModifier(name, args, comments);
            }

            this.#flushPendingComments(comments);

            if (next.type === TokenTypes.EOF) {
                const bad = this.#errorAt(
                    next,
                    "syntax.unclosed",
                    { construct: "modifier arguments", expected: "`)`" },
                    createBadExpression,
                    MODIFIER_STOP,
                    {
                        related: [
                            {
                                reason: "modifier arguments opened here",
                                loc: this.#lines.locationAt(open.offset),
                            },
                        ],
                    },
                );
                this.#attachTrailingComments(bad, comments.inner);
                args.push(bad);
                return this.#finishModifier(name, args, comments);
            }

            const bad = this.#errorAt(
                next,
                "syntax.expected-token",
                { expected: "`,` or `)`", found: describeToken(next) },
                createBadExpression,
                MODIFIER_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            args.push(bad);

            const after = this.#peek();
            if (after.type === TokenTypes.Comma) {
                this.#advance();
                previous = null;
                continue;
            }

            if (after.type === TokenTypes.RightParen) {
                this.#advance();
            }

            return this.#finishModifier(name, args, comments);
        }
    }

    /**
     * @param {Token} name
     * @param {(Expression | SpreadNode)[]} args
     * @param {CommentState} comments
     * @returns {ModifierNode}
     */
    #finishModifier(name, args, comments) {
        this.#flushPendingComments(comments);
        this.#openDelimiters.pop();
        const modifier = createModifierNode(
            name.literal,
            args,
            name.offset,
            this.#endAt(name.offset),
        );
        this.#attachInnerComments(modifier, comments.inner);
        return modifier;
    }

    /**
     * @param {ReadonlySet<TokenType>} stopAt
     * @returns {Expression | SpreadNode}
     */
    #parseArgument(stopAt) {
        if (this.#peek().type === TokenTypes.Spread) {
            return this.#parseSpread(stopAt, createBadExpression);
        }

        return this.#parseValue(stopAt);
    }

    /** @returns {ResolverNode} */
    #parseResolver() {
        const open = this.#peek();
        this.#advance();
        this.#openDelimiters.push(TokenTypes.RightParen);
        const comments = this.#createCommentState();
        /** @type {ResolverBranchNode | null} */
        let previous = null;

        this.#skipTrivia(comments, previous);

        if (this.#peek().type === TokenTypes.Pipe) {
            this.#flushPendingComments(comments);
            this.#advance();
            this.#skipTrivia(comments, previous);
        }

        /** @type {ResolverBranchNode[]} */
        const branches = [];

        while (true) {
            if (this.#recover && this.#belongsOutside(TokenTypes.RightParen, false)) {
                const bad = this.#errorAt(
                    this.#peek(),
                    "syntax.expected-value",
                    { found: describeToken(this.#peek()) },
                    createBadExpression,
                    RESOLVER_STOP,
                );
                this.#attachLeadingComments(bad, comments);
                branches.push(createResolverBranchNode(bad, undefined, bad.start, bad.end));
                return this.#finishResolver(open, branches, comments);
            }

            const resolverBranch = this.#parseResolverBranch();
            this.#attachLeadingComments(resolverBranch, comments);
            branches.push(resolverBranch);
            previous = resolverBranch;

            this.#skipTrivia(comments, previous);

            if (this.#peek().type === TokenTypes.Pipe) {
                this.#flushPendingComments(comments);
                this.#advance();
                previous = null;
                this.#skipTrivia(comments, previous);
                continue;
            }

            const close = this.#peek();

            if (close.type === TokenTypes.RightParen) {
                this.#flushPendingComments(comments);
                this.#advance();
                return this.#finishResolver(open, branches, comments);
            }

            if (this.#recover && close.type !== TokenTypes.EOF && this.#reportedAt(close)) {
                this.#flushPendingComments(comments);
                return this.#finishResolver(open, branches, comments);
            }

            this.#flushPendingComments(comments);
            const bad = this.#missingResolverClose(close, open);
            this.#attachTrailingComments(bad, comments.inner);
            branches.push(createResolverBranchNode(bad, undefined, bad.start, bad.end));

            const after = this.#peek();
            if (after.type === TokenTypes.Pipe) {
                this.#advance();
                previous = null;
                this.#skipTrivia(comments, previous);
                continue;
            }

            if (after.type === TokenTypes.RightParen) {
                this.#advance();
            }

            return this.#finishResolver(open, branches, comments);
        }
    }

    /**
     * Reports the same error as a missing resolver closer did before children were kept.
     *
     * @param {Token} close
     * @param {Token} open
     * @returns {BadExpression}
     */
    #missingResolverClose(close, open) {
        const related = [
            { reason: "resolver opened here", loc: this.#lines.locationAt(open.offset) },
        ];

        return close.type === TokenTypes.EOF
            ? this.#errorAt(
                  close,
                  "syntax.unclosed",
                  { construct: "resolver", expected: "`)`" },
                  createBadExpression,
                  RESOLVER_STOP,
                  { related },
              )
            : this.#errorAt(
                  close,
                  "syntax.expected-token",
                  { expected: "`)` to close the resolver", found: describeToken(close) },
                  createBadExpression,
                  RESOLVER_STOP,
                  { related },
              );
    }

    /**
     * @param {Token} open
     * @param {ResolverBranchNode[]} branches
     * @param {CommentState} comments
     * @returns {ResolverNode}
     */
    #finishResolver(open, branches, comments) {
        this.#flushPendingComments(comments);
        this.#openDelimiters.pop();
        const resolver = createResolverNode(branches, open.offset, this.#endAt(open.offset));
        this.#attachInnerComments(resolver, comments.inner);
        return resolver;
    }

    /**
     * @param {Expression} node
     * @returns {boolean}
     */
    #isResolverCondition(node) {
        switch (node.type) {
            case "boolean":
            case "variable":
            case "modifier":
            case "resolver":
            case "directive":
            case "badExpression":
                return true;
            default:
                return false;
        }
    }

    /** @returns {ResolverBranchNode} */
    #parseResolverBranch() {
        const firstToken = this.#peek();
        const start = firstToken.offset;
        const first = this.#parseValue(RESOLVER_STOP);
        const beforeArrow = this.#createCommentState();
        this.#skipTrivia(beforeArrow, first);

        if (this.#peek().type !== TokenTypes.Arrow) {
            this.#flushPendingComments(beforeArrow);
            const branch = createResolverBranchNode(first, undefined, start, this.#endAt(start));
            this.#attachInnerComments(branch, beforeArrow.inner);
            return branch;
        }

        this.#flushPendingComments(beforeArrow);

        let condition = first;
        if (!this.#isResolverCondition(first)) {
            this.#raise(firstToken, "syntax.invalid-resolver-condition", {});

            const badCondition = createBadExpression(first.start, this.#endAt(first.start));
            if (first.leadingComments) {
                badCondition.leadingComments = first.leadingComments;
            }
            if (first.trailingComments) {
                badCondition.trailingComments = first.trailingComments;
            }
            condition = badCondition;
        }

        this.#advance();

        const beforeValue = this.#createCommentState();
        this.#skipTrivia(beforeValue, null);
        const value = this.#parseValue(RESOLVER_STOP);
        this.#attachLeadingComments(value, beforeValue);
        this.#skipTrivia(beforeValue, value);
        this.#flushPendingComments(beforeValue);

        const branch = createResolverBranchNode(value, condition, start, this.#endAt(start));
        this.#attachInnerComments(branch, [...beforeArrow.inner, ...beforeValue.inner]);
        return branch;
    }

    /** @returns {ArrayLiteralNode} */
    #parseArray() {
        const open = this.#peek();
        this.#advance();
        this.#openDelimiters.push(TokenTypes.RightSquareBracket);
        /** @type {(Expression | SpreadNode)[]} */
        const values = [];
        const comments = this.#createCommentState();
        /** @type {Expression | SpreadNode | null} */
        let previous = null;

        while (true) {
            this.#skipTrivia(comments, previous);

            const token = this.#peek();

            if (token.type === TokenTypes.RightSquareBracket) {
                this.#flushPendingComments(comments);
                this.#advance();
                return this.#finishArray(open, values, comments);
            }

            if (token.type === TokenTypes.EOF) {
                const bad = this.#errorAt(
                    token,
                    "syntax.unclosed",
                    { construct: "array", expected: "`]`" },
                    createBadExpression,
                    ARRAY_STOP,
                    {
                        related: [
                            {
                                reason: "array opened here",
                                loc: this.#lines.locationAt(open.offset),
                            },
                        ],
                    },
                );
                this.#flushPendingComments(comments);
                this.#attachTrailingComments(bad, comments.inner);
                values.push(bad);
                return this.#finishArray(open, values, comments);
            }

            if (this.#recover && this.#belongsOutside(TokenTypes.RightSquareBracket, false)) {
                const bad = this.#errorAt(
                    token,
                    "syntax.expected-value",
                    { found: describeToken(token) },
                    createBadExpression,
                    ARRAY_STOP,
                );
                this.#attachLeadingComments(bad, comments);
                values.push(bad);
                return this.#finishArray(open, values, comments);
            }

            const value = this.#parseArgument(ARRAY_STOP);
            this.#attachLeadingComments(value, comments);
            values.push(value);
            previous = value;

            this.#skipTrivia(comments, previous);

            const next = this.#peek();

            if (next.type === TokenTypes.Comma) {
                this.#flushPendingComments(comments);
                this.#advance();
                previous = null;
                continue;
            }

            if (next.type === TokenTypes.RightSquareBracket) {
                this.#flushPendingComments(comments);
                this.#advance();
                return this.#finishArray(open, values, comments);
            }

            if (this.#recover && next.type !== TokenTypes.EOF && this.#reportedAt(next)) {
                this.#flushPendingComments(comments);
                return this.#finishArray(open, values, comments);
            }

            this.#flushPendingComments(comments);

            if (next.type === TokenTypes.EOF) {
                const bad = this.#errorAt(
                    next,
                    "syntax.unclosed",
                    { construct: "array", expected: "`]`" },
                    createBadExpression,
                    ARRAY_STOP,
                    {
                        related: [
                            {
                                reason: "array opened here",
                                loc: this.#lines.locationAt(open.offset),
                            },
                        ],
                    },
                );
                this.#attachTrailingComments(bad, comments.inner);
                values.push(bad);
                return this.#finishArray(open, values, comments);
            }

            const bad = this.#errorAt(
                next,
                "syntax.expected-token",
                { expected: "`,` or `]`", found: describeToken(next) },
                createBadExpression,
                ARRAY_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            values.push(bad);

            const after = this.#peek();
            if (after.type === TokenTypes.Comma) {
                this.#advance();
                previous = null;
                continue;
            }

            if (after.type === TokenTypes.RightSquareBracket) {
                this.#advance();
            }

            return this.#finishArray(open, values, comments);
        }
    }

    /**
     * @param {Token} open
     * @param {(Expression | SpreadNode)[]} values
     * @param {CommentState} comments
     * @returns {ArrayLiteralNode}
     */
    #finishArray(open, values, comments) {
        this.#flushPendingComments(comments);
        this.#openDelimiters.pop();
        const array = createArrayLiteralNode(values, open.offset, this.#endAt(open.offset));
        this.#attachInnerComments(array, comments.inner);
        return array;
    }

    /** @returns {BlockLiteralNode} */
    #parseBlock() {
        const open = this.#peek();
        this.#advance();
        this.#openDelimiters.push(TokenTypes.RightCurlyBrace);
        const { body, innerComments, unterminated } = this.#parseBlockBody(
            TokenTypes.RightCurlyBrace,
        );

        if (unterminated) {
            const close = this.#peek();
            const bad = this.#errorAt(
                close,
                "syntax.unclosed",
                { construct: "block", expected: "`}`" },
                createBadStatement,
                STATEMENT_STOP,
                {
                    related: [
                        { reason: "block opened here", loc: this.#lines.locationAt(open.offset) },
                    ],
                },
            );
            body.push(bad);
            this.#openDelimiters.pop();
            const block = createBlockLiteralNode(body, open.offset, this.#endAt(open.offset));
            this.#attachInnerComments(block, innerComments);
            return block;
        }

        this.#advance();
        this.#openDelimiters.pop();
        const block = createBlockLiteralNode(body, open.offset, this.#endAt(open.offset));
        this.#attachInnerComments(block, innerComments);
        return block;
    }

    /**
     * @template {BadExpression | BadStatement} T
     * @param {ReadonlySet<TokenType>} stopAt
     * @param {(start: number) => T} createNode
     * @returns {SpreadNode | T}
     */
    #parseSpread(stopAt, createNode) {
        const token = this.#peek();
        this.#advance();

        const source = this.#peek();

        if (!isAdjacent(token, source)) {
            return this.#errorAt(
                source,
                "syntax.unexpected-whitespace",
                { position: "after `...`" },
                createNode,
                stopAt,
            );
        }

        switch (source.type) {
            case TokenTypes.MutableVar:
            case TokenTypes.ConstantVar:
            case TokenTypes.Identifier:
            case TokenTypes.LeftParen:
            case TokenTypes.LeftCurlyBrace:
            case TokenTypes.LeftSquareBracket:
            case TokenTypes.Directive:
                return createSpreadNode(
                    this.#parseValue(stopAt),
                    token.offset,
                    this.#endAt(token.offset),
                );
            default:
                return this.#errorAt(
                    source,
                    "syntax.expected-value",
                    { found: describeToken(source) },
                    createNode,
                    stopAt,
                );
        }
    }

    /**
     * @template {BadExpression | BadStatement} T
     * @param {(start: number) => T} createNode
     * @returns {DirectiveNode | T}
     */
    #parseDirective(createNode) {
        const token = this.#peek();
        this.#advance();

        /** @type {(IdentifierNode | Expression)[]} */
        const args = [];

        while (true) {
            // A container inside an earlier argument may have consumed the newline before it
            // stopped. That token starts the next statement, not another directive argument.
            if (this.#recover && this.#isFirstOnLine()) {
                return createDirectiveNode(
                    token.literal,
                    args,
                    token.offset,
                    this.#endAt(token.offset),
                );
            }

            const arg = this.#peek();

            if (!isDirectiveArgStart(arg.type)) {
                return createDirectiveNode(
                    token.literal,
                    args,
                    token.offset,
                    this.#endAt(token.offset),
                );
            }

            const previous = this.#lastToken;
            if (previous === null || !hasWhitespaceBetween(previous, arg)) {
                return this.#errorAt(arg, "syntax.missing-whitespace", {}, createNode);
            }

            switch (arg.type) {
                case TokenTypes.Directive:
                    this.#directiveDepth++;
                    args.push(this.#parseValue());
                    this.#directiveDepth--;
                    continue;
                case TokenTypes.Identifier: {
                    const next = this.#peek(1);

                    if (next.type === TokenTypes.LeftParen && isAdjacent(arg, next)) {
                        args.push(this.#parseValue());
                    } else {
                        this.#advance();
                        args.push(
                            createIdentifierNode(arg.literal, arg.offset, this.#endAt(arg.offset)),
                        );
                    }
                    continue;
                }
                case TokenTypes.DoubleQuote:
                case TokenTypes.TripleQuote:
                case TokenTypes.Integer:
                case TokenTypes.Float:
                case TokenTypes.Boolean:
                case TokenTypes.Null:
                case TokenTypes.MutableVar:
                case TokenTypes.ConstantVar:
                case TokenTypes.LeftParen:
                case TokenTypes.LeftCurlyBrace:
                case TokenTypes.LeftSquareBracket:
                    args.push(this.#parseValue());
                    continue;
                default:
                    return createDirectiveNode(
                        token.literal,
                        args,
                        token.offset,
                        this.#endAt(token.offset),
                    );
            }
        }
    }

    /** @returns {DocumentNode} */
    parseDocument() {
        const { body, innerComments } = this.#parseBlockBody(TokenTypes.EOF);
        const end = this.#endPositions ? this.#peek().offset : undefined;
        const document = createDocumentNode(body, this.#source, 0, end);

        if (this.#filename !== undefined) {
            document.filename = this.#filename;
        }

        if (innerComments.length > 0) {
            document.comments = innerComments;
        }

        return document;
    }

    /**
     * Parses tokens that are one key path and nothing else. Quoted keys cannot contain embedded
     * values, because there is no scope to evaluate them in.
     *
     * @returns {KeyPathNode}
     */
    parseOnlyKeyPath() {
        const embedded = this.#tokens.find(({ type }) => type === TokenTypes.DollarLeftCurlyBrace);
        if (embedded !== undefined) {
            this.#raise(embedded, "syntax.expected-token", {
                expected: "a key without embedded values",
                found: describeToken(embedded),
            });
        }

        const path = this.#parseKeyPath();
        if (path.start > 0) {
            this.#raise({ offset: 0 }, "syntax.unexpected-whitespace", {
                position: "before the key path",
            });
        }

        const next = this.#peek();
        if (next.type !== TokenTypes.EOF) {
            this.#raise(next, "syntax.expected-token", {
                expected: "the end of the key path",
                found: describeToken(next),
            });
        }

        const { offset, literal } = this.#lastToken ?? next;
        const end = offset + literal.length;
        if (next.offset > end) {
            this.#raise({ offset: end }, "syntax.unexpected-whitespace", {
                position: "after the key path",
            });
        }

        return path;
    }
}

export class Parser {
    /** @type {string} */ #source;
    /** @type {ParserOpts} */ #opts;
    /** @type {readonly Token[]} */ #tokens = [];
    /** @type {Diagnostic[]} */ #diagnostics = [];

    /**
     * @param {string} source
     * @param {ParserOpts} [opts]
     */
    constructor(source, opts = {}) {
        this.#source = source;
        this.#opts = opts;
    }

    /** @returns {Diagnostic[]} */
    get diagnostics() {
        return [...this.#diagnostics];
    }

    /** @returns {readonly Token[]} */
    get tokens() {
        return this.#tokens;
    }

    /** @returns {DocumentNode} */
    parseDocument() {
        const { recover = false, filename } = this.#opts;
        const { tokens, diagnostics } = new Lexer(this.#source, { recover, filename }).tokenize();
        this.#tokens = tokens;

        const parser = new TokenParser(tokens, this.#source, this.#opts);
        const document = parser.parseDocument();
        this.#diagnostics = [...diagnostics, ...parser.diagnostics];
        return document;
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
    const { tokens } = new Lexer(source).tokenize();
    return new TokenParser(tokens, source).parseOnlyKeyPath();
}

/**
 * @param {Token} left
 * @param {Token} right
 * @returns {boolean}
 */
function isAdjacent(left, right) {
    return left.offset + left.literal.length === right.offset;
}

/**
 * @param {Token} left
 * @param {Token} right
 * @returns {boolean}
 */
function hasWhitespaceBetween(left, right) {
    return right.offset > left.offset + left.literal.length;
}

/**
 * @param {TokenType} type
 * @returns {boolean}
 */
function isDirectiveArgStart(type) {
    switch (type) {
        case TokenTypes.Directive:
        case TokenTypes.DoubleQuote:
        case TokenTypes.TripleQuote:
        case TokenTypes.Integer:
        case TokenTypes.Float:
        case TokenTypes.Boolean:
        case TokenTypes.Null:
        case TokenTypes.MutableVar:
        case TokenTypes.ConstantVar:
        case TokenTypes.Identifier:
        case TokenTypes.LeftParen:
        case TokenTypes.LeftCurlyBrace:
        case TokenTypes.LeftSquareBracket:
            return true;
        default:
            return false;
    }
}

/**
 * @param {string} raw
 * @returns {{ ok: true; value: string } | { ok: false; error: string }}
 */
function decodeEscapeSequence(raw) {
    switch (raw.codePointAt(1)) {
        case Char.DQuote:
            return { ok: true, value: '"' };
        case Char.Dollar:
            return { ok: true, value: "$" };
        case Char.Backslash:
            return { ok: true, value: "\\" };
        case Char.LowercaseB:
            return { ok: true, value: "\b" };
        case Char.LowercaseF:
            return { ok: true, value: "\f" };
        case Char.LowercaseN:
            return { ok: true, value: "\n" };
        case Char.LowercaseR:
            return { ok: true, value: "\r" };
        case Char.LowercaseT:
            return { ok: true, value: "\t" };
        case Char.LowercaseU: {
            const codePoint = readHexCodePoint(raw, 2, 4);

            if (codePoint === -1) {
                return { ok: false, error: "expected 4 hexadecimal digits" };
            }

            if (!isUnicodeScalar(codePoint)) {
                return { ok: false, error: "not a valid Unicode scalar value" };
            }

            return { ok: true, value: String.fromCodePoint(codePoint) };
        }
        case Char.UppercaseU: {
            const codePoint = readHexCodePoint(raw, 2, 8);

            if (codePoint === -1) {
                return { ok: false, error: "expected 8 hexadecimal digits" };
            }

            if (!isUnicodeScalar(codePoint)) {
                return { ok: false, error: "not a valid Unicode scalar value" };
            }

            return { ok: true, value: String.fromCodePoint(codePoint) };
        }
        default:
            return { ok: false, error: "unknown escape sequence" };
    }
}

/**
 * @param {string} raw
 * @param {number} start
 * @param {number} length
 * @returns {number}
 */
function readHexCodePoint(raw, start, length) {
    let value = 0;
    let digits = 0;

    for (let i = 0; i < length; i++) {
        const codePoint = raw.codePointAt(start + i);
        if (codePoint === undefined) {
            break;
        }

        const digit = hexDigit(codePoint);
        if (digit === -1) {
            break;
        }

        value = value * 16 + digit;
        digits++;
    }

    return digits === length ? value : -1;
}

/**
 * @param {number} codePoint
 * @returns {boolean}
 */
function isUnicodeScalar(codePoint) {
    return codePoint >= 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);
}

/**
 * @param {number} codePoint
 * @returns {number}
 */
function hexDigit(codePoint) {
    if (codePoint >= 0x30 && codePoint <= 0x39) {
        return codePoint - 0x30;
    }

    if (codePoint >= 0x41 && codePoint <= 0x46) {
        return codePoint - 0x41 + 10;
    }

    if (codePoint >= 0x61 && codePoint <= 0x66) {
        return codePoint - 0x61 + 10;
    }

    return -1;
}
