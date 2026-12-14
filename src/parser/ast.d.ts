/*
 * Nodes are written as object literals. Keep their properties in the order they have here, with
 * `start` after them, so that V8 gives every node of a type the same shape.
 */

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

/** The comments around a node. Only present with the `comments` parser option. */
export type Commented = { leadingComments?: CommentNode[]; trailingComments?: CommentNode[] };

/** Comments inside a node that belong to nothing else in it. */
export type InnerCommented = { innerComments?: CommentNode[] };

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

export type StringChunk = TextChunk | EmbeddedValueChunk | EscapeSequenceChunk | BadExpression;

export type CommentNode = NodeRange & {
    type: "comment";
    text: string;
};

export type AssignmentOperator = "=" | "?=" | "<<";

export type KeyValueNode = NodeRange &
    Commented & {
        type: "keyValue";
        path: KeyPathNode;
        /**
         * The written operator, or `null` when there is none: a standalone key (`a`) or block
         * shorthand (`c { }`).
         */
        op: AssignmentOperator | null;
        /** The assigned value. `null` only for a standalone key (`a`), which means `true`. */
        value: Expression | null;
    };

export type DirectiveNode = NodeRange &
    Commented & {
        type: "directive";
        name: string;
        args: (IdentifierNode | Expression)[];
    };

export type SpreadNode = NodeRange &
    Commented & {
        type: "spread";
        source: Expression;
    };

export type KeyPathNode = NodeRange & {
    type: "keyPath";
    segments: KeyComponent[];
};

export type BlockLiteralNode = NodeRange &
    Commented &
    InnerCommented & {
        type: "block";
        body: Statement[];
    };

export type ArrayLiteralNode = NodeRange &
    Commented &
    InnerCommented & {
        type: "array";
        values: (Expression | SpreadNode)[];
    };

export type IntLiteralNode = NodeRange &
    Commented & {
        type: "int";
        value: number;
    };

export type FloatLiteralNode = NodeRange &
    Commented & {
        type: "float";
        value: number;
    };

export type BooleanLiteralNode = NodeRange &
    Commented & {
        type: "boolean";
        value: boolean;
    };

export type NullLiteralNode = NodeRange &
    Commented & {
        type: "null";
    };

export type StringLiteralNode = NodeRange &
    Commented & {
        type: "string";
        chunks: StringChunk[];
        isMulti: boolean;
    };

export type TextChunk = NodeRange & {
    type: "textChunk";
    text: string;
};

export type EmbeddedValueChunk = NodeRange &
    InnerCommented & {
        type: "embeddedValueChunk";
        value: Expression;
    };

export type EscapeSequenceChunk = NodeRange & {
    type: "escapeSequenceChunk";
    value: string;
};

export type VariablePathNode = NodeRange &
    Commented & {
        type: "variable";
        segments: KeyComponent[];
    };

export type ModifierNode = NodeRange &
    Commented &
    InnerCommented & {
        type: "modifier";
        name: string;
        args: (Expression | SpreadNode)[];
    };

export type ResolverNode = NodeRange &
    Commented &
    InnerCommented & {
        type: "resolver";
        branches: ResolverBranchNode[];
    };

export type ResolverBranchNode = NodeRange &
    Commented &
    InnerCommented & {
        type: "resolverBranch";
        condition?: Expression;
        value: Expression;
    };

export type IdentifierNode = NodeRange &
    Commented & {
        type: "identifier";
        name: string;
    };

export type VariableKeyComponent = NodeRange &
    Commented & {
        type: "variableKey";
        name: string;
    };

export type IndexKeyComponent = NodeRange &
    Commented &
    InnerCommented & {
        type: "indexKey";
        index: number;
    };

export type BadStatement = NodeRange &
    Commented & {
        type: "badStatement";
    };

export type BadExpression = NodeRange &
    Commented & {
        type: "badExpression";
    };
