import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    createArrayLiteralNode,
    createBadExpression,
    createBadStatement,
    createBlockLiteralNode,
    createBooleanLiteralNode,
    createCommentNode,
    createDirectiveNode,
    createDocumentNode,
    createEmbeddedValueChunk,
    createEscapeSequenceChunk,
    createFloatLiteralNode,
    createIdentifierNode,
    createIndexKeyComponent,
    createIntLiteralNode,
    createKeyPathNode,
    createKeyValueNode,
    createModifierNode,
    createNullLiteralNode,
    createResolverBranchNode,
    createResolverNode,
    createSpreadNode,
    createStringLiteralNode,
    createTextChunk,
    createVariableKeyComponent,
    createVariablePathNode,
} from "./builders.js";
import type {
    Expression,
    IdentifierNode,
    IndexKeyComponent,
    KeyPathNode,
    ResolverBranchNode,
    SpreadNode,
    Statement,
    StringChunk,
    VariableKeyComponent,
} from "./types.d.ts";
import type { SourceLocation } from "../diagnostics/diagnostics.js";

const location: SourceLocation = { offset: 10, row: 2, col: 3 };
const identifierNode: IdentifierNode = { type: "identifier", name: "key", loc: location };
const keyPathNode: KeyPathNode = {
    type: "keyPath",
    segments: [identifierNode],
    loc: location,
};
const expressionNode: Expression = { type: "int", value: 1, loc: location };
const conditionNode: Expression = { type: "boolean", value: true, loc: location };
const statementNode: Statement = { type: "badStatement", loc: location };
const variableKey: VariableKeyComponent = {
    type: "variableKey",
    name: "$var",
    isConstant: true,
    loc: location,
};
const indexComponent: IndexKeyComponent = { type: "indexKey", index: 7, loc: location };
const spreadNode: SpreadNode = { type: "spread", source: expressionNode, loc: location };
const branchNode: ResolverBranchNode = {
    type: "resolverBranch",
    condition: conditionNode,
    value: expressionNode,
    loc: location,
};
const textChunk: StringChunk = { type: "textChunk", text: "text", loc: location };
const escapeChunk: StringChunk = {
    type: "escapeSequenceChunk",
    value: "\n",
    loc: location,
};
const embeddedChunk: StringChunk = {
    type: "embeddedValueChunk",
    value: expressionNode,
    loc: location,
};

