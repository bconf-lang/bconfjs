/** Builders that keep the expected nodes in tests short. */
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
} from "../src/parser/ast.d.ts";

export function createDocumentNode(body: Statement[], source: string, start: number): DocumentNode {
    return { type: "doc", body, source, start };
}

export function createCommentNode(text: string, start: number): CommentNode {
    return { type: "comment", text, start };
}

export function createKeyValueNode(
    path: KeyPathNode,
    op: KeyValueNode["op"],
    value: KeyValueNode["value"],
    start: number,
): KeyValueNode {
    return { type: "keyValue", path, op, value, start };
}

export function createDirectiveNode(
    name: string,
    args: DirectiveNode["args"],
    start: number,
): DirectiveNode {
    return { type: "directive", name, args, start };
}

export function createSpreadNode(source: Expression, start: number): SpreadNode {
    return { type: "spread", source, start };
}

export function createKeyPathNode(segments: KeyComponent[], start: number): KeyPathNode {
    return { type: "keyPath", segments, start };
}

export function createBlockLiteralNode(body: Statement[], start: number): BlockLiteralNode {
    return { type: "block", body, start };
}

export function createArrayLiteralNode(
    values: ArrayLiteralNode["values"],
    start: number,
): ArrayLiteralNode {
    return { type: "array", values, start };
}

export function createIntLiteralNode(value: number, start: number): IntLiteralNode {
    return { type: "int", value, start };
}

export function createFloatLiteralNode(value: number, start: number): FloatLiteralNode {
    return { type: "float", value, start };
}

export function createBooleanLiteralNode(value: boolean, start: number): BooleanLiteralNode {
    return { type: "boolean", value, start };
}

export function createNullLiteralNode(start: number): NullLiteralNode {
    return { type: "null", start };
}

export function createStringLiteralNode(
    chunks: StringChunk[],
    isMulti: boolean,
    start: number,
): StringLiteralNode {
    return { type: "string", chunks, isMulti, start };
}

export function createTextChunk(text: string, start: number): TextChunk {
    return { type: "textChunk", text, start };
}

export function createEmbeddedValueChunk(value: Expression, start: number): EmbeddedValueChunk {
    return { type: "embeddedValueChunk", value, start };
}

export function createEscapeSequenceChunk(value: string, start: number): EscapeSequenceChunk {
    return { type: "escapeSequenceChunk", value, start };
}

export function createVariablePathNode(segments: KeyComponent[], start: number): VariablePathNode {
    return { type: "variable", segments, start };
}

export function createModifierNode(
    name: string,
    args: ModifierNode["args"],
    start: number,
): ModifierNode {
    return { type: "modifier", name, args, start };
}

export function createResolverNode(branches: ResolverBranchNode[], start: number): ResolverNode {
    return { type: "resolver", branches, start };
}

export function createResolverBranchNode(
    value: ResolverBranchNode["value"],
    condition: ResolverBranchNode["condition"] | undefined,
    start: number,
): ResolverBranchNode {
    if (condition === undefined) {
        return { type: "resolverBranch", value, start };
    }

    return { type: "resolverBranch", condition, value, start };
}

export function createIdentifierNode(name: string, start: number): IdentifierNode {
    return { type: "identifier", name, start };
}

export function createVariableKeyComponent(name: string, start: number): VariableKeyComponent {
    return { type: "variableKey", name, start };
}

export function createIndexKeyComponent(index: number, start: number): IndexKeyComponent {
    return { type: "indexKey", index, start };
}

export function createBadStatement(start: number): BadStatement {
    return { type: "badStatement", start };
}

export function createBadExpression(start: number): BadExpression {
    return { type: "badExpression", start };
}
