/*
 * Nodes are written as object literals. Keep their properties in the order they have here, with
 * `start` after them, so that V8 gives every node of a type the same shape.
 */

export type DocumentNode = NodeRange & {
    type: "doc";
    body: Statement[];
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

export type Node = Statement | Expression | WordNode;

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

export type StringChunk = TextChunk | EmbeddedValueChunk | EscapeSequenceChunk | BadExpression;

export type AssignmentOperator = "=" | "?=";

export type KeyValueNode = NodeRange & {
    type: "keyValue";
    path: KeyPathNode;
    /** The written operator, or `null` when there is none for a standalone key (`a`). */
    op: AssignmentOperator | null;
    /** The assigned value. `null` only for a standalone key (`a`), which means `true`. */
    value: Expression | null;
};

export type DirectiveNode = NodeRange & {
    type: "directive";
    name: string;
    args: (WordNode | Expression)[];
};

export type SpreadNode = NodeRange & {
    type: "spread";
    source: Expression;
};

export type KeyPathNode = NodeRange & {
    type: "keyPath";
    segments: KeyComponent[];
};

export type BlockLiteralNode = NodeRange & {
    type: "block";
    body: Statement[];
};

export type ArrayLiteralNode = NodeRange & {
    type: "array";
    values: (Expression | SpreadNode)[];
};

export type IntLiteralNode = NodeRange & {
    type: "int";
    /** A `bigint` if a `number` cannot hold it exactly. */
    value: number | bigint;
};

export type FloatLiteralNode = NodeRange & {
    type: "float";
    value: number;
};

export type BooleanLiteralNode = NodeRange & {
    type: "boolean";
    value: boolean;
};

export type NullLiteralNode = NodeRange & {
    type: "null";
};

export type WordNode = NodeRange & {
    type: "word";
    /** The text exactly as written. */
    text: string;
    /**
     * The value when all of the text is a valid number, boolean, or null. `null` otherwise,
     * including a number that is out of range.
     */
    value: IntLiteralNode | FloatLiteralNode | BooleanLiteralNode | NullLiteralNode | null;
};

export type StringLiteralNode = NodeRange & {
    type: "string";
    chunks: StringChunk[];
    isMulti: boolean;
    isRaw: boolean;
};

export type TextChunk = NodeRange & {
    type: "textChunk";
    text: string;
};

export type EmbeddedValueChunk = NodeRange & {
    type: "embeddedValueChunk";
    value: Expression;
};

export type EscapeSequenceChunk = NodeRange & {
    type: "escapeSequenceChunk";
    value: string;
};

export type VariablePathNode = NodeRange & {
    type: "variable";
    segments: KeyComponent[];
};

export type ModifierNode = NodeRange & {
    type: "modifier";
    name: string;
    args: (Expression | SpreadNode)[];
};

export type ResolverNode = NodeRange & {
    type: "resolver";
    branches: ResolverBranchNode[];
};

export type ResolverBranchNode = NodeRange & {
    type: "resolverBranch";
    condition?: Expression;
    value: Expression;
};

export type IdentifierNode = NodeRange & {
    type: "identifier";
    name: string;
};

export type VariableKeyComponent = NodeRange & {
    type: "variableKey";
    name: string;
};

export type IndexKeyComponent = NodeRange & {
    type: "indexKey";
    index: number;
};

export type BadStatement = NodeRange & {
    type: "badStatement";
};

export type BadExpression = NodeRange & {
    type: "badExpression";
};
