/**
 * @import {
 *   KeyComponent,
 *   KeyValueNode,
 *   StringLiteralNode
 * } from "./ast/nodes.d.ts"
 * @import {EvaluatedValue} from "./types/evaluation.js"
 */
import type { KeyComponent, KeyValueNode, StringLiteralNode } from "./ast/nodes.d.ts";
import type { EvaluatedValue } from "./types/evaluation.js";
export declare const VALID_INT_REGEX: RegExp;
export declare const VALID_NUMBER_REGEX: RegExp;
/**
 * @param {string} source
 * @returns {boolean}
 */
export declare function isFloatNumberSource(source: string): boolean;
/**
 * @param {string} source
 * @returns {number}
 */
export declare function parseNumericLiteral(source: string): number;
/**
 * @param {StringLiteralNode} value
 * @returns {string}
 */
export declare function stringValue(value: StringLiteralNode): string;
/**
 * @param {KeyComponent} component
 * @returns {string}
 */
export declare function keyComponentName(component: KeyComponent): string;
/**
 * @param {KeyValueNode} statement
 * @returns {boolean}
 */
export declare function isVariableShorthand(statement: KeyValueNode): boolean;
/**
 * @param {EvaluatedValue} value
 * @returns {string | undefined}
 */
export declare function primitiveToString(value: EvaluatedValue): string | undefined;
