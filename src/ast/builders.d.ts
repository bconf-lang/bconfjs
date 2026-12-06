/**
 * @import {SourceLocation} from "../types/diagnostics.js"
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
 * } from "./nodes.js"
 */
import type { SourceLocation } from "../diagnostics/diagnostics.js";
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
} from "./nodes.js";
/**
 * @param {Statement[]} body
 * @param {SourceLocation} loc
 * @returns {DocumentNode}
 */
export declare function createDocumentNode(body: Statement[], loc: SourceLocation): DocumentNode;
/**
 * @param {string} text
 * @param {SourceLocation} loc
 * @returns {CommentNode}
 */
export declare function createCommentNode(text: string, loc: SourceLocation): CommentNode;
/**
 * @param {KeyPathNode} path
 * @param {KeyValueNode["op"]} op
 * @param {Expression} value
 * @param {SourceLocation} loc
 * @returns {KeyValueNode}
 */
export declare function createKeyValueNode(
    path: KeyPathNode,
    op: KeyValueNode["op"],
    value: Expression,
    loc: SourceLocation,
): KeyValueNode;
/**
 * @param {string} name
 * @param {DirectiveNode["args"]} args
 * @param {SourceLocation} loc
 * @returns {DirectiveNode}
 */
export declare function createDirectiveNode(
    name: string,
    args: DirectiveNode["args"],
    loc: SourceLocation,
): DirectiveNode;
/**
 * @param {Expression} source
 * @param {SourceLocation} loc
 * @returns {SpreadNode}
 */
export declare function createSpreadNode(source: Expression, loc: SourceLocation): SpreadNode;
/**
 * @param {KeyComponent[]} segments
 * @param {SourceLocation} loc
 * @returns {KeyPathNode}
 */
export declare function createKeyPathNode(
    segments: KeyComponent[],
    loc: SourceLocation,
): KeyPathNode;
/**
 * @param {Statement[]} body
 * @param {SourceLocation} loc
 * @returns {BlockLiteralNode}
 */
export declare function createBlockLiteralNode(
    body: Statement[],
    loc: SourceLocation,
): BlockLiteralNode;
/**
 * @param {Expression[]} values
 * @param {SourceLocation} loc
 * @returns {ArrayLiteralNode}
 */
export declare function createArrayLiteralNode(
    values: Expression[],
    loc: SourceLocation,
): ArrayLiteralNode;
/**
 * @param {number} value
 * @param {SourceLocation} loc
 * @returns {IntLiteralNode}
 */
export declare function createIntLiteralNode(value: number, loc: SourceLocation): IntLiteralNode;
/**
 * @param {number} value
 * @param {SourceLocation} loc
 * @returns {FloatLiteralNode}
 */
export declare function createFloatLiteralNode(
    value: number,
    loc: SourceLocation,
): FloatLiteralNode;
/**
 * @param {boolean} value
 * @param {SourceLocation} loc
 * @returns {BooleanLiteralNode}
 */
export declare function createBooleanLiteralNode(
    value: boolean,
    loc: SourceLocation,
): BooleanLiteralNode;
/**
 * @param {SourceLocation} loc
 * @returns {NullLiteralNode}
 */
export declare function createNullLiteralNode(loc: SourceLocation): NullLiteralNode;
/**
 * @param {StringChunk[]} chunks
 * @param {boolean} isMulti
 * @param {SourceLocation} loc
 * @returns {StringLiteralNode}
 */
export declare function createStringLiteralNode(
    chunks: StringChunk[],
    isMulti: boolean,
    loc: SourceLocation,
): StringLiteralNode;
/**
 * @param {string} text
 * @param {SourceLocation} loc
 * @returns {TextChunk}
 */
export declare function createTextChunk(text: string, loc: SourceLocation): TextChunk;
/**
 * @param {Expression} value
 * @param {SourceLocation} loc
 * @returns {EmbeddedValueChunk}
 */
export declare function createEmbeddedValueChunk(
    value: Expression,
    loc: SourceLocation,
): EmbeddedValueChunk;
/**
 * @param {string} value
 * @param {SourceLocation} loc
 * @returns {EscapeSequenceChunk}
 */
export declare function createEscapeSequenceChunk(
    value: string,
    loc: SourceLocation,
): EscapeSequenceChunk;
/**
 * @param {KeyComponent[]} segments
 * @param {SourceLocation} loc
 * @returns {VariablePathNode}
 */
export declare function createVariablePathNode(
    segments: KeyComponent[],
    loc: SourceLocation,
): VariablePathNode;
/**
 * @param {string} name
 * @param {Expression[]} args
 * @param {SourceLocation} loc
 * @returns {ModifierNode}
 */
export declare function createModifierNode(
    name: string,
    args: Expression[],
    loc: SourceLocation,
): ModifierNode;
/**
 * @param {ResolverBranchNode[]} branches
 * @param {SourceLocation} loc
 * @returns {ResolverNode}
 */
export declare function createResolverNode(
    branches: ResolverBranchNode[],
    loc: SourceLocation,
): ResolverNode;
/**
 * @param {ResolverBranchNode["value"]} value
 * @param {SourceLocation} loc
 * @param {ResolverBranchNode["condition"]} [condition]
 * @returns {ResolverBranchNode}
 */
export declare function createResolverBranchNode(
    value: ResolverBranchNode["value"],
    loc: SourceLocation,
    condition?: ResolverBranchNode["condition"],
): ResolverBranchNode;
/**
 * @param {string} name
 * @param {SourceLocation} loc
 * @returns {IdentifierNode}
 */
export declare function createIdentifierNode(name: string, loc: SourceLocation): IdentifierNode;
/**
 * @param {string} name
 * @param {boolean} isConstant
 * @param {SourceLocation} loc
 * @returns {VariableKeyComponent}
 */
export declare function createVariableKeyComponent(
    name: string,
    isConstant: boolean,
    loc: SourceLocation,
): VariableKeyComponent;
/**
 * @param {number} index
 * @param {SourceLocation} loc
 * @returns {IndexKeyComponent}
 */
export declare function createIndexKeyComponent(
    index: number,
    loc: SourceLocation,
): IndexKeyComponent;
/**
 * @param {SourceLocation} loc
 * @returns {BadStatement}
 */
export declare function createBadStatement(loc: SourceLocation): BadStatement;
/**
 * @param {SourceLocation} loc
 * @returns {BadExpression}
 */
export declare function createBadExpression(loc: SourceLocation): BadExpression;
