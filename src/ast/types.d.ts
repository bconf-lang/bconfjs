import type { SourceLocation } from "../diagnostics/index.d.ts";

export type DocumentNode = {
    type: "doc";
    body: Statement[];
    comments?: CommentNode[];
    loc: SourceLocation;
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
    | SpreadNode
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

export type CommentNode = {
    type: "comment";
    text: string;
    /** Whether the comment contained characters that are not allowed in comments. */
    invalid?: boolean;
    loc: SourceLocation;
};

export type AssignmentOperator = "=" | "?=" | "<<";

export type KeyValueNode = {
    type: "keyValue";
    path: KeyPathNode;
    op: AssignmentOperator;
    value: Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type DirectiveNode = {
    type: "directive";
    name: string;
    args: (IdentifierNode | Expression)[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type SpreadNode = {
    type: "spread";
    source: Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type KeyPathNode = {
    type: "keyPath";
    segments: KeyComponent[];
    loc: SourceLocation;
};

export type BlockLiteralNode = {
    type: "block";
    body: Statement[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type ArrayLiteralNode = {
    type: "array";
    values: Expression[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type IntLiteralNode = {
    type: "int";
    value: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type FloatLiteralNode = {
    type: "float";
    value: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type BooleanLiteralNode = {
    type: "boolean";
    value: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type NullLiteralNode = {
    type: "null";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type StringLiteralNode = {
    type: "string";
    chunks: StringChunk[];
    isMulti: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type TextChunk = {
    type: "textChunk";
    text: string;
    loc: SourceLocation;
};

export type EmbeddedValueChunk = {
    type: "embeddedValueChunk";
    value: Expression;
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type EscapeSequenceChunk = {
    type: "escapeSequenceChunk";
    value: string;
    loc: SourceLocation;
};

export type VariablePathNode = {
    type: "variable";
    segments: KeyComponent[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type ModifierNode = {
    type: "modifier";
    name: string;
    args: Expression[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type ResolverNode = {
    type: "resolver";
    branches: ResolverBranchNode[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type ResolverBranchNode = {
    type: "resolverBranch";
    condition?: ResolverBranchNode | Expression;
    value: ResolverBranchNode | Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type IdentifierNode = {
    type: "identifier";
    name: string;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type VariableKeyComponent = {
    type: "variableKey";
    name: string;
    isConstant: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type IndexKeyComponent = {
    type: "indexKey";
    index: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type BadStatement = {
    type: "badStatement";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type BadExpression = {
    type: "badExpression";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};