describe("Node builders", () => {
    test("createDocumentNode", () => {
        assert.deepEqual(createDocumentNode([statementNode], location), {
            type: "doc",
            body: [statementNode],
            loc: location,
        });
    });

    test("createCommentNode", () => {
        assert.deepEqual(createCommentNode("comment", location), {
            type: "comment",
            text: "comment",
            loc: location,
        });
    });

    test("createKeyValueNode", () => {
        assert.deepEqual(createKeyValueNode(keyPathNode, "?=", expressionNode, location), {
            type: "keyValue",
            path: keyPathNode,
            op: "?=",
            value: expressionNode,
            loc: location,
        });
    });

    test("createDirectiveNode", () => {
        assert.deepEqual(createDirectiveNode("@name", [identifierNode, expressionNode], location), {
            type: "directive",
            name: "@name",
            args: [identifierNode, expressionNode],
            loc: location,
        });
    });

    test("createSpreadNode", () => {
        assert.deepEqual(createSpreadNode(expressionNode, location), {
            type: "spread",
            source: expressionNode,
            loc: location,
        });
    });

    test("createKeyPathNode", () => {
        assert.deepEqual(createKeyPathNode([identifierNode, indexComponent], location), {
            type: "keyPath",
            segments: [identifierNode, indexComponent],
            loc: location,
        });
    });

    test("createBlockLiteralNode", () => {
        assert.deepEqual(createBlockLiteralNode([statementNode], location), {
            type: "block",
            body: [statementNode],
            loc: location,
        });
    });

    test("createArrayLiteralNode", () => {
        assert.deepEqual(createArrayLiteralNode([expressionNode, spreadNode], location), {
            type: "array",
            values: [expressionNode, spreadNode],
            loc: location,
        });
    });

    test("createIntLiteralNode", () => {
        assert.deepEqual(createIntLiteralNode(42, location), {
            type: "int",
            value: 42,
            loc: location,
        });
    });

    test("createFloatLiteralNode", () => {
        assert.deepEqual(createFloatLiteralNode(3.14, location), {
            type: "float",
            value: 3.14,
            loc: location,
        });
    });

    test("createBooleanLiteralNode", () => {
        assert.deepEqual(createBooleanLiteralNode(true, location), {
            type: "boolean",
            value: true,
            loc: location,
        });
    });

    test("createNullLiteralNode", () => {
        assert.deepEqual(createNullLiteralNode(location), {
            type: "null",
            loc: location,
        });
    });

    test("createStringLiteralNode", () => {
        assert.deepEqual(
            createStringLiteralNode([textChunk, escapeChunk, embeddedChunk], true, location),
            {
                type: "string",
                chunks: [textChunk, escapeChunk, embeddedChunk],
                isMulti: true,
                loc: location,
            },
        );
    });

    test("createTextChunk", () => {
        assert.deepEqual(createTextChunk("text", location), {
            type: "textChunk",
            text: "text",
            loc: location,
        });
    });

    test("createEmbeddedValueChunk", () => {
        assert.deepEqual(createEmbeddedValueChunk(expressionNode, location), {
            type: "embeddedValueChunk",
            value: expressionNode,
            loc: location,
        });
    });

    test("createEscapeSequenceChunk", () => {
        assert.deepEqual(createEscapeSequenceChunk("\n", location), {
            type: "escapeSequenceChunk",
            value: "\n",
            loc: location,
        });
    });

    test("createVariablePathNode", () => {
        assert.deepEqual(
            createVariablePathNode([variableKey, identifierNode, indexComponent], location),
            {
                type: "variable",
                segments: [variableKey, identifierNode, indexComponent],
                loc: location,
            },
        );
    });

    test("createModifierNode", () => {
        assert.deepEqual(createModifierNode("modifier", [expressionNode, spreadNode], location), {
            type: "modifier",
            name: "modifier",
            args: [expressionNode, spreadNode],
            loc: location,
        });
    });

    test("createResolverNode", () => {
        assert.deepEqual(createResolverNode([branchNode], location), {
            type: "resolver",
            branches: [branchNode],
            loc: location,
        });
    });

    test("createResolverBranchNode with a condition", () => {
        assert.deepEqual(createResolverBranchNode(expressionNode, location, conditionNode), {
            type: "resolverBranch",
            condition: conditionNode,
            value: expressionNode,
            loc: location,
        });
    });

    test("createResolverBranchNode without a condition", () => {
        assert.deepEqual(createResolverBranchNode(expressionNode, location), {
            type: "resolverBranch",
            value: expressionNode,
            loc: location,
        });
    });

    test("createIdentifierNode", () => {
        assert.deepEqual(createIdentifierNode("identifier", location), {
            type: "identifier",
            name: "identifier",
            loc: location,
        });
    });

    test("createVariableKeyComponent", () => {
        assert.deepEqual(createVariableKeyComponent("$constant", true, location), {
            type: "variableKey",
            name: "$constant",
            isConstant: true,
            loc: location,
        });
    });

    test("createIndexKeyComponent", () => {
        assert.deepEqual(createIndexKeyComponent(-3, location), {
            type: "indexKey",
            index: -3,
            loc: location,
        });
    });

    test("createBadStatement", () => {
        assert.deepEqual(createBadStatement(location), {
            type: "badStatement",
            loc: location,
        });
    });

    test("createBadExpression", () => {
        assert.deepEqual(createBadExpression(location), {
            type: "badExpression",
            loc: location,
        });
    });
});
