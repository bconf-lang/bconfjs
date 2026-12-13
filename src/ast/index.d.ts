import type {
    ArrayLiteralNode,
    BadExpression,
    BadStatement,
    BlockLiteralNode,
    BooleanLiteralNode,
    CommentNode,
    DirectiveNode,
    DocumentNode,
    EmbeddedValueChunk,
    EscapeSequenceChunk,
    Expression,
    FloatLiteralNode,
    IdentifierNode,
    IndexKeyComponent,
    IntLiteralNode,
    KeyComponent,
    KeyPathNode,
    KeyValueNode,
    ModifierNode,
    NullLiteralNode,
    ResolverBranchNode,
    ResolverNode,
    SpreadNode,
    Statement,
    StringChunk,
    StringLiteralNode,
    TextChunk,
    VariableKeyComponent,
    VariablePathNode,
} from "./types.d.ts";

export type * from "./types.d.ts";

export declare function createDocumentNode(
    body: Statement[],
    source: string,
    start: number,
    end?: number,
): DocumentNode;

export declare function createCommentNode(text: string, start: number, end?: number): CommentNode;

export declare function createKeyValueNode(
    path: KeyPathNode,
    op: KeyValueNode["op"],
    value: KeyValueNode["value"],
    start: number,
    end?: number,
): KeyValueNode;

export declare function createDirectiveNode(
    name: string,
    args: DirectiveNode["args"],
    start: number,
    end?: number,
): DirectiveNode;

export declare function createSpreadNode(
    source: Expression,
    start: number,
    end?: number,
): SpreadNode;

export declare function createKeyPathNode(
    segments: KeyComponent[],
    start: number,
    end?: number,
): KeyPathNode;

export declare function createBlockLiteralNode(
    body: Statement[],
    start: number,
    end?: number,
): BlockLiteralNode;

export declare function createArrayLiteralNode(
    values: ArrayLiteralNode["values"],
    start: number,
    end?: number,
): ArrayLiteralNode;

export declare function createIntLiteralNode(
    value: number,
    start: number,
    end?: number,
): IntLiteralNode;

export declare function createFloatLiteralNode(
    value: number,
    start: number,
    end?: number,
): FloatLiteralNode;

export declare function createBooleanLiteralNode(
    value: boolean,
    start: number,
    end?: number,
): BooleanLiteralNode;

export declare function createNullLiteralNode(start: number, end?: number): NullLiteralNode;

export declare function createStringLiteralNode(
    chunks: StringChunk[],
    isMulti: boolean,
    start: number,
    end?: number,
): StringLiteralNode;

export declare function createTextChunk(text: string, start: number, end?: number): TextChunk;

export declare function createEmbeddedValueChunk(
    value: Expression,
    start: number,
    end?: number,
): EmbeddedValueChunk;

export declare function createEscapeSequenceChunk(
    value: string,
    start: number,
    end?: number,
): EscapeSequenceChunk;

export declare function createVariablePathNode(
    segments: KeyComponent[],
    start: number,
    end?: number,
): VariablePathNode;

export declare function createModifierNode(
    name: string,
    args: ModifierNode["args"],
    start: number,
    end?: number,
): ModifierNode;

export declare function createResolverNode(
    branches: ResolverBranchNode[],
    start: number,
    end?: number,
): ResolverNode;

export declare function createResolverBranchNode(
    value: ResolverBranchNode["value"],
    condition: ResolverBranchNode["condition"] | undefined,
    start: number,
    end?: number,
): ResolverBranchNode;

export declare function createIdentifierNode(
    name: string,
    start: number,
    end?: number,
): IdentifierNode;

export declare function createVariableKeyComponent(
    name: string,
    isConstant: boolean,
    start: number,
    end?: number,
): VariableKeyComponent;

export declare function createIndexKeyComponent(
    index: number,
    start: number,
    end?: number,
): IndexKeyComponent;

export declare function createBadStatement(start: number, end?: number): BadStatement;

export declare function createBadExpression(start: number, end?: number): BadExpression;
