import type * as builders from "./builders.js";

/** AST builder functions */
declare const ast: {
    document: typeof builders.createDocumentNode;
    comment: typeof builders.createCommentNode;
    keyValue: typeof builders.createKeyValueNode;
    directive: typeof builders.createDirectiveNode;
    spread: typeof builders.createSpreadNode;
    keyPath: typeof builders.createKeyPathNode;
    block: typeof builders.createBlockLiteralNode;
    array: typeof builders.createArrayLiteralNode;
    int: typeof builders.createIntLiteralNode;
    float: typeof builders.createFloatLiteralNode;
    boolean: typeof builders.createBooleanLiteralNode;
    null: typeof builders.createNullLiteralNode;
    string: typeof builders.createStringLiteralNode;
    text: typeof builders.createTextChunk;
    embeddedValue: typeof builders.createEmbeddedValueChunk;
    escapeSequence: typeof builders.createEscapeSequenceChunk;
    variablePath: typeof builders.createVariablePathNode;
    modifier: typeof builders.createModifierNode;
    resolver: typeof builders.createResolverNode;
    resolverBranch: typeof builders.createResolverBranchNode;
    identifier: typeof builders.createIdentifierNode;
    variableKeyComponent: typeof builders.createVariableKeyComponent;
    indexKeyComponent: typeof builders.createIndexKeyComponent;
    badStatement: typeof builders.createBadStatement;
    badExpression: typeof builders.createBadExpression;
};

export type * from "./nodes.d.ts";
export * from "./builders.js";
export default ast;
