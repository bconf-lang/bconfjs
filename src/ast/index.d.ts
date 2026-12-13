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
): DocumentNode;

export declare function createCommentNode(text: string, start: number): CommentNode;

export declare function createKeyValueNode(
    path: KeyPathNode,
    op: KeyValueNode["op"],
    value: KeyValueNode["value"],
    start: number,
): KeyValueNode;

export declare function createDirectiveNode(
    name: string,
    args: DirectiveNode["args"],
    start: number,
): DirectiveNode;

export declare function createSpreadNode(source: Expression, start: number): SpreadNode;

export declare function createKeyPathNode(segments: KeyComponent[], start: number): KeyPathNode;

export declare function createBlockLiteralNode(body: Statement[], start: number): BlockLiteralNode;

export declare function createArrayLiteralNode(
    values: ArrayLiteralNode["values"],
    start: number,
): ArrayLiteralNode;

export declare function createIntLiteralNode(value: number, start: number): IntLiteralNode;

export declare function createFloatLiteralNode(value: number, start: number): FloatLiteralNode;

export declare function createBooleanLiteralNode(value: boolean, start: number): BooleanLiteralNode;

export declare function createNullLiteralNode(start: number): NullLiteralNode;

export declare function createStringLiteralNode(
    chunks: StringChunk[],
    isMulti: boolean,
    start: number,
): StringLiteralNode;

export declare function createTextChunk(text: string, start: number): TextChunk;

export declare function createEmbeddedValueChunk(
    value: Expression,
    start: number,
): EmbeddedValueChunk;

export declare function createEscapeSequenceChunk(
    value: string,
    start: number,
): EscapeSequenceChunk;

export declare function createVariablePathNode(
    segments: KeyComponent[],
    start: number,
): VariablePathNode;

export declare function createModifierNode(
    name: string,
    args: ModifierNode["args"],
    start: number,
): ModifierNode;

export declare function createResolverNode(
    branches: ResolverBranchNode[],
    start: number,
): ResolverNode;

export declare function createResolverBranchNode(
    value: ResolverBranchNode["value"],
    condition: ResolverBranchNode["condition"] | undefined,
    start: number,
): ResolverBranchNode;

export declare function createIdentifierNode(name: string, start: number): IdentifierNode;

export declare function createVariableKeyComponent(
    name: string,
    isConstant: boolean,
    start: number,
): VariableKeyComponent;

export declare function createIndexKeyComponent(index: number, start: number): IndexKeyComponent;

export declare function createBadStatement(start: number): BadStatement;

export declare function createBadExpression(start: number): BadExpression;
