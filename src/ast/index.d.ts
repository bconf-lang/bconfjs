import type { SourceLocation } from "../diagnostics/index.d.ts";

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

export declare function createDocumentNode(body: Statement[], loc: SourceLocation): DocumentNode;

export declare function createCommentNode(text: string, loc: SourceLocation): CommentNode;

export declare function createKeyValueNode(
    path: KeyPathNode,
    op: KeyValueNode["op"],
    value: Expression,
    loc: SourceLocation,
): KeyValueNode;

export declare function createDirectiveNode(
    name: string,
    args: DirectiveNode["args"],
    loc: SourceLocation,
): DirectiveNode;

export declare function createSpreadNode(source: Expression, loc: SourceLocation): SpreadNode;

export declare function createKeyPathNode(
    segments: KeyComponent[],
    loc: SourceLocation,
): KeyPathNode;

export declare function createBlockLiteralNode(
    body: Statement[],
    loc: SourceLocation,
): BlockLiteralNode;

export declare function createArrayLiteralNode(
    values: Expression[],
    loc: SourceLocation,
): ArrayLiteralNode;

export declare function createIntLiteralNode(value: number, loc: SourceLocation): IntLiteralNode;

export declare function createFloatLiteralNode(
    value: number,
    loc: SourceLocation,
): FloatLiteralNode;

export declare function createBooleanLiteralNode(
    value: boolean,
    loc: SourceLocation,
): BooleanLiteralNode;

export declare function createNullLiteralNode(loc: SourceLocation): NullLiteralNode;

export declare function createStringLiteralNode(
    chunks: StringChunk[],
    isMulti: boolean,
    loc: SourceLocation,
): StringLiteralNode;

export declare function createTextChunk(text: string, loc: SourceLocation): TextChunk;

export declare function createEmbeddedValueChunk(
    value: Expression,
    loc: SourceLocation,
): EmbeddedValueChunk;

export declare function createEscapeSequenceChunk(
    value: string,
    loc: SourceLocation,
): EscapeSequenceChunk;

export declare function createVariablePathNode(
    segments: KeyComponent[],
    loc: SourceLocation,
): VariablePathNode;

export declare function createModifierNode(
    name: string,
    args: Expression[],
    loc: SourceLocation,
): ModifierNode;

export declare function createResolverNode(
    branches: ResolverBranchNode[],
    loc: SourceLocation,
): ResolverNode;

export declare function createResolverBranchNode(
    value: ResolverBranchNode["value"],
    loc: SourceLocation,
    condition?: ResolverBranchNode["condition"],
): ResolverBranchNode;

export declare function createIdentifierNode(name: string, loc: SourceLocation): IdentifierNode;

export declare function createVariableKeyComponent(
    name: string,
    isConstant: boolean,
    loc: SourceLocation,
): VariableKeyComponent;

export declare function createIndexKeyComponent(
    index: number,
    loc: SourceLocation,
): IndexKeyComponent;

export declare function createBadStatement(loc: SourceLocation): BadStatement;

export declare function createBadExpression(loc: SourceLocation): BadExpression;

/** AST builder functions */
declare const ast: {
    document: typeof createDocumentNode;
    comment: typeof createCommentNode;
    keyValue: typeof createKeyValueNode;
    directive: typeof createDirectiveNode;
    spread: typeof createSpreadNode;
    keyPath: typeof createKeyPathNode;
    block: typeof createBlockLiteralNode;
    array: typeof createArrayLiteralNode;
    int: typeof createIntLiteralNode;
    float: typeof createFloatLiteralNode;
    boolean: typeof createBooleanLiteralNode;
    null: typeof createNullLiteralNode;
    string: typeof createStringLiteralNode;
    text: typeof createTextChunk;
    embeddedValue: typeof createEmbeddedValueChunk;
    escapeSequence: typeof createEscapeSequenceChunk;
    variablePath: typeof createVariablePathNode;
    modifier: typeof createModifierNode;
    resolver: typeof createResolverNode;
    resolverBranch: typeof createResolverBranchNode;
    identifier: typeof createIdentifierNode;
    variableKeyComponent: typeof createVariableKeyComponent;
    indexKeyComponent: typeof createIndexKeyComponent;
    badStatement: typeof createBadStatement;
    badExpression: typeof createBadExpression;
};

export default ast;
