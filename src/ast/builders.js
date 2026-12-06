/**
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {
 *   ArrayLiteralNode,
 *   BadExpression,
 *   BadStatement,
 *   BlockLiteralNode,
 *   BooleanLiteralNode,
 *   CommentNode,
 *   DirectiveNode,
 *   DocumentNode,
 *   EmbeddedValueChunk,
 *   EscapeSequenceChunk,
 *   Expression,
 *   FloatLiteralNode,
 *   IdentifierNode,
 *   IndexKeyComponent,
 *   IntLiteralNode,
 *   KeyComponent,
 *   KeyPathNode,
 *   KeyValueNode,
 *   ModifierNode,
 *   NullLiteralNode,
 *   ResolverBranchNode,
 *   ResolverNode,
 *   SpreadNode,
 *   Statement,
 *   StringChunk,
 *   StringLiteralNode,
 *   TextChunk,
 *   VariableKeyComponent,
 *   VariablePathNode
 * } from "./types.d.ts"
 */

/**
 * @param {Statement[]} body
 * @param {SourceLocation} loc
 * @returns {DocumentNode}
 */
export function createDocumentNode(body, loc) {
    return { type: "doc", body, loc };
}

/**
 * @param {string} text
 * @param {SourceLocation} loc
 * @returns {CommentNode}
 */
export function createCommentNode(text, loc) {
    return { type: "comment", text, loc };
}

/**
 * @param {KeyPathNode} path
 * @param {KeyValueNode["op"]} op
 * @param {Expression} value
 * @param {SourceLocation} loc
 * @returns {KeyValueNode}
 */
export function createKeyValueNode(path, op, value, loc) {
    return { type: "keyValue", path, op, value, loc };
}

/**
 * @param {string} name
 * @param {DirectiveNode["args"]} args
 * @param {SourceLocation} loc
 * @returns {DirectiveNode}
 */
export function createDirectiveNode(name, args, loc) {
    return { type: "directive", name, args, loc };
}

/**
 * @param {Expression} source
 * @param {SourceLocation} loc
 * @returns {SpreadNode}
 */
export function createSpreadNode(source, loc) {
    return { type: "spread", source, loc };
}

/**
 * @param {KeyComponent[]} segments
 * @param {SourceLocation} loc
 * @returns {KeyPathNode}
 */
export function createKeyPathNode(segments, loc) {
    return { type: "keyPath", segments, loc };
}

/**
 * @param {Statement[]} body
 * @param {SourceLocation} loc
 * @returns {BlockLiteralNode}
 */
export function createBlockLiteralNode(body, loc) {
    return { type: "block", body, loc };
}

/**
 * @param {Expression[]} values
 * @param {SourceLocation} loc
 * @returns {ArrayLiteralNode}
 */
export function createArrayLiteralNode(values, loc) {
    return { type: "array", values, loc };
}

/**
 * @param {number} value
 * @param {SourceLocation} loc
 * @returns {IntLiteralNode}
 */
export function createIntLiteralNode(value, loc) {
    return { type: "int", value, loc };
}

/**
 * @param {number} value
 * @param {SourceLocation} loc
 * @returns {FloatLiteralNode}
 */
export function createFloatLiteralNode(value, loc) {
    return { type: "float", value, loc };
}

/**
 * @param {boolean} value
 * @param {SourceLocation} loc
 * @returns {BooleanLiteralNode}
 */
export function createBooleanLiteralNode(value, loc) {
    return { type: "boolean", value, loc };
}

/**
 * @param {SourceLocation} loc
 * @returns {NullLiteralNode}
 */
export function createNullLiteralNode(loc) {
    return { type: "null", loc };
}

/**
 * @param {StringChunk[]} chunks
 * @param {boolean} isMulti
 * @param {SourceLocation} loc
 * @returns {StringLiteralNode}
 */
export function createStringLiteralNode(chunks, isMulti, loc) {
    return { type: "string", chunks, isMulti, loc };
}

/**
 * @param {string} text
 * @param {SourceLocation} loc
 * @returns {TextChunk}
 */
export function createTextChunk(text, loc) {
    return { type: "textChunk", text, loc };
}

/**
 * @param {Expression} value
 * @param {SourceLocation} loc
 * @returns {EmbeddedValueChunk}
 */
export function createEmbeddedValueChunk(value, loc) {
    return { type: "embeddedValueChunk", value, loc };
}

/**
 * @param {string} value
 * @param {SourceLocation} loc
 * @returns {EscapeSequenceChunk}
 */
export function createEscapeSequenceChunk(value, loc) {
    return { type: "escapeSequenceChunk", value, loc };
}

/**
 * @param {KeyComponent[]} segments
 * @param {SourceLocation} loc
 * @returns {VariablePathNode}
 */
export function createVariablePathNode(segments, loc) {
    return { type: "variable", segments, loc };
}

/**
 * @param {string} name
 * @param {Expression[]} args
 * @param {SourceLocation} loc
 * @returns {ModifierNode}
 */
export function createModifierNode(name, args, loc) {
    return { type: "modifier", name, args, loc };
}

/**
 * @param {ResolverBranchNode[]} branches
 * @param {SourceLocation} loc
 * @returns {ResolverNode}
 */
export function createResolverNode(branches, loc) {
    return { type: "resolver", branches, loc };
}

/**
 * @param {ResolverBranchNode["value"]} value
 * @param {SourceLocation} loc
 * @param {ResolverBranchNode["condition"]} [condition]
 * @returns {ResolverBranchNode}
 */
export function createResolverBranchNode(value, loc, condition) {
    if (condition === undefined) {
        return { type: "resolverBranch", value, loc };
    }

    return { type: "resolverBranch", condition, value, loc };
}

/**
 * @param {string} name
 * @param {SourceLocation} loc
 * @returns {IdentifierNode}
 */
export function createIdentifierNode(name, loc) {
    return { type: "identifier", name, loc };
}

/**
 * @param {string} name
 * @param {boolean} isConstant
 * @param {SourceLocation} loc
 * @returns {VariableKeyComponent}
 */
export function createVariableKeyComponent(name, isConstant, loc) {
    return { type: "variableKey", name, isConstant, loc };
}

/**
 * @param {number} index
 * @param {SourceLocation} loc
 * @returns {IndexKeyComponent}
 */
export function createIndexKeyComponent(index, loc) {
    return { type: "indexKey", index, loc };
}

/**
 * @param {SourceLocation} loc
 * @returns {BadStatement}
 */
export function createBadStatement(loc) {
    return { type: "badStatement", loc };
}

/**
 * @param {SourceLocation} loc
 * @returns {BadExpression}
 */
export function createBadExpression(loc) {
    return { type: "badExpression", loc };
}
