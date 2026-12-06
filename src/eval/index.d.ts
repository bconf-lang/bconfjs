import type {
    ArrayLiteralNode,
    BlockLiteralNode,
    BooleanLiteralNode,
    DocumentNode,
    Expression,
    FloatLiteralNode,
    IdentifierNode,
    IntLiteralNode,
    KeyPathNode,
    NullLiteralNode,
    Statement,
    StringLiteralNode,
} from "../ast/nodes.d.ts";

import { Evaluator } from "./evaluator.js";

export type EvaluatorOpts = {
    filename?: string;
    env?: Record<string, string | undefined>;
    state?: EvaluationState;
    /**
     * Resolves `@import` and `load()` specifiers. Omit to use the default loader for the current
     * environment, or pass `null` to disallow file access entirely.
     */
    loadFile?: FileLoader | null;
    modifiers?: Record<string, ModifierFn>;
    directives?: Record<string, DirectiveFn>;
};

export declare function evaluate(
    document: DocumentNode,
    opts?: EvaluatorOpts,
): Promise<ResolvedValue>;

export declare function load<T extends Record<string, unknown>>(
    specifier: string,
    opts?: EvaluatorOpts,
): Promise<T>;

export { Evaluator };

import type {
    ErrorParams,
    RelatedInformation,
    SourceLocation,
} from "../diagnostics/diagnostics.d.ts";
import type { ErrorCodeValue } from "../diagnostics/constants.js";
import type { EvaluationError } from "../diagnostics/errors.js";

export type MaybePromise<T> = T | Promise<T>;

export type EvaluatedValue =
    | StringLiteralNode
    | IntLiteralNode
    | FloatLiteralNode
    | BooleanLiteralNode
    | NullLiteralNode
    | ArrayLiteralNode
    | BlockLiteralNode;

export type ResolvedValue =
    | string
    | number
    | boolean
    | null
    | ResolvedValue[]
    | { [key: string]: ResolvedValue };

export type LoadedFile = {
    id: string;
    source: string;
};

export type FileLoader = (specifier: string, from: string | undefined) => MaybePromise<LoadedFile>;

export type EvaluationState = Record<string, unknown>;

export type EvaluationContext = {
    loc: SourceLocation;
    env: Record<string, string | undefined>;
    state: EvaluationState;
    filename: string | undefined;
    fail(message: string): never;
    fail(error: EvaluationError): never;
    fail(
        code: ErrorCodeValue,
        params?: ErrorParams,
        opts?: { hint?: string; related?: RelatedInformation[]; cause?: unknown },
    ): never;
    evaluate(node: Expression): Promise<EvaluatedValue>;
    resolve(node: Expression): Promise<EvaluatedValue>;
    resolveKeyPath(path: KeyPathNode | string): Promise<EvaluatedValue>;
    hasKeyPath(path: KeyPathNode | string): Promise<boolean>;
    loadFile(specifier: string): Promise<LoadedFile>;
    evaluateFile(specifier: string): Promise<FileEvaluation>;
    runVariableDeclarations(block: BlockLiteralNode): Promise<void>;
    getVariable(name: string): ExportedVariable | undefined;
    exportVariable(name: string, loc?: SourceLocation): void;
    getExportedVariables(): ReadonlyMap<string, ExportedVariable>;
};

export type ExportedVariable = {
    value: EvaluatedValue;
    isConstant: boolean;
};

export type FileEvaluation = {
    root: BlockLiteralNode;
    exports: ReadonlyMap<string, ExportedVariable>;
};

export type ModifierFn = (
    args: EvaluatedValue[],
    ctx: EvaluationContext,
) => MaybePromise<EvaluatedValue>;

export type DirectiveResult = Statement | Expression | DocumentNode | undefined;

export type DirectiveFn = (
    args: (IdentifierNode | Expression)[],
    ctx: EvaluationContext,
) => MaybePromise<DirectiveResult>;
