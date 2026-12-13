export type DocumentNode = NodeRange & {
    type: "doc";
    body: Statement[];
    comments?: CommentNode[];
    /** The source text the offsets refer to. */
    source: string;
    /** The filename the document was parsed with, when one was given. */
    filename?: string;
};

/**
 * Source offsets of a node.
 *
 * `start` is the 0-based UTF-16 code unit offset of the first character. `end` is the offset just
 * past the last character and is only present on nodes parsed with the `endPositions` parser
 * option.
 */
export type NodeRange = {
    start: number;
    end?: number;
};

export type Node = Statement | Expression;

export type Statement = KeyValueNode | DirectiveNode | SpreadNode | BadStatement;

export type Expression =
    | BlockLiteralNode
    | ArrayLiteralNode
    | IntLiteralNode
    | FloatLiteralNode
    | BooleanLiteralNode
    | NullLiteralNode
    | StringLiteralNode
    | VariablePathNode
    | ModifierNode
    | DirectiveNode
    | ResolverNode
    | BadExpression;

export type KeyComponent =
    | IdentifierNode
    | VariableKeyComponent
    | IndexKeyComponent
    | StringLiteralNode
    | BadExpression;

export type InnerCommentableNode =
    | BlockLiteralNode
    | ArrayLiteralNode
    | ModifierNode
    | ResolverNode
    | ResolverBranchNode
    | IndexKeyComponent
    | EmbeddedValueChunk;

export type StringChunk = TextChunk | EmbeddedValueChunk | EscapeSequenceChunk | BadExpression;

export type CommentNode = NodeRange & {
    type: "comment";
    text: string;
    /** Whether the comment contained characters that are not allowed in comments. */
    invalid?: boolean;
};

export type AssignmentOperator = "=" | "?=" | "<<";

export type KeyValueNode = NodeRange & {
    type: "keyValue";
    path: KeyPathNode;
    /**
     * The written operator, or `null` when there is none: a standalone key (`a`) or block shorthand
     * (`c { }`).
     */
    op: AssignmentOperator | null;
    /** The assigned value. `null` only for a standalone key (`a`), which means `true`. */
    value: Expression | null;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type DirectiveNode = NodeRange & {
    type: "directive";
    name: string;
    args: (IdentifierNode | Expression)[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type SpreadNode = NodeRange & {
    type: "spread";
    source: Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type KeyPathNode = NodeRange & {
    type: "keyPath";
    segments: KeyComponent[];
};

export type BlockLiteralNode = NodeRange & {
    type: "block";
    body: Statement[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
};

export type ArrayLiteralNode = NodeRange & {
    type: "array";
    values: (Expression | SpreadNode)[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
};

export type IntLiteralNode = NodeRange & {
    type: "int";
    value: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type FloatLiteralNode = NodeRange & {
    type: "float";
    value: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type BooleanLiteralNode = NodeRange & {
    type: "boolean";
    value: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type NullLiteralNode = NodeRange & {
    type: "null";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type StringLiteralNode = NodeRange & {
    type: "string";
    chunks: StringChunk[];
    isMulti: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type TextChunk = NodeRange & {
    type: "textChunk";
    text: string;
};

export type EmbeddedValueChunk = NodeRange & {
    type: "embeddedValueChunk";
    value: Expression;
    innerComments?: CommentNode[];
};

export type EscapeSequenceChunk = NodeRange & {
    type: "escapeSequenceChunk";
    value: string;
};

export type VariablePathNode = NodeRange & {
    type: "variable";
    segments: KeyComponent[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type ModifierNode = NodeRange & {
    type: "modifier";
    name: string;
    args: (Expression | SpreadNode)[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
};

export type ResolverNode = NodeRange & {
    type: "resolver";
    branches: ResolverBranchNode[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
};

export type ResolverBranchNode = NodeRange & {
    type: "resolverBranch";
    condition?: Expression;
    value: Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
};

export type IdentifierNode = NodeRange & {
    type: "identifier";
    name: string;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type VariableKeyComponent = NodeRange & {
    type: "variableKey";
    name: string;
    isConstant: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type IndexKeyComponent = NodeRange & {
    type: "indexKey";
    index: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
};

export type BadStatement = NodeRange & {
    type: "badStatement";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};

export type BadExpression = NodeRange & {
    type: "badExpression";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
};
