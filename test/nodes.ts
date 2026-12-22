/** Builders that keep the expected nodes in tests short. */
import { literalType, readFloat, readInteger } from "../src/lexer/literals.js";
import type {
    ArrayLiteralNode,
    BadExpression,
    BadStatement,
    BlockLiteralNode,
    BooleanLiteralNode,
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
    WordNode,
} from "../src/parser/ast.d.ts";

export function documentNode(body: Statement[], source: string, start: number): DocumentNode {
    return { type: "doc", body, source, start };
}

export function keyValue(
    path: KeyPathNode,
    op: KeyValueNode["op"],
    value: KeyValueNode["value"],
    start: number,
): KeyValueNode {
    return { type: "keyValue", path, op, value, start };
}

export function directive(name: string, args: DirectiveNode["args"], start: number): DirectiveNode {
    return { type: "directive", name, args, start };
}

export function spread(source: Expression, start: number): SpreadNode {
    return { type: "spread", source, start };
}

export function keyPath(segments: KeyComponent[], start: number): KeyPathNode {
    return { type: "keyPath", segments, start };
}

export function block(body: Statement[], start: number): BlockLiteralNode {
    return { type: "block", body, start };
}

export function array(values: ArrayLiteralNode["values"], start: number): ArrayLiteralNode {
    return { type: "array", values, start };
}

export function int(value: number | bigint, start: number): IntLiteralNode {
    return { type: "int", value, start };
}

export function float(value: number, start: number): FloatLiteralNode {
    return { type: "float", value, start };
}

export function bool(value: boolean, start: number): BooleanLiteralNode {
    return { type: "boolean", value, start };
}

export function nullLiteral(start: number): NullLiteralNode {
    return { type: "null", start };
}

export function string(
    chunks: StringChunk[],
    isMulti: boolean,
    start: number,
    isRaw = false,
): StringLiteralNode {
    return { type: "string", chunks, isMulti, isRaw, start };
}

export function text(value: string, start: number): TextChunk {
    return { type: "textChunk", text: value, start };
}

export function embedded(value: Expression, start: number): EmbeddedValueChunk {
    return { type: "embeddedValueChunk", value, start };
}

export function escape(value: string, start: number): EscapeSequenceChunk {
    return { type: "escapeSequenceChunk", value, start };
}

export function variable(segments: KeyComponent[], start: number): VariablePathNode {
    return { type: "variable", segments, start };
}

export function modifier(name: string, args: ModifierNode["args"], start: number): ModifierNode {
    return { type: "modifier", name, args, start };
}

export function resolver(branches: ResolverBranchNode[], start: number): ResolverNode {
    return { type: "resolver", branches, start };
}

export function branch(
    value: ResolverBranchNode["value"],
    condition: ResolverBranchNode["condition"] | undefined,
    start: number,
): ResolverBranchNode {
    if (condition === undefined) {
        return { type: "resolverBranch", value, start };
    }

    return { type: "resolverBranch", condition, value, start };
}

export function identifier(name: string, start: number): IdentifierNode {
    return { type: "identifier", name, start };
}

export function word(source: string, start: number): WordNode {
    return { type: "word", text: source, value: wordValue(source, start), start };
}

function wordValue(source: string, start: number): WordNode["value"] {
    switch (literalType(source)) {
        case "Integer": {
            const value = readInteger(source);
            return value === undefined ? null : int(value, start);
        }
        case "Float": {
            const value = readFloat(source);
            return value === undefined ? null : float(value, start);
        }
        case "Boolean":
            return bool(source === "true", start);
        case "Null":
            return nullLiteral(start);
        default:
            return null;
    }
}

export function varKey(name: string, start: number): VariableKeyComponent {
    return { type: "variableKey", name, start };
}

export function index(value: number, start: number): IndexKeyComponent {
    return { type: "indexKey", index: value, start };
}

export function badStatement(start: number): BadStatement {
    return { type: "badStatement", start };
}

export function badExpression(start: number): BadExpression {
    return { type: "badExpression", start };
}

// A whole `name = value` statement.
export function entry(name: string, value: Expression, start: number): KeyValueNode {
    return keyValue(keyPath([identifier(name, start)], start), "=", value, start);
}
