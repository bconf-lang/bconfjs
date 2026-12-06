/**
 * @import {
 *   ArrayLiteralNode,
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
 * @import {ErrorCodeValue} from "../diagnostics/constants.js"
 * @import {
 *   Diagnostic,
 *   ErrorParams,
 *   ParseResult,
 *   RelatedInformation,
 *   SourceLocation
 * } from "../diagnostics/diagnostics.d.ts"
 * @import {
 *   Token,
 *   TokenType
 * } from "../lexer/index.d.ts"
 * @import {ParserOpts} from "../types/options.js"
 */

import { ErrorCode, ParseError } from "../diagnostics/index.js";
import { Char, Lexer, TokenTypes } from "../lexer/lexer.js";
import { parseNumericLiteral, VALID_NUMBER_REGEX } from "../utils.js";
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

/** @type {ParserOpts} */
const defaultParserOptions = {};

/** @type {Token} */
const SYNTHETIC_EOF = {
    type: TokenTypes.EOF,
    literal: "",
    loc: { offset: 0, row: 1, col: 1 },
};

const DEFAULT_MAX_DIAGNOSTICS = 100;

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
const EMBEDDED_STOP = new Set([TokenTypes.RightCurlyBrace]);

export class Parser {
    /** @type {Token[]} */ #tokens;
    /** @type {boolean} */ #recover;
    /** @type {string | undefined} */ #filename;
    /** @type {number} */ #maxDiagnostics;
    /** @type {Diagnostic[]} */ #diagnostics = [];
    /** @type {Set<string>} */ #seenDiagnostics = new Set();
    /** @type {boolean} */ #diagsTruncated = false;
    /** @type {boolean} */ #limitDiagnosticReported = false;
    /** @type {number} */ #pos = 0;
    /** @type {Token | null} */ #lastToken = null;

    /**
     * @param {Token[]} tokens
     * @param {ParserOpts} [opts]
     */
    constructor(tokens, opts) {
        const options = { ...defaultParserOptions, ...structuredClone(opts) };
        this.#tokens = tokens;
        this.#recover = options.recover ?? false;
        this.#filename = options.filename;
        this.#maxDiagnostics = options.maxDiagnostics ?? DEFAULT_MAX_DIAGNOSTICS;
    }

    /** @returns {Diagnostic[]} */
    get diagnostics() {
        return [...this.#diagnostics];
    }

    /** @returns {boolean} */
    get diagsTruncated() {
        return this.#diagsTruncated;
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
                this.#raise(token, ErrorCode.PARSE_UNEXPECTED_CHARACTER, {
                    literal: token.literal,
                    context: "in a comment",
                });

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
     * @param {Node | ResolverBranchNode | IndexKeyComponent | null} previous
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

