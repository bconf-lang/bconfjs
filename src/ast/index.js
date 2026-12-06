import * as builders from "./builders.js";

/** AST builder functions */
const ast = {
    document: builders.createDocumentNode,
    comment: builders.createCommentNode,
    keyValue: builders.createKeyValueNode,
    directive: builders.createDirectiveNode,
    spread: builders.createSpreadNode,
    keyPath: builders.createKeyPathNode,
    block: builders.createBlockLiteralNode,
    array: builders.createArrayLiteralNode,
    int: builders.createIntLiteralNode,
    float: builders.createFloatLiteralNode,
    boolean: builders.createBooleanLiteralNode,
    null: builders.createNullLiteralNode,
    string: builders.createStringLiteralNode,
    text: builders.createTextChunk,
    embeddedValue: builders.createEmbeddedValueChunk,
    escapeSequence: builders.createEscapeSequenceChunk,
    variablePath: builders.createVariablePathNode,
    modifier: builders.createModifierNode,
    resolver: builders.createResolverNode,
    resolverBranch: builders.createResolverBranchNode,
    identifier: builders.createIdentifierNode,
    variableKeyComponent: builders.createVariableKeyComponent,
    indexKeyComponent: builders.createIndexKeyComponent,
    badStatement: builders.createBadStatement,
    badExpression: builders.createBadExpression,
};

export * from "./builders.js";
export default ast;
