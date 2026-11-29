/**
 * @import {
 *   ArrayLiteralNode,
 *   BadExpression,
 *   BadStatement,
 *   BlockLiteralNode,
 *   CommentNode,
 *   DirectiveNode,
 *   DocumentNode,
 *   EmbeddedValueChunk,
 *   Expression,
 *   IdentifierNode,
 *   IndexComponent,
 *   InnerCommentableNode,
 *   KeyComponent,
 *   KeyPathNode,
 *   KeyValueNode,
 *   ModifierNode,
 *   Node,
 *   ParserOpts,
 *   ResolverBranchNode,
 *   ResolverNode,
 *   SourceLocation,
 *   SpreadNode,
 *   Statement,
 *   StringChunk,
 *   StringLiteralNode,
 *   Token,
 *   TokenType,
 *   VariablePathNode
 * } from "./types.js"
 */

import { Char, Lexer, TokenTypes } from "./lexer.js";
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
    createIndexComponent,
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
} from "./nodes.js";

/**
 * @typedef {{
 *     pending: CommentNode[];
 *     inner: CommentNode[];
 *     newlines: number;
 * }} CommentState
 */

/** @type {ParserOpts} */
const defaultParserOptions = {};

/** @type {Token} */
const SYNTHETIC_EOF = {
    type: TokenTypes.EOF,
    literal: "",
    loc: { offset: 0, row: 1, col: 0 },
};

