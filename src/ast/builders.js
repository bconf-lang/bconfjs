/**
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
 * @param {string} source
 * @param {number} start
 * @returns {DocumentNode}
 */
export function createDocumentNode(body, source, start) {
    return { type: "doc", body, source, start };
}

/**
 * @param {string} text
 * @param {number} start
 * @returns {CommentNode}
 */
export function createCommentNode(text, start) {
    return { type: "comment", text, start };
}

/**
 * @param {KeyPathNode} path
 * @param {KeyValueNode["op"]} op
 * @param {KeyValueNode["value"]} value
 * @param {number} start
 * @returns {KeyValueNode}
 */
export function createKeyValueNode(path, op, value, start) {
    return { type: "keyValue", path, op, value, start };
}

/**
 * @param {string} name
 * @param {DirectiveNode["args"]} args
 * @param {number} start
 * @returns {DirectiveNode}
 */
export function createDirectiveNode(name, args, start) {
    return { type: "directive", name, args, start };
}

/**
 * @param {Expression} source
 * @param {number} start
 * @returns {SpreadNode}
 */
export function createSpreadNode(source, start) {
    return { type: "spread", source, start };
}

/**
 * @param {KeyComponent[]} segments
 * @param {number} start
 * @returns {KeyPathNode}
 */
export function createKeyPathNode(segments, start) {
    return { type: "keyPath", segments, start };
}

/**
 * @param {Statement[]} body
 * @param {number} start
 * @returns {BlockLiteralNode}
 */
export function createBlockLiteralNode(body, start) {
    return { type: "block", body, start };
}

/**
 * @param {ArrayLiteralNode["values"]} values
 * @param {number} start
 * @returns {ArrayLiteralNode}
 */
export function createArrayLiteralNode(values, start) {
    return { type: "array", values, start };
}

/**
 * @param {number} number
 * @param {number} start
 * @returns {IntLiteralNode}
 */
export function createIntLiteralNode(number, start) {
    // Integers have no negative zero.
    const value = number === 0 ? 0 : number;
    return { type: "int", value, start };
}

/**
 * @param {number} value
 * @param {number} start
 * @returns {FloatLiteralNode}
 */
export function createFloatLiteralNode(value, start) {
    return { type: "float", value, start };
}

/**
 * @param {boolean} value
 * @param {number} start
 * @returns {BooleanLiteralNode}
 */
export function createBooleanLiteralNode(value, start) {
    return { type: "boolean", value, start };
}

/**
 * @param {number} start
 * @returns {NullLiteralNode}
 */
export function createNullLiteralNode(start) {
    return { type: "null", start };
}

/**
 * @param {StringChunk[]} chunks
 * @param {boolean} isMulti
 * @param {number} start
 * @returns {StringLiteralNode}
 */
export function createStringLiteralNode(chunks, isMulti, start) {
    return { type: "string", chunks, isMulti, start };
}

/**
 * @param {string} text
 * @param {number} start
 * @returns {TextChunk}
 */
export function createTextChunk(text, start) {
    return { type: "textChunk", text, start };
}

/**
 * @param {Expression} value
 * @param {number} start
 * @returns {EmbeddedValueChunk}
 */
export function createEmbeddedValueChunk(value, start) {
    return { type: "embeddedValueChunk", value, start };
}

/**
 * @param {string} value
 * @param {number} start
 * @returns {EscapeSequenceChunk}
 */
export function createEscapeSequenceChunk(value, start) {
    return { type: "escapeSequenceChunk", value, start };
}

/**
 * @param {KeyComponent[]} segments
 * @param {number} start
 * @returns {VariablePathNode}
 */
export function createVariablePathNode(segments, start) {
    return { type: "variable", segments, start };
}

/**
 * @param {string} name
 * @param {ModifierNode["args"]} args
 * @param {number} start
 * @returns {ModifierNode}
 */
export function createModifierNode(name, args, start) {
    return { type: "modifier", name, args, start };
}

/**
 * @param {ResolverBranchNode[]} branches
 * @param {number} start
 * @returns {ResolverNode}
 */
export function createResolverNode(branches, start) {
    return { type: "resolver", branches, start };
}

/**
 * @param {ResolverBranchNode["value"]} value
 * @param {ResolverBranchNode["condition"] | undefined} condition
 * @param {number} start
 * @returns {ResolverBranchNode}
 */
export function createResolverBranchNode(value, condition, start) {
    if (condition === undefined) {
        return { type: "resolverBranch", value, start };
    }

    return { type: "resolverBranch", condition, value, start };
}

/**
 * @param {string} name
 * @param {number} start
 * @returns {IdentifierNode}
 */
export function createIdentifierNode(name, start) {
    return { type: "identifier", name, start };
}

/**
 * @param {string} name
 * @param {boolean} isConstant
 * @param {number} start
 * @returns {VariableKeyComponent}
 */
export function createVariableKeyComponent(name, isConstant, start) {
    return { type: "variableKey", name, isConstant, start };
}

/**
 * @param {number} index
 * @param {number} start
 * @returns {IndexKeyComponent}
 */
export function createIndexKeyComponent(index, start) {
    return { type: "indexKey", index, start };
}

/**
 * @param {number} start
 * @returns {BadStatement}
 */
export function createBadStatement(start) {
    return { type: "badStatement", start };
}

/**
 * @param {number} start
 * @returns {BadExpression}
 */
export function createBadExpression(start) {
    return { type: "badExpression", start };
}
