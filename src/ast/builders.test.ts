import { describe, expect, test } from "vitest";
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
import type { SourceLocation } from "../diagnostics/index.d.ts";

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
        expect(createDocumentNode([statementNode], location)).toStrictEqual({
            type: "doc",
            body: [statementNode],
            loc: location,
        });
    });

    test("createCommentNode", () => {
        expect(createCommentNode("comment", location)).toStrictEqual({
            type: "comment",
            text: "comment",
            loc: location,
        });
    });

    test("createKeyValueNode", () => {
        expect(createKeyValueNode(keyPathNode, "?=", expressionNode, location)).toStrictEqual({
            type: "keyValue",
            path: keyPathNode,
            op: "?=",
            value: expressionNode,
            loc: location,
        });
    });

    test("createDirectiveNode", () => {
        expect(
            createDirectiveNode("@name", [identifierNode, expressionNode], location),
        ).toStrictEqual({
            type: "directive",
            name: "@name",
            args: [identifierNode, expressionNode],
            loc: location,
        });
    });

    test("createSpreadNode", () => {
        expect(createSpreadNode(expressionNode, location)).toStrictEqual({
            type: "spread",
            source: expressionNode,
            loc: location,
        });
    });

    test("createKeyPathNode", () => {
        expect(createKeyPathNode([identifierNode, indexComponent], location)).toStrictEqual({
            type: "keyPath",
            segments: [identifierNode, indexComponent],
            loc: location,
        });
    });

    test("createBlockLiteralNode", () => {
        expect(createBlockLiteralNode([statementNode], location)).toStrictEqual({
            type: "block",
            body: [statementNode],
            loc: location,
        });
    });

    test("createArrayLiteralNode", () => {
        expect(createArrayLiteralNode([expressionNode, spreadNode], location)).toStrictEqual({
            type: "array",
            values: [expressionNode, spreadNode],
            loc: location,
        });
    });

    test("createIntLiteralNode", () => {
        expect(createIntLiteralNode(42, location)).toStrictEqual({
            type: "int",
            value: 42,
            loc: location,
        });
    });

    test("createFloatLiteralNode", () => {
        expect(createFloatLiteralNode(3.14, location)).toStrictEqual({
            type: "float",
            value: 3.14,
            loc: location,
        });
    });

    test("createBooleanLiteralNode", () => {
        expect(createBooleanLiteralNode(true, location)).toStrictEqual({
            type: "boolean",
            value: true,
            loc: location,
        });
    });

    test("createNullLiteralNode", () => {
        expect(createNullLiteralNode(location)).toStrictEqual({
            type: "null",
            loc: location,
        });
    });

    test("createStringLiteralNode", () => {
        expect(
            createStringLiteralNode([textChunk, escapeChunk, embeddedChunk], true, location),
        ).toStrictEqual({
            type: "string",
            chunks: [textChunk, escapeChunk, embeddedChunk],
            isMulti: true,
            loc: location,
        });
    });

    test("createTextChunk", () => {
        expect(createTextChunk("text", location)).toStrictEqual({
            type: "textChunk",
            text: "text",
            loc: location,
        });
    });

    test("createEmbeddedValueChunk", () => {
        expect(createEmbeddedValueChunk(expressionNode, location)).toStrictEqual({
            type: "embeddedValueChunk",
            value: expressionNode,
            loc: location,
        });
    });

    test("createEscapeSequenceChunk", () => {
        expect(createEscapeSequenceChunk("\n", location)).toStrictEqual({
            type: "escapeSequenceChunk",
            value: "\n",
            loc: location,
        });
    });

    test("createVariablePathNode", () => {
        expect(
            createVariablePathNode([variableKey, identifierNode, indexComponent], location),
        ).toStrictEqual({
            type: "variable",
            segments: [variableKey, identifierNode, indexComponent],
            loc: location,
        });
    });

    test("createModifierNode", () => {
        expect(
            createModifierNode("modifier", [expressionNode, spreadNode], location),
        ).toStrictEqual({
            type: "modifier",
            name: "modifier",
            args: [expressionNode, spreadNode],
            loc: location,
        });
    });

    test("createResolverNode", () => {
        expect(createResolverNode([branchNode], location)).toStrictEqual({
            type: "resolver",
            branches: [branchNode],
            loc: location,
        });
    });

    test("createResolverBranchNode with a condition", () => {
        expect(createResolverBranchNode(expressionNode, location, conditionNode)).toStrictEqual({
            type: "resolverBranch",
            condition: conditionNode,
            value: expressionNode,
            loc: location,
        });
    });

    test("createResolverBranchNode without a condition", () => {
        expect(createResolverBranchNode(expressionNode, location)).toStrictEqual({
            type: "resolverBranch",
            value: expressionNode,
            loc: location,
        });
    });

    test("createIdentifierNode", () => {
        expect(createIdentifierNode("identifier", location)).toStrictEqual({
            type: "identifier",
            name: "identifier",
            loc: location,
        });
    });

    test("createVariableKeyComponent", () => {
        expect(createVariableKeyComponent("$constant", true, location)).toStrictEqual({
            type: "variableKey",
            name: "$constant",
            isConstant: true,
            loc: location,
        });
    });

    test("createIndexKeyComponent", () => {
        expect(createIndexKeyComponent(-3, location)).toStrictEqual({
            type: "indexKey",
            index: -3,
            loc: location,
        });
    });

    test("createBadStatement", () => {
        expect(createBadStatement(location)).toStrictEqual({
            type: "badStatement",
            loc: location,
        });
    });

    test("createBadExpression", () => {
        expect(createBadExpression(location)).toStrictEqual({
            type: "badExpression",
            loc: location,
        });
    });
});
