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
const start = 10;
const end = 20;
const source = "source";
const identifierNode: IdentifierNode = { type: "identifier", name: "key", start };
const keyPathNode: KeyPathNode = {
    type: "keyPath",
    segments: [identifierNode],
    start,
};
const expressionNode: Expression = { type: "int", value: 1, start };
const conditionNode: Expression = { type: "boolean", value: true, start };
const statementNode: Statement = { type: "badStatement", start };
const variableKey: VariableKeyComponent = {
    type: "variableKey",
    name: "$var",
    isConstant: true,
    start,
};
const indexComponent: IndexKeyComponent = { type: "indexKey", index: 7, start };
const spreadNode: SpreadNode = { type: "spread", source: expressionNode, start };
const branchNode: ResolverBranchNode = {
    type: "resolverBranch",
    condition: conditionNode,
    value: expressionNode,
    start,
};
const textChunk: StringChunk = { type: "textChunk", text: "text", start };
const escapeChunk: StringChunk = {
    type: "escapeSequenceChunk",
    value: "\n",
    start,
};
const embeddedChunk: StringChunk = {
    type: "embeddedValueChunk",
    value: expressionNode,
    start,
};

describe("Node builders", () => {
    test("createDocumentNode", () => {
        expect(createDocumentNode([statementNode], source, start)).toStrictEqual({
            type: "doc",
            body: [statementNode],
            source,
            start,
        });
    });

    test("adds an end offset only when one is given", () => {
        expect(createIntLiteralNode(1, start, end)).toStrictEqual({
            type: "int",
            value: 1,
            start,
            end,
        });
    });

    test("createCommentNode", () => {
        expect(createCommentNode("comment", start)).toStrictEqual({
            type: "comment",
            text: "comment",
            start,
        });
    });

    test("createKeyValueNode", () => {
        expect(createKeyValueNode(keyPathNode, "?=", expressionNode, start)).toStrictEqual({
            type: "keyValue",
            path: keyPathNode,
            op: "?=",
            value: expressionNode,
            start,
        });
    });

    test("createKeyValueNode without an operator or value", () => {
        expect(createKeyValueNode(keyPathNode, null, null, start)).toStrictEqual({
            type: "keyValue",
            path: keyPathNode,
            op: null,
            value: null,
            start,
        });
    });

    test("createDirectiveNode", () => {
        expect(createDirectiveNode("@name", [identifierNode, expressionNode], start)).toStrictEqual(
            {
                type: "directive",
                name: "@name",
                args: [identifierNode, expressionNode],
                start,
            },
        );
    });

    test("createSpreadNode", () => {
        expect(createSpreadNode(expressionNode, start)).toStrictEqual({
            type: "spread",
            source: expressionNode,
            start,
        });
    });

    test("createKeyPathNode", () => {
        expect(createKeyPathNode([identifierNode, indexComponent], start)).toStrictEqual({
            type: "keyPath",
            segments: [identifierNode, indexComponent],
            start,
        });
    });

    test("createBlockLiteralNode", () => {
        expect(createBlockLiteralNode([statementNode], start)).toStrictEqual({
            type: "block",
            body: [statementNode],
            start,
        });
    });

    test("createArrayLiteralNode", () => {
        expect(createArrayLiteralNode([expressionNode, spreadNode], start)).toStrictEqual({
            type: "array",
            values: [expressionNode, spreadNode],
            start,
        });
    });

    test("createIntLiteralNode", () => {
        expect(createIntLiteralNode(42, start)).toStrictEqual({
            type: "int",
            value: 42,
            start,
        });
    });

    test("createFloatLiteralNode", () => {
        expect(createFloatLiteralNode(3.14, start)).toStrictEqual({
            type: "float",
            value: 3.14,
            start,
        });
    });

    test("createBooleanLiteralNode", () => {
        expect(createBooleanLiteralNode(true, start)).toStrictEqual({
            type: "boolean",
            value: true,
            start,
        });
    });

    test("createNullLiteralNode", () => {
        expect(createNullLiteralNode(start)).toStrictEqual({
            type: "null",
            start,
        });
    });

    test("createStringLiteralNode", () => {
        expect(
            createStringLiteralNode([textChunk, escapeChunk, embeddedChunk], true, start),
        ).toStrictEqual({
            type: "string",
            chunks: [textChunk, escapeChunk, embeddedChunk],
            isMulti: true,
            start,
        });
    });

    test("createTextChunk", () => {
        expect(createTextChunk("text", start)).toStrictEqual({
            type: "textChunk",
            text: "text",
            start,
        });
    });

    test("createEmbeddedValueChunk", () => {
        expect(createEmbeddedValueChunk(expressionNode, start)).toStrictEqual({
            type: "embeddedValueChunk",
            value: expressionNode,
            start,
        });
    });

    test("createEscapeSequenceChunk", () => {
        expect(createEscapeSequenceChunk("\n", start)).toStrictEqual({
            type: "escapeSequenceChunk",
            value: "\n",
            start,
        });
    });

    test("createVariablePathNode", () => {
        expect(
            createVariablePathNode([variableKey, identifierNode, indexComponent], start),
        ).toStrictEqual({
            type: "variable",
            segments: [variableKey, identifierNode, indexComponent],
            start,
        });
    });

    test("createModifierNode", () => {
        expect(createModifierNode("modifier", [expressionNode, spreadNode], start)).toStrictEqual({
            type: "modifier",
            name: "modifier",
            args: [expressionNode, spreadNode],
            start,
        });
    });

    test("createResolverNode", () => {
        expect(createResolverNode([branchNode], start)).toStrictEqual({
            type: "resolver",
            branches: [branchNode],
            start,
        });
    });

    test("createResolverBranchNode with a condition", () => {
        expect(createResolverBranchNode(expressionNode, conditionNode, start)).toStrictEqual({
            type: "resolverBranch",
            condition: conditionNode,
            value: expressionNode,
            start,
        });
    });

    test("createResolverBranchNode without a condition", () => {
        expect(createResolverBranchNode(expressionNode, undefined, start)).toStrictEqual({
            type: "resolverBranch",
            value: expressionNode,
            start,
        });
    });

    test("createIdentifierNode", () => {
        expect(createIdentifierNode("identifier", start)).toStrictEqual({
            type: "identifier",
            name: "identifier",
            start,
        });
    });

    test("createVariableKeyComponent", () => {
        expect(createVariableKeyComponent("$constant", true, start)).toStrictEqual({
            type: "variableKey",
            name: "$constant",
            isConstant: true,
            start,
        });
    });

    test("createIndexKeyComponent", () => {
        expect(createIndexKeyComponent(-3, start)).toStrictEqual({
            type: "indexKey",
            index: -3,
            start,
        });
    });

    test("createBadStatement", () => {
        expect(createBadStatement(start)).toStrictEqual({
            type: "badStatement",
            start,
        });
    });

    test("createBadExpression", () => {
        expect(createBadExpression(start)).toStrictEqual({
            type: "badExpression",
            start,
        });
    });
});
