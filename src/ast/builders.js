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
 * @param {number} [end]
 * @returns {DocumentNode}
 */
export function createDocumentNode(body, source, start, end) {
    return end === undefined
        ? { type: "doc", body, source, start }
        : { type: "doc", body, source, start, end };
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} [end]
 * @returns {CommentNode}
 */
export function createCommentNode(text, start, end) {
    return end === undefined
        ? { type: "comment", text, start }
        : { type: "comment", text, start, end };
}

/**
 * @param {KeyPathNode} path
 * @param {KeyValueNode["op"]} op
 * @param {KeyValueNode["value"]} value
 * @param {number} start
 * @param {number} [end]
 * @returns {KeyValueNode}
 */
export function createKeyValueNode(path, op, value, start, end) {
    return end === undefined
        ? { type: "keyValue", path, op, value, start }
        : { type: "keyValue", path, op, value, start, end };
}

/**
 * @param {string} name
 * @param {DirectiveNode["args"]} args
 * @param {number} start
 * @param {number} [end]
 * @returns {DirectiveNode}
 */
export function createDirectiveNode(name, args, start, end) {
    return end === undefined
        ? { type: "directive", name, args, start }
        : { type: "directive", name, args, start, end };
}

/**
 * @param {Expression} source
 * @param {number} start
 * @param {number} [end]
 * @returns {SpreadNode}
 */
export function createSpreadNode(source, start, end) {
    return end === undefined
        ? { type: "spread", source, start }
        : { type: "spread", source, start, end };
}

/**
 * @param {KeyComponent[]} segments
 * @param {number} start
 * @param {number} [end]
 * @returns {KeyPathNode}
 */
export function createKeyPathNode(segments, start, end) {
    return end === undefined
        ? { type: "keyPath", segments, start }
        : { type: "keyPath", segments, start, end };
}

/**
 * @param {Statement[]} body
 * @param {number} start
 * @param {number} [end]
 * @returns {BlockLiteralNode}
 */
export function createBlockLiteralNode(body, start, end) {
    return end === undefined ? { type: "block", body, start } : { type: "block", body, start, end };
}

/**
 * @param {ArrayLiteralNode["values"]} values
 * @param {number} start
 * @param {number} [end]
 * @returns {ArrayLiteralNode}
 */
export function createArrayLiteralNode(values, start, end) {
    return end === undefined
        ? { type: "array", values, start }
        : { type: "array", values, start, end };
}

/**
 * @param {number} number
 * @param {number} start
 * @param {number} [end]
 * @returns {IntLiteralNode}
 */
export function createIntLiteralNode(number, start, end) {
    // Integers have no negative zero.
    const value = number === 0 ? 0 : number;
    return end === undefined ? { type: "int", value, start } : { type: "int", value, start, end };
}

/**
 * @param {number} value
 * @param {number} start
 * @param {number} [end]
 * @returns {FloatLiteralNode}
 */
export function createFloatLiteralNode(value, start, end) {
    return end === undefined
        ? { type: "float", value, start }
        : { type: "float", value, start, end };
}

/**
 * @param {boolean} value
 * @param {number} start
 * @param {number} [end]
 * @returns {BooleanLiteralNode}
 */
export function createBooleanLiteralNode(value, start, end) {
    return end === undefined
        ? { type: "boolean", value, start }
        : { type: "boolean", value, start, end };
}

/**
 * @param {number} start
 * @param {number} [end]
 * @returns {NullLiteralNode}
 */
export function createNullLiteralNode(start, end) {
    return end === undefined ? { type: "null", start } : { type: "null", start, end };
}

/**
 * @param {StringChunk[]} chunks
 * @param {boolean} isMulti
 * @param {number} start
 * @param {number} [end]
 * @returns {StringLiteralNode}
 */
export function createStringLiteralNode(chunks, isMulti, start, end) {
    return end === undefined
        ? { type: "string", chunks, isMulti, start }
        : { type: "string", chunks, isMulti, start, end };
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} [end]
 * @returns {TextChunk}
 */