/** @type {ReadonlyMap<TokenType, TokenType>} */
const OPEN_TO_CLOSE = new Map([
    [TokenTypes.LeftParen, TokenTypes.RightParen],
    [TokenTypes.LeftSquareBracket, TokenTypes.RightSquareBracket],
    [TokenTypes.LeftCurlyBrace, TokenTypes.RightCurlyBrace],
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

/** @type {ReadonlySet<TokenType>} */
const COMMENT_STOP = new Set([TokenTypes.Newline, TokenTypes.EOF]);

/** @type {ReadonlySet<TokenType>} */
const EMBEDDED_STOP = new Set([TokenTypes.RightCurlyBrace]);

export class Parser {
    /** @type {Token[]} */ #tokens;
    /** @type {boolean} */ #recover;
    /** @type {number} */ #pos = 0;
    /** @type {Token | null} */ #lastToken = null;

    /**
     * @param {Token[]} tokens
     * @param {ParserOpts} [opts]
     */
    constructor(tokens, opts) {
        this.#tokens = tokens;
        this.#recover = (structuredClone(opts) ?? defaultParserOptions).recover ?? false;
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

        this.#lastToken = token;
        return token;
    }

    /** @returns {CommentNode} */
    #parseComment() {
        const start = this.#peek();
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
                if (!this.#recover) {
                    this.#error(
                        token,
                        "Illegal character in comment",
                        createBadStatement,
                        COMMENT_STOP,
                    );
                }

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

        const comment = createCommentNode(text, start.loc);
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
     * @param {Node | ResolverBranchNode | IndexComponent | null} previous
     * @returns {CommentNode}
     */
    #collectComment(state, previous) {
        const token = this.#peek();
        const inline =
            previous !== null &&
            this.#lastToken !== null &&
            this.#lastToken.loc.row === token.loc.row;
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
     * @param {Node | ResolverBranchNode | IndexComponent | null} previous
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
     * @param {Node | ResolverBranchNode | IndexComponent} node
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
     * @param {Node | ResolverBranchNode | IndexComponent} node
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

    /**
     * @param {ReadonlySet<TokenType>} stopAt
     * @param {BadExpression | BadStatement} badNode
     */
    #synchronize(stopAt, badNode) {
        /** @type {TokenType[]} */
        const closingDelimiters = [];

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

            const expected = closingDelimiters[closingDelimiters.length - 1];
            if (expected !== undefined) {
                if (token.type === expected) {
                    closingDelimiters.pop();
                } else {
                    const close = OPEN_TO_CLOSE.get(token.type);
                    if (close !== undefined) {
                        closingDelimiters.push(close);
                    }
                }

                this.#advance();
                continue;
            }

            if (stopAt.has(token.type)) {
                return;
            }

            const close = OPEN_TO_CLOSE.get(token.type);
            if (close !== undefined) {
                closingDelimiters.push(close);
            }

            this.#advance();
        }
    }

    /**
     * @template {BadExpression | BadStatement} T
     * @param {Token} token
     * @param {string} message
     * @param {(loc: SourceLocation) => T} createNode
     * @param {ReadonlySet<TokenType>} [stopAt]
     * @returns {T}
     */
    #error(token, message, createNode, stopAt = STATEMENT_STOP) {
        if (!this.#recover) {
            throw new Error(`${message} at ${token.loc.row}:${token.loc.col}`);
        }

        const badNode = createNode(token.loc);
        this.#synchronize(stopAt, badNode);
        return badNode;
    }

    /**
     * @param {TokenType} endType
     * @returns {{ body: Statement[]; innerComments: CommentNode[] }}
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
                const bad = this.#error(
                    token,
                    "Unexpected end of input while parsing a block",
                    createBadStatement,
                );
                statements.push(bad);
                break;
            }

            if (token.type === TokenTypes.Semicolon) {
                this.#flushPendingComments(comments);
                this.#advance();
                continue;
            }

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

            if (sawNewline) {
                continue;
            }

            this.#error(
                terminator,
                `Expected a newline or semicolon after statement but found ${describeToken(terminator)}`,
                createBadStatement,
            );

            // Recovery may stop on the offending token itself. Consume it so the body loop
            // always makes progress.
            if (this.#peek() === terminator) {
                this.#advance();
            }
        }

        this.#flushPendingComments(comments);
        return { body: statements, innerComments: comments.inner };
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
                return this.#error(
                    token,
                    `Expected a statement but found ${describeToken(token)}`,
                    createBadStatement,
                );
        }
    }

    /** @returns {KeyValueNode} */
    #parseKeyValue() {
        const loc = this.#peek().loc;
        const path = this.#parseKeyPath();
        const token = this.#peek();

        switch (token.type) {
            case TokenTypes.AssignOp:
                this.#advance();
                return createKeyValueNode(path, "=", this.#parseValue(), loc);
            case TokenTypes.ConditionalAssignmentOp:
                this.#advance();
                return createKeyValueNode(path, "?=", this.#parseValue(), loc);
            case TokenTypes.AppendOp:
                this.#advance();
                return createKeyValueNode(path, "<<", this.#parseValue(), loc);
            case TokenTypes.LeftCurlyBrace:
                return createKeyValueNode(path, "=", this.#parseBlock(), loc);
            default:
                return createKeyValueNode(path, "=", createBooleanLiteralNode(true, loc), loc);
        }
    }

    /** @returns {KeyPathNode} */
    #parseKeyPath() {
        const loc = this.#peek().loc;
        /** @type {KeyComponent[]} */
        const segments = [this.#parseKeyComponent()];

        while (true) {
            const token = this.#peek();
            const previous = this.#lastToken;

            if (token.type === TokenTypes.Dot) {
                if (previous !== null && !isAdjacent(previous, token)) {
                    segments.push(
                        this.#error(
                            token,
                            "Expected `.` immediately after key",
                            createBadExpression,
                        ),
                    );
                    break;
                }

                this.#advance();

                const next = this.#peek();
                if (!isAdjacent(token, next)) {
                    segments.push(
                        this.#error(
                            next,
                            "Expected a key immediately after `.`",
                            createBadExpression,
                        ),
                    );
                    break;
                }

                segments.push(this.#parseKeyComponent(true));
                continue;
            }

            if (token.type === TokenTypes.LeftSquareBracket) {
                if (previous !== null && !isAdjacent(previous, token)) {
                    segments.push(
                        this.#error(
                            token,
                            "Expected `[` immediately after key",
                            createBadExpression,
                        ),
                    );
                    break;
                }

                segments.push(this.#parseKeyComponent());
                continue;
            }

            break;
        }

        return createKeyPathNode(segments, loc);
    }

    /**
     * @param {boolean} [afterDot]
     * @returns {KeyComponent}
     */
    #parseKeyComponent(afterDot = false) {
        const token = this.#peek();

        switch (token.type) {
            case TokenTypes.Identifier:
            case TokenTypes.Integer:
            case TokenTypes.Float:
            case TokenTypes.Boolean:
            case TokenTypes.Null:
                this.#advance();
                return createIdentifierNode(token.literal, token.loc);
            case TokenTypes.MutableVar:
            case TokenTypes.ConstantVar:
                this.#advance();
                return createVariableKeyComponent(
                    token.literal,
                    token.type === TokenTypes.ConstantVar,
                    token.loc,
                );
            case TokenTypes.LeftSquareBracket:
                if (afterDot) {
                    return this.#error(token, "Expected a key after `.`", createBadExpression);
                }

                return this.#parseIndexComponent();
            case TokenTypes.DoubleQuote: {
                const key = this.#parseString();

                if (key.type === "string" && key.chunks.length === 0) {
                    if (!this.#recover) {
                        this.#error(token, "Quoted keys cannot be empty", createBadExpression);
                    }

                    return createBadExpression(token.loc);
                }

                return key;
            }
            default:
                return this.#error(
                    token,
                    afterDot
                        ? `Expected a key after \`.\` but found ${describeToken(token)}`
                        : `Expected a key component but found ${describeToken(token)}`,
                    createBadExpression,
                );
        }
    }

    /** @returns {KeyComponent} */
    #parseIndexComponent() {
        const open = this.#peek();

        if (open.type !== TokenTypes.LeftSquareBracket) {
            return this.#error(open, "Expected `[`", createBadExpression, INDEX_STOP);
        }

        this.#advance();
        const comments = this.#createCommentState();
        this.#skipTrivia(comments, null);

        const token = this.#peek();
        if (token.type !== TokenTypes.Integer) {
            this.#flushPendingComments(comments);
            const bad = this.#error(
                token,
                "Expected an integer array index",
                createBadExpression,
                INDEX_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);

            // The index parser is not a list loop, so consume its closing bracket after recovery
            // to let the surrounding key path continue from the assignment operator.
            if (this.#peek().type === TokenTypes.RightSquareBracket) {
                this.#advance();
            }

            return bad;
        }

        this.#advance();
        const index = parseNumericLiteral(token.literal);
        const component = createIndexComponent(index, open.loc);
        this.#attachLeadingComments(component, comments);

        this.#skipTrivia(comments, component);

        const close = this.#peek();
        if (close.type !== TokenTypes.RightSquareBracket) {
            this.#flushPendingComments(comments);
            const bad = this.#error(
                close,
                "Expected `]` to close the array index",
                createBadExpression,
                INDEX_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);

            if (this.#peek().type === TokenTypes.RightSquareBracket) {
                this.#advance();
            }

            return bad;
        }

        this.#flushPendingComments(comments);
        this.#attachInnerComments(component, comments.inner);
        this.#advance();
        return component;
    }

    /** @returns {Expression} */
    #parseEmbeddedValue() {
        const token = this.#peek();

        if (
            token.type === TokenTypes.LeftCurlyBrace ||
            token.type === TokenTypes.LeftSquareBracket
        ) {
            return this.#error(
                token,
                "Embedded values cannot contain block or array literals",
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

        switch (token.type) {
            case TokenTypes.DoubleQuote:
            case TokenTypes.TripleQuote:
                return this.#parseString();
            case TokenTypes.Integer:
            case TokenTypes.Float:
                return this.#parseNumber();
            case TokenTypes.Boolean:
                this.#advance();
                return createBooleanLiteralNode(token.literal === "true", token.loc);
            case TokenTypes.Null:
                this.#advance();
                return createNullLiteralNode(token.loc);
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
                return this.#error(
                    token,
                    `Expected a value but found ${describeToken(token)}`,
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
            return createFloatLiteralNode(parseNumericLiteral(token.literal), token.loc);
        }

        if (token.type !== TokenTypes.Integer) {
            return this.#error(
                token,
                `Expected a number but found ${describeToken(token)}`,
                createBadExpression,
            );
        }

        this.#advance();
        const dot = this.#peek();
        const fraction = this.#peek(1);

        if (
            dot.type === TokenTypes.Dot &&
            isAdjacent(token, dot) &&
            (fraction.type === TokenTypes.Integer || fraction.type === TokenTypes.Float) &&
            isAdjacent(dot, fraction)
        ) {
            this.#advance();
            this.#advance();

            return createFloatLiteralNode(
                parseNumericLiteral(`${token.literal}.${fraction.literal}`),
                token.loc,
            );
        }

        return createIntLiteralNode(parseNumericLiteral(token.literal), token.loc);
    }

    /** @returns {StringLiteralNode | BadExpression} */
    #parseString() {
        const open = this.#peek();

        if (open.type !== TokenTypes.DoubleQuote && open.type !== TokenTypes.TripleQuote) {
            return this.#error(open, "Expected a string", createBadExpression);
        }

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
                    open.loc,
                );
            }

            if (token.type === TokenTypes.EOF) {
                return this.#error(
                    token,
                    "Unexpected end of input while parsing a string",
                    createBadExpression,
                    stringStop,
                );
            }

            switch (token.type) {
                case TokenTypes.Text:
                    this.#advance();
                    chunks.push(createTextChunk(token.literal, token.loc));
                    break;
                case TokenTypes.EscapeSequence:
                    this.#advance();
                    chunks.push(
                        createEscapeSequenceChunk(decodeEscapeSequence(token.literal), token.loc),
                    );
                    break;
                case TokenTypes.DollarLeftCurlyBrace: {
                    this.#advance();
                    const comments = this.#createCommentState();
                    this.#skipTrivia(comments, null);

                    const embedded = this.#parseEmbeddedValue();
                    this.#attachLeadingComments(embedded, comments);
                    this.#skipTrivia(comments, embedded);

                    const close = this.#peek();
                    if (close.type !== TokenTypes.RightCurlyBrace) {
                        this.#flushPendingComments(comments);
                        const bad = this.#error(
                            close,
                            "Expected `}` to close the embedded value",
                            createBadExpression,
                            stringStop,
                        );
                        this.#attachTrailingComments(bad, comments.inner);
                        return bad;
                    }

                    this.#flushPendingComments(comments);
                    this.#advance();
                    const chunk = createEmbeddedValueChunk(embedded, token.loc);
                    this.#attachInnerComments(chunk, comments.inner);
                    chunks.push(chunk);
                    break;
                }
                default:
                    return this.#error(
                        token,
                        `Unexpected ${describeToken(token)} in string`,
                        createBadExpression,
                        stringStop,
                    );
            }
        }
    }

    /** @returns {VariablePathNode | BadExpression} */
    #parseVariable() {
        const token = this.#peek();

        if (token.type !== TokenTypes.MutableVar && token.type !== TokenTypes.ConstantVar) {
            return this.#error(
                token,
                `Expected a variable but found ${describeToken(token)}`,
                createBadExpression,
            );
        }

        this.#advance();

        /** @type {KeyComponent[]} */
        const segments = [
            createVariableKeyComponent(
                token.literal,
                token.type === TokenTypes.ConstantVar,
                token.loc,
            ),
        ];

        while (true) {
            const next = this.#peek();
            const previous = this.#lastToken;

            if (next.type === TokenTypes.Dot) {
                if (previous !== null && !isAdjacent(previous, next)) {
                    segments.push(
                        this.#error(
                            next,
                            "Expected `.` immediately after key",
                            createBadExpression,
                        ),
                    );
                    break;
                }

                this.#advance();

                const afterDot = this.#peek();
                if (!isAdjacent(next, afterDot)) {
                    segments.push(
                        this.#error(
                            afterDot,
                            "Expected a key immediately after `.`",
                            createBadExpression,
                        ),
                    );
                    break;
                }

                segments.push(this.#parseKeyComponent(true));
                continue;
            }

            if (next.type === TokenTypes.LeftSquareBracket) {
                if (previous !== null && !isAdjacent(previous, next)) {
                    segments.push(
                        this.#error(
                            next,
                            "Expected `[` immediately after key",
                            createBadExpression,
                        ),
                    );
                    break;
                }

                segments.push(this.#parseKeyComponent());
                continue;
            }

            break;
        }

        return createVariablePathNode(segments, token.loc);
    }

    /** @returns {ModifierNode | BadExpression} */
    #parseModifier() {
        const name = this.#peek();

        if (name.type !== TokenTypes.Identifier) {
            return this.#error(
                name,
                `Expected a modifier name but found ${describeToken(name)}`,
                createBadExpression,
                MODIFIER_STOP,
            );
        }

        this.#advance();

        const open = this.#peek();
        if (open.type !== TokenTypes.LeftParen || !isAdjacent(name, open)) {
            return this.#error(
                open,
                "Expected `(` immediately after modifier name",
                createBadExpression,
                MODIFIER_STOP,
            );
        }

        this.#advance();
        /** @type {Expression[]} */
        const args = [];
        const comments = this.#createCommentState();
        /** @type {Expression | null} */
        let previous = null;

        while (true) {
            this.#skipTrivia(comments, previous);

            if (this.#peek().type === TokenTypes.RightParen) {
                this.#flushPendingComments(comments);
                break;
            }

            const arg = this.#parseArgument(MODIFIER_STOP);
            this.#attachLeadingComments(arg, comments);
            args.push(arg);
            previous = arg;

            this.#skipTrivia(comments, previous);

            const token = this.#peek();

            if (token.type === TokenTypes.Comma) {
                this.#flushPendingComments(comments);
                this.#advance();
                previous = null;
                continue;
            }

            if (token.type === TokenTypes.RightParen) {
                this.#flushPendingComments(comments);
                break;
            }

            this.#flushPendingComments(comments);

            if (token.type === TokenTypes.EOF) {
                const bad = this.#error(
                    token,
                    "Expected `)` to close the modifier arguments",
                    createBadExpression,
                    MODIFIER_STOP,
                );
                this.#attachTrailingComments(bad, comments.inner);
                return bad;
            }

            const bad = this.#error(
                token,
                `Expected \`,\` or \`)\` but found ${describeToken(token)}`,
                createBadExpression,
                MODIFIER_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            return bad;
        }

        const close = this.#peek();
        if (close.type !== TokenTypes.RightParen) {
            this.#flushPendingComments(comments);
            const bad = this.#error(
                close,
                "Expected `)` to close the modifier arguments",
                createBadExpression,
                MODIFIER_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            return bad;
        }

        this.#advance();
        const modifier = createModifierNode(name.literal, args, name.loc);
        this.#attachInnerComments(modifier, comments.inner);
        return modifier;
    }

    /**
     * @param {ReadonlySet<TokenType>} stopAt
     * @returns {Expression}
     */
    #parseArgument(stopAt) {
        if (this.#peek().type === TokenTypes.Spread) {
            return this.#parseSpread(stopAt, createBadExpression);
        }

        return this.#parseValue(stopAt);
    }

    /** @returns {ResolverNode | BadExpression} */
    #parseResolver() {
        const open = this.#peek();

        if (open.type !== TokenTypes.LeftParen) {
            return this.#error(open, "Expected `(`", createBadExpression, RESOLVER_STOP);
        }

        this.#advance();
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
            const resolverBranch = this.#parseResolverBranch();
            this.#attachLeadingComments(resolverBranch, comments);
            branches.push(resolverBranch);
            previous = resolverBranch;

            this.#skipTrivia(comments, previous);

            if (this.#peek().type !== TokenTypes.Pipe) {
                break;
            }

            this.#flushPendingComments(comments);
            this.#advance();
            previous = null;
            this.#skipTrivia(comments, previous);
        }

        this.#flushPendingComments(comments);

        const close = this.#peek();
        if (close.type !== TokenTypes.RightParen) {
            const bad = this.#error(
                close,
                "Expected `)` to close the resolver",
                createBadExpression,
                RESOLVER_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            return bad;
        }

        this.#advance();
        const resolver = createResolverNode(branches, open.loc);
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
        const loc = firstToken.loc;
        const first = this.#parseValue(RESOLVER_STOP);
        const beforeArrow = this.#createCommentState();
        this.#skipTrivia(beforeArrow, first);

        if (this.#peek().type !== TokenTypes.Arrow) {
            this.#flushPendingComments(beforeArrow);
            const branch = createResolverBranchNode(first, loc);
            this.#attachInnerComments(branch, beforeArrow.inner);
            return branch;
        }

        this.#flushPendingComments(beforeArrow);

        let condition = first;
        if (!this.#isResolverCondition(first)) {
            if (!this.#recover) {
                this.#error(
                    firstToken,
                    "Resolver conditions must be a boolean or dynamic value",
                    createBadExpression,
                    RESOLVER_STOP,
                );
            }

            const badCondition = createBadExpression(first.loc);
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

        const branch = createResolverBranchNode(value, loc, condition);
        this.#attachInnerComments(branch, [...beforeArrow.inner, ...beforeValue.inner]);
        return branch;
    }

    /** @returns {ArrayLiteralNode | BadExpression} */
    #parseArray() {
        const open = this.#peek();

        if (open.type !== TokenTypes.LeftSquareBracket) {
            return this.#error(open, "Expected `[`", createBadExpression, ARRAY_STOP);
        }

        this.#advance();
        /** @type {Expression[]} */
        const values = [];
        const comments = this.#createCommentState();
        /** @type {Expression | null} */
        let previous = null;

        while (true) {
            this.#skipTrivia(comments, previous);

            const token = this.#peek();

            if (token.type === TokenTypes.RightSquareBracket) {
                this.#flushPendingComments(comments);
                break;
            }

            if (token.type === TokenTypes.EOF) {
                this.#flushPendingComments(comments);
                const bad = this.#error(
                    token,
                    "Unexpected end of input while parsing an array",
                    createBadExpression,
                    ARRAY_STOP,
                );
                this.#attachTrailingComments(bad, comments.inner);
                return bad;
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
                break;
            }

            this.#flushPendingComments(comments);

            if (next.type === TokenTypes.EOF) {
                const bad = this.#error(
                    next,
                    "Expected `]` to close the array",
                    createBadExpression,
                    ARRAY_STOP,
                );
                this.#attachTrailingComments(bad, comments.inner);
                return bad;
            }

            const bad = this.#error(
                next,
                `Expected \`,\` or \`]\` but found ${describeToken(next)}`,
                createBadExpression,
                ARRAY_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            return bad;
        }

        const close = this.#peek();
        if (close.type !== TokenTypes.RightSquareBracket) {
            const bad = this.#error(
                close,
                "Expected `]` to close the array",
                createBadExpression,
                ARRAY_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            return bad;
        }

        this.#advance();
        const array = createArrayLiteralNode(values, open.loc);
        this.#attachInnerComments(array, comments.inner);
        return array;
    }

    /** @returns {BlockLiteralNode | BadExpression} */
    #parseBlock() {
        const open = this.#peek();

        if (open.type !== TokenTypes.LeftCurlyBrace) {
            return this.#error(open, "Expected `{`", createBadExpression);
        }

        this.#advance();
        const { body, innerComments } = this.#parseBlockBody(TokenTypes.RightCurlyBrace);
        const close = this.#peek();

        if (close.type !== TokenTypes.RightCurlyBrace) {
            const bad = this.#error(close, "Expected `}` to close the block", createBadExpression);
            this.#attachTrailingComments(bad, innerComments);
            return bad;
        }

        this.#advance();
        const block = createBlockLiteralNode(body, open.loc);
        this.#attachInnerComments(block, innerComments);
        return block;
    }

    /**
     * @template {BadExpression | BadStatement} T
     * @param {ReadonlySet<TokenType>} stopAt
     * @param {(loc: SourceLocation) => T} createNode
     * @returns {SpreadNode | T}
     */
    #parseSpread(stopAt, createNode) {
        const token = this.#peek();

        if (token.type !== TokenTypes.Spread) {
            return this.#error(
                token,
                `Expected \`...\` but found ${describeToken(token)}`,
                createNode,
                stopAt,
            );
        }

        this.#advance();

        const source = this.#peek();

        if (!isAdjacent(token, source)) {
            return this.#error(
                source,
                "Expected a spread source immediately after `...`",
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
                return createSpreadNode(this.#parseValue(stopAt), token.loc);
            default:
                return this.#error(
                    source,
                    `Expected a spread source but found ${describeToken(source)}`,
                    createNode,
                    stopAt,
                );
        }
    }

    /**
     * @template {BadExpression | BadStatement} T
     * @param {(loc: SourceLocation) => T} createNode
     * @returns {DirectiveNode | T}
     */
    #parseDirective(createNode) {
        const token = this.#peek();

        if (token.type !== TokenTypes.Directive) {
            return this.#error(
                token,
                `Expected a directive but found ${describeToken(token)}`,
                createNode,
            );
        }

        this.#advance();

        /** @type {(IdentifierNode | Expression)[]} */
        const args = [];

        while (true) {
            const arg = this.#peek();

            if (!isDirectiveArgStart(arg.type)) {
                return createDirectiveNode(token.literal, args, token.loc);
            }

            const previous = this.#lastToken;
            if (previous === null || !hasWhitespaceBetween(previous, arg)) {
                return this.#error(
                    arg,
                    "Expected whitespace before directive argument",
                    createNode,
                );
            }

            switch (arg.type) {
                case TokenTypes.Directive:
                    args.push(this.#parseDirective(createBadExpression));
                    continue;
                case TokenTypes.Identifier: {
                    const next = this.#peek(1);

                    if (next.type === TokenTypes.LeftParen && isAdjacent(arg, next)) {
                        args.push(this.#parseModifier());
                    } else {
                        this.#advance();
                        args.push(createIdentifierNode(arg.literal, arg.loc));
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
                    return createDirectiveNode(token.literal, args, token.loc);
            }
        }
    }

    /**
     * @param {Token[]} tokens
     * @param {ParserOpts} [opts]
     */
    reset(tokens, opts) {
        this.#tokens = tokens;
        this.#recover = (structuredClone(opts) ?? defaultParserOptions).recover ?? false;
        this.#pos = 0;
        this.#lastToken = null;
    }

    /** @returns {DocumentNode} */
    parseDocument() {
        const { body, innerComments } = this.#parseBlockBody(TokenTypes.EOF);
        const document = createDocumentNode(body, { offset: 0, row: 1, col: 0 });

        if (innerComments.length > 0) {
            document.comments = innerComments;
        }

        return document;
    }
}

/**
 * @param {string} input
 * @param {ParserOpts} [opts]
 * @returns {DocumentNode}
 */
export function parse(input, opts) {
    const tokens = new Lexer(input).tokenize();
    return new Parser(tokens, opts).parseDocument();
}

/**
 * @param {Token} left
 * @param {Token} right
 * @returns {boolean}
 */
function isAdjacent(left, right) {
    return left.loc.offset + left.literal.length === right.loc.offset;
}

/**
 * @param {Token} left
 * @param {Token} right
 * @returns {boolean}
 */
function hasWhitespaceBetween(left, right) {
    return right.loc.offset > left.loc.offset + left.literal.length;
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
 * @returns {number}
 */
function parseNumericLiteral(raw) {
    return Number(raw.replaceAll("_", ""));
}

/**
 * @param {string} raw
 * @returns {string}
 */
function decodeEscapeSequence(raw) {
    switch (raw.codePointAt(1)) {
        case Char.DQuote:
            return '"';
        case Char.Dollar:
            return "$";
        case Char.Backslash:
            return "\\";
        case Char.LowercaseB:
            return "\b";
        case Char.LowercaseF:
            return "\f";
        case Char.LowercaseN:
            return "\n";
        case Char.LowercaseR:
            return "\r";
        case Char.LowercaseT:
            return "\t";
        case Char.LowercaseU: {
            const codePoint = readHexCodePoint(raw, 2, 4);

            if (codePoint === -1 || !isUnicodeScalar(codePoint)) {
                break;
            }

            return String.fromCodePoint(codePoint);
        }
        case Char.UppercaseU: {
            const codePoint = readHexCodePoint(raw, 2, 8);

            if (codePoint === -1 || !isUnicodeScalar(codePoint)) {
                break;
            }

            return String.fromCodePoint(codePoint);
        }
        default:
            break;
    }

    throw new Error(`Invalid escape sequence \`${raw}\``);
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

/**
 * @param {Token} token
 * @returns {string}
 */
function describeToken(token) {
    if (token.type === TokenTypes.EOF) {
        return "end of input";
    }

    return `${token.type} \`${token.literal}\``;
}