            if (this.#recover && token.type === TokenTypes.Illegal) {
                this.#raise(token, ErrorCode.PARSE_UNEXPECTED_CHARACTER, {
                    literal: token.literal,
                    context: "in source",
                });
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
     * Builds an error at `token`, throws it in fail-fast mode, or records it as a diagnostic in
     * recovery mode.
     *
     * @param {Token} token
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} [params]
     * @param {{
     *     hint?: string;
     *     related?: RelatedInformation[];
     *     severity?: "error" | "warning";
     * }} [opts]
     * @returns {ParseError}
     */
    #raise(token, code, params = {}, opts = {}) {
        const error = new ParseError(code, params, {
            loc: token.loc,
            length: token.literal.length,
            filename: this.#filename,
            ...opts,
        });

        if (!this.#recover) {
            throw error;
        }

        this.#report(error.toDiagnostic());
        return error;
    }

    /** @param {Diagnostic} diagnostic */
    #report(diagnostic) {
        const key = `${diagnostic.loc?.offset ?? -1}:${diagnostic.code}`;
        if (this.#seenDiagnostics.has(key)) {
            return;
        }

        this.#seenDiagnostics.add(key);

        if (this.#diagnostics.length >= this.#maxDiagnostics) {
            this.#diagsTruncated = true;

            if (!this.#limitDiagnosticReported) {
                this.#limitDiagnosticReported = true;
                const limit = new ParseError(
                    ErrorCode.PARSE_DIAGNOSTIC_LIMIT,
                    {},
                    {
                        loc: diagnostic.loc,
                        filename: this.#filename,
                    },
                );
                this.#diagnostics.push(limit.toDiagnostic());
            }

            return;
        }

        this.#diagnostics.push(diagnostic);
    }

    /**
     * @template {BadExpression | BadStatement} T
     * @param {Token} token
     * @param {ErrorCodeValue} code
     * @param {ErrorParams} params
     * @param {(loc: SourceLocation) => T} createNode
     * @param {ReadonlySet<TokenType>} [stopAt]
     * @param {{ hint?: string; related?: RelatedInformation[] }} [opts]
     * @returns {T}
     */
    #errorAt(token, code, params, createNode, stopAt = STATEMENT_STOP, opts = {}) {
        this.#raise(token, code, params, opts);
        const badNode = createNode(token.loc);
        this.#synchronize(stopAt, badNode);
        return badNode;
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

            this.#errorAt(
                terminator,
                ErrorCode.PARSE_EXPECTED_STATEMENT_TERMINATOR,
                { found: terminator },
                createBadStatement,
            );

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
                    return this.#errorAt(
                        token,
                        ErrorCode.PARSE_UNEXPECTED_CHARACTER,
                        { literal: token.literal, context: "in source" },
                        createBadStatement,
                    );
                }

                return this.#errorAt(
                    token,
                    ErrorCode.PARSE_EXPECTED_STATEMENT,
                    { found: token },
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
                        this.#errorAt(
                            token,
                            ErrorCode.PARSE_EXPECTED_DOT_AFTER_KEY,
                            {},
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
                            ErrorCode.PARSE_EXPECTED_KEY_AFTER_DOT,
                            { found: next, immediate: true },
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
                        this.#errorAt(
                            token,
                            ErrorCode.PARSE_EXPECTED_BRACKET_AFTER_KEY,
                            {},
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
                    return this.#errorAt(
                        token,
                        ErrorCode.PARSE_EXPECTED_KEY_AFTER_DOT,
                        { found: token },
                        createBadExpression,
                    );
                }

                return this.#parseIndexComponent();
            case TokenTypes.DoubleQuote: {
                const key = this.#parseString();

                if (key.type === "string" && key.chunks.length === 0) {
                    this.#raise(token, ErrorCode.PARSE_EMPTY_QUOTED_KEY);
                    return createBadExpression(token.loc);
                }

                return key;
            }
            default:
                return this.#errorAt(
                    token,
                    afterDot
                        ? ErrorCode.PARSE_EXPECTED_KEY_AFTER_DOT
                        : ErrorCode.PARSE_EXPECTED_KEY_COMPONENT,
                    { found: token },
                    createBadExpression,
                );
        }
    }

    /** @returns {KeyComponent} */
    #parseIndexComponent() {
        const open = this.#peek();

        if (open.type !== TokenTypes.LeftSquareBracket) {
            return this.#errorAt(
                open,
                ErrorCode.PARSE_EXPECTED_INDEX_OPEN_BRACKET,
                { found: open },
                createBadExpression,
                INDEX_STOP,
            );
        }

        this.#advance();
        const comments = this.#createCommentState();
        this.#skipTrivia(comments, null);

        const token = this.#peek();
        if (token.type !== TokenTypes.Integer) {
            this.#flushPendingComments(comments);
            const bad = this.#errorAt(
                token,
                ErrorCode.PARSE_EXPECTED_INTEGER_INDEX,
                { found: token },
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
        const component = createIndexKeyComponent(index, open.loc);
        this.#attachLeadingComments(component, comments);

        this.#skipTrivia(comments, component);

        const close = this.#peek();
        if (close.type !== TokenTypes.RightSquareBracket) {
            this.#flushPendingComments(comments);
            const bad = this.#errorAt(
                close,
                ErrorCode.PARSE_EXPECTED_INDEX_CLOSE_BRACKET,
                { found: close },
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
            return this.#errorAt(
                token,
                ErrorCode.PARSE_EMBEDDED_VALUE_INVALID,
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
                if (token.type === TokenTypes.Illegal) {
                    return this.#errorAt(
                        token,
                        ErrorCode.PARSE_UNEXPECTED_CHARACTER,
                        { literal: token.literal, context: "in source" },
                        createBadExpression,
                        stopAt,
                    );
                }

                return this.#errorAt(
                    token,
                    ErrorCode.PARSE_EXPECTED_VALUE,
                    { found: token },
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

        if (token.type !== TokenTypes.Integer) {
            return this.#errorAt(
                token,
                ErrorCode.PARSE_EXPECTED_NUMBER,
                { found: token },
                createBadExpression,
            );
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
                ErrorCode.PARSE_NUMBER_OUT_OF_RANGE,
                { literal: source },
                createBadExpression,
            );
        }

        return isFloat
            ? createFloatLiteralNode(value, token.loc)
            : createIntLiteralNode(value, token.loc);
    }

    /** @returns {StringLiteralNode | BadExpression} */
    #parseString() {
        const open = this.#peek();

        if (open.type !== TokenTypes.DoubleQuote && open.type !== TokenTypes.TripleQuote) {
            return this.#errorAt(
                open,
                ErrorCode.PARSE_EXPECTED_STRING,
                { found: open },
                createBadExpression,
            );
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
                return this.#errorAt(
                    token,
                    ErrorCode.PARSE_UNTERMINATED_STRING,
                    {},
                    createBadExpression,
                    stringStop,
                    {
                        related: [{ reason: "string opened here", loc: open.loc }],
                    },
                );
            }

            switch (token.type) {
                case TokenTypes.Text:
                    this.#advance();
                    chunks.push(createTextChunk(token.literal.replaceAll("\r\n", "\n"), token.loc));
                    break;
                case TokenTypes.EscapeSequence: {
                    this.#advance();
                    const decoded = decodeEscapeSequence(token.literal);
                    if (!decoded.ok) {
                        const error = new ParseError(
                            ErrorCode.PARSE_INVALID_ESCAPE_SEQUENCE,
                            { literal: token.literal, detail: decoded.error },
                            {
                                loc: token.loc,
                                filename: this.#filename,
                                length: token.literal.length,
                            },
                        );

                        if (!this.#recover) {
                            throw error;
                        }

                        this.#report(error.toDiagnostic());
                        chunks.push(createBadExpression(token.loc));
                        break;
                    }

                    chunks.push(createEscapeSequenceChunk(decoded.value, token.loc));
                    break;
                }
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
                        const bad = this.#errorAt(
                            close,
                            close.type === TokenTypes.EOF
                                ? ErrorCode.PARSE_UNTERMINATED_EMBEDDED_VALUE
                                : ErrorCode.PARSE_EXPECTED_EMBEDDED_CLOSE_BRACE,
                            { found: close },
                            createBadExpression,
                            stringStop,
                            {
                                related: [{ reason: "embedded value opened here", loc: token.loc }],
                            },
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
                    if (token.type === TokenTypes.Illegal) {
                        const error = new ParseError(
                            ErrorCode.PARSE_UNEXPECTED_CHARACTER,
                            { literal: token.literal, context: "in a string" },
                            {
                                loc: token.loc,
                                length: token.literal.length,
                                filename: this.#filename,
                            },
                        );

                        if (!this.#recover) {
                            throw error;
                        }

                        this.#report(error.toDiagnostic());
                        chunks.push(createBadExpression(token.loc));
                        this.#advance();
                        break;
                    }

                    return this.#errorAt(
                        token,
                        ErrorCode.PARSE_UNEXPECTED_TOKEN,
                        { found: token, context: "in a string" },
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
            return this.#errorAt(
                token,
                ErrorCode.PARSE_EXPECTED_VARIABLE,
                { found: token },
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
                        this.#errorAt(
                            next,
                            ErrorCode.PARSE_EXPECTED_DOT_AFTER_KEY,
                            {},
                            createBadExpression,
                        ),
                    );
                    break;
                }

                this.#advance();

                const afterDot = this.#peek();
                if (!isAdjacent(next, afterDot)) {
                    segments.push(
                        this.#errorAt(
                            afterDot,
                            ErrorCode.PARSE_EXPECTED_KEY_AFTER_DOT,
                            { found: afterDot, immediate: true },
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
                        this.#errorAt(
                            next,
                            ErrorCode.PARSE_EXPECTED_BRACKET_AFTER_KEY,
                            {},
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
            return this.#errorAt(
                name,
                ErrorCode.PARSE_EXPECTED_MODIFIER_NAME,
                { found: name },
                createBadExpression,
                MODIFIER_STOP,
            );
        }

        this.#advance();

        const open = this.#peek();
        if (open.type !== TokenTypes.LeftParen || !isAdjacent(name, open)) {
            return this.#errorAt(
                open,
                ErrorCode.PARSE_EXPECTED_MODIFIER_OPEN_PAREN,
                { found: open },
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
                const bad = this.#errorAt(
                    token,
                    ErrorCode.PARSE_UNTERMINATED_MODIFIER,
                    {},
                    createBadExpression,
                    MODIFIER_STOP,
                    {
                        related: [{ reason: "modifier arguments opened here", loc: open.loc }],
                    },
                );
                this.#attachTrailingComments(bad, comments.inner);
                return bad;
            }

            const bad = this.#errorAt(
                token,
                ErrorCode.PARSE_EXPECTED_MODIFIER_SEPARATOR,
                { found: token },
                createBadExpression,
                MODIFIER_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            return bad;
        }

        const close = this.#peek();
        if (close.type !== TokenTypes.RightParen) {
            this.#flushPendingComments(comments);
            const bad = this.#errorAt(
                close,
                ErrorCode.PARSE_EXPECTED_MODIFIER_CLOSE_PAREN,
                { found: close },
                createBadExpression,
                MODIFIER_STOP,
                {
                    related: [{ reason: "modifier arguments opened here", loc: open.loc }],
                },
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
            return this.#errorAt(
                open,
                ErrorCode.PARSE_EXPECTED_RESOLVER_OPEN_PAREN,
                { found: open },
                createBadExpression,
                RESOLVER_STOP,
            );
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
            const bad = this.#errorAt(
                close,
                close.type === TokenTypes.EOF
                    ? ErrorCode.PARSE_UNTERMINATED_RESOLVER
                    : ErrorCode.PARSE_EXPECTED_RESOLVER_CLOSE_PAREN,
                { found: close },
                createBadExpression,
                RESOLVER_STOP,
                {
                    related: [{ reason: "resolver opened here", loc: open.loc }],
                },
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
            this.#raise(firstToken, ErrorCode.PARSE_RESOLVER_CONDITION_TYPE);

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
            return this.#errorAt(
                open,
                ErrorCode.PARSE_EXPECTED_ARRAY_OPEN_BRACKET,
                { found: open },
                createBadExpression,
                ARRAY_STOP,
            );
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
                const bad = this.#errorAt(
                    token,
                    ErrorCode.PARSE_UNTERMINATED_ARRAY,
                    {},
                    createBadExpression,
                    ARRAY_STOP,
                    {
                        related: [{ reason: "array opened here", loc: open.loc }],
                    },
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
                const bad = this.#errorAt(
                    next,
                    ErrorCode.PARSE_UNTERMINATED_ARRAY,
                    {},
                    createBadExpression,
                    ARRAY_STOP,
                    {
                        related: [{ reason: "array opened here", loc: open.loc }],
                    },
                );
                this.#attachTrailingComments(bad, comments.inner);
                return bad;
            }

            const bad = this.#errorAt(
                next,
                ErrorCode.PARSE_EXPECTED_ARRAY_SEPARATOR,
                { found: next },
                createBadExpression,
                ARRAY_STOP,
            );
            this.#attachTrailingComments(bad, comments.inner);
            return bad;
        }

        const close = this.#peek();
        if (close.type !== TokenTypes.RightSquareBracket) {
            const bad = this.#errorAt(
                close,
                ErrorCode.PARSE_EXPECTED_ARRAY_CLOSE_BRACKET,
                { found: close },
                createBadExpression,
                ARRAY_STOP,
                {
                    related: [{ reason: "array opened here", loc: open.loc }],
                },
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
            return this.#errorAt(
                open,
                ErrorCode.PARSE_EXPECTED_BLOCK_OPEN_BRACE,
                { found: open },
                createBadExpression,
            );
        }

        this.#advance();
        const { body, innerComments, unterminated } = this.#parseBlockBody(
            TokenTypes.RightCurlyBrace,
        );
        const close = this.#peek();

        if (unterminated || close.type !== TokenTypes.RightCurlyBrace) {
            const bad = this.#errorAt(
                close,
                unterminated
                    ? ErrorCode.PARSE_UNTERMINATED_BLOCK
                    : ErrorCode.PARSE_EXPECTED_BLOCK_CLOSE_BRACE,
                { found: close },
                createBadExpression,
                STATEMENT_STOP,
                {
                    related: [{ reason: "block opened here", loc: open.loc }],
                },
            );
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
            return this.#errorAt(
                token,
                ErrorCode.PARSE_EXPECTED_SPREAD,
                { found: token },
                createNode,
                stopAt,
            );
        }

        this.#advance();

        const source = this.#peek();

        if (!isAdjacent(token, source)) {
            return this.#errorAt(
                source,
                ErrorCode.PARSE_EXPECTED_SPREAD_SOURCE,
                { found: source, immediate: true },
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
                return this.#errorAt(
                    source,
                    ErrorCode.PARSE_EXPECTED_SPREAD_SOURCE,
                    { found: source },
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
            return this.#errorAt(
                token,
                ErrorCode.PARSE_EXPECTED_DIRECTIVE,
                { found: token },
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
                return this.#errorAt(
                    arg,
                    ErrorCode.PARSE_EXPECTED_DIRECTIVE_ARG_WHITESPACE,
                    {},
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
        const options = { ...defaultParserOptions, ...structuredClone(opts) };
        this.#tokens = tokens;
        this.#recover = options.recover ?? false;
        this.#filename = options.filename;
        this.#maxDiagnostics = options.maxDiagnostics ?? DEFAULT_MAX_DIAGNOSTICS;
        this.#diagnostics.length = 0;
        this.#seenDiagnostics.clear();
        this.#diagsTruncated = false;
        this.#limitDiagnosticReported = false;
        this.#pos = 0;
        this.#lastToken = null;
    }

    /** @returns {DocumentNode} */
    parseDocument() {
        const { body, innerComments } = this.#parseBlockBody(TokenTypes.EOF);
        const document = createDocumentNode(body, { offset: 0, row: 1, col: 1 });

        if (innerComments.length > 0) {
            document.comments = innerComments;
        }

        return document;
    }
}

/**
 * @param {string} input
 * @param {ParserOpts} [opts]
 * @returns {ParseResult}
 */
export function parse(input, opts) {
    const lexer = new Lexer(input, { ...opts, throwOnIllegal: opts?.recover !== true });
    const tokens = lexer.tokenize();
    const parser = new Parser(tokens, opts);
    const document = parser.parseDocument();

    // Illegal characters are reported by the lexer with a specific code. The parser also reports
    // them as generic unexpected characters, so drop those duplicates.
    const lexicalOffsets = new Set(lexer.diagnostics.map((diagnostic) => diagnostic.loc?.offset));
    const parserDiagnostics = parser.diagnostics.filter(
        (diagnostic) =>
            diagnostic.code !== ErrorCode.PARSE_UNEXPECTED_CHARACTER ||
            !lexicalOffsets.has(diagnostic.loc?.offset),
    );
    const diagnostics = [...lexer.diagnostics, ...parserDiagnostics];
    diagnostics.sort((left, right) => (left.loc?.offset ?? -1) - (right.loc?.offset ?? -1));

    return { document, diagnostics, diagsTruncated: parser.diagsTruncated };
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