export function createTextChunk(text, start, end) {
    return end === undefined
        ? { type: "textChunk", text, start }
        : { type: "textChunk", text, start, end };
}

/**
 * @param {Expression} value
 * @param {number} start
 * @param {number} [end]
 * @returns {EmbeddedValueChunk}
 */
export function createEmbeddedValueChunk(value, start, end) {
    return end === undefined
        ? { type: "embeddedValueChunk", value, start }
        : { type: "embeddedValueChunk", value, start, end };
}

/**
 * @param {string} value
 * @param {number} start
 * @param {number} [end]
 * @returns {EscapeSequenceChunk}
 */
export function createEscapeSequenceChunk(value, start, end) {
    return end === undefined
        ? { type: "escapeSequenceChunk", value, start }
        : { type: "escapeSequenceChunk", value, start, end };
}

/**
 * @param {KeyComponent[]} segments
 * @param {number} start
 * @param {number} [end]
 * @returns {VariablePathNode}
 */
export function createVariablePathNode(segments, start, end) {
    return end === undefined
        ? { type: "variable", segments, start }
        : { type: "variable", segments, start, end };
}

/**
 * @param {string} name
 * @param {ModifierNode["args"]} args
 * @param {number} start
 * @param {number} [end]
 * @returns {ModifierNode}
 */
export function createModifierNode(name, args, start, end) {
    return end === undefined
        ? { type: "modifier", name, args, start }
        : { type: "modifier", name, args, start, end };
}

/**
 * @param {ResolverBranchNode[]} branches
 * @param {number} start
 * @param {number} [end]
 * @returns {ResolverNode}
 */
export function createResolverNode(branches, start, end) {
    return end === undefined
        ? { type: "resolver", branches, start }
        : { type: "resolver", branches, start, end };
}

/**
 * @param {ResolverBranchNode["value"]} value
 * @param {ResolverBranchNode["condition"] | undefined} condition
 * @param {number} start
 * @param {number} [end]
 * @returns {ResolverBranchNode}
 */
export function createResolverBranchNode(value, condition, start, end) {
    if (condition === undefined) {
        return end === undefined
            ? { type: "resolverBranch", value, start }
            : { type: "resolverBranch", value, start, end };
    }

    return end === undefined
        ? { type: "resolverBranch", condition, value, start }
        : { type: "resolverBranch", condition, value, start, end };
}

/**
 * @param {string} name
 * @param {number} start
 * @param {number} [end]
 * @returns {IdentifierNode}
 */
export function createIdentifierNode(name, start, end) {
    return end === undefined
        ? { type: "identifier", name, start }
        : { type: "identifier", name, start, end };
}

/**
 * @param {string} name
 * @param {boolean} isConstant
 * @param {number} start
 * @param {number} [end]
 * @returns {VariableKeyComponent}
 */
export function createVariableKeyComponent(name, isConstant, start, end) {
    return end === undefined
        ? { type: "variableKey", name, isConstant, start }
        : { type: "variableKey", name, isConstant, start, end };
}

/**
 * @param {number} index
 * @param {number} start
 * @param {number} [end]
 * @returns {IndexKeyComponent}
 */
export function createIndexKeyComponent(index, start, end) {
    return end === undefined
        ? { type: "indexKey", index, start }
        : { type: "indexKey", index, start, end };
}

/**
 * @param {number} start
 * @param {number} [end]
 * @returns {BadStatement}
 */
export function createBadStatement(start, end) {
    return end === undefined
        ? { type: "badStatement", start }
        : { type: "badStatement", start, end };
}

/**
 * @param {number} start
 * @param {number} [end]
 * @returns {BadExpression}
 */
export function createBadExpression(start, end) {
    return end === undefined
        ? { type: "badExpression", start }
        : { type: "badExpression", start, end };
}
