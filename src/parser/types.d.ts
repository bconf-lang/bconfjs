import type {
    ArrayLiteralNode,
    BlockLiteralNode,
    CommentNode,
    DocumentNode,
    EmbeddedValueChunk,
    IndexKeyComponent,
    KeyComponent,
    KeyPathNode,
    ModifierNode,
    Node,
    ResolverBranchNode,
    ResolverNode,
    StringChunk,
} from "./ast.d.ts";
import type { Diagnostic } from "../diagnostics/index.d.ts";
import type { Token, TokenType } from "../lexer/index.d.ts";

export type ParserOpts = {
    /**
     * Whether or not parsing should continue while parsing a bad document. When true, this will
     * create BadStatement and BadExpression nodes and collect the errors as diagnostics. When
     * false, the parser throws a `BconfError` on the first error.
     *
     * @default false
     */
    recover?: boolean;

    /** Optional filename attached to diagnostics and to the parsed document. */
    filename?: string | URL | undefined;

    /**
     * Whether or not every node should have the offset just past its last character in `end`. This
     * uses more memory, so only turn it on when the full source range of a node is needed.
     *
     * @default false
     */
    endPositions?: boolean;

    /**
     * How many segments a key path can have, and how deep values can nest. A very high limit lets
     * deep input overflow the call stack, which throws a `RangeError` instead of a `BconfError`.
     *
     * @default 256
     */
    maxDepth?: number;

    /**
     * Whether or not nodes and the document should have the comments around them. This uses more
     * memory, so only turn it on for tools that show or keep comments.
     *
     * @default false
     */
    comments?: boolean;
};

export type ParseResult = {
    document: DocumentNode;
    /** The tokens of the source, in order. */
    tokens: Token[];
    /** Lexer diagnostics followed by parser diagnostics. Empty unless `recover` is set. */
    diagnostics: Diagnostic[];
};

/** Something with an opening and a closing token. */
export type Container = {
    /** Used in error messages. */
    name: string;
    /** The token that ends it. */
    close: TokenType;
    /** The closing token in error messages. */
    expected: string;
    /** Tokens that recovery inside the container stops at. */
    stop: ReadonlySet<TokenType>;
};

/** A container with separated items. */
export type List = Container & { separator: TokenType };

/** What comments can be attached to. */
export type Commentable = Node | ResolverBranchNode | IndexKeyComponent;

/** What can have comments inside it that belong to no other node. */
export type InnerCommentableNode =
    | BlockLiteralNode
    | ArrayLiteralNode
    | ModifierNode
    | ResolverNode
    | ResolverBranchNode
    | IndexKeyComponent
    | EmbeddedValueChunk;

/** The `type` of everything the parser creates. */
export type NodeType = (
    | Node
    | KeyComponent
    | StringChunk
    | KeyPathNode
    | ResolverBranchNode
    | CommentNode
    | DocumentNode
)["type"];
