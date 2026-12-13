import type {
    ArrayLiteralNode,
    BlockLiteralNode,
    BooleanLiteralNode,
    DocumentNode,
    Expression,
    FloatLiteralNode,
    IdentifierNode,
    IntLiteralNode,
    NullLiteralNode,
    Statement,
    StringLiteralNode,
} from "../ast/index.d.ts";
import type { RelatedInformation, SourceLocation } from "../diagnostics/index.d.ts";

export type MaybePromise<T> = T | Promise<T>;

export type EvaluatedValue =
    | StringLiteralNode
    | IntLiteralNode
    | FloatLiteralNode
    | BooleanLiteralNode
    | NullLiteralNode
    | ArrayLiteralNode
    | BlockLiteralNode;

export type ResolvedObject = { [key: string]: ResolvedValue };

export type ResolvedValue = string | number | boolean | null | ResolvedValue[] | ResolvedObject;

export type LoadedFile = {
    id: string;
    source: string;
};

export type FileLoader = (specifier: string, from: string | undefined) => MaybePromise<LoadedFile>;

export type EvaluationState = Record<string, unknown>;

/**
 * Context passed to custom modifiers and directives.
 *
 * `evaluate` and `resolve` evaluate an expression node in the current scope. `lookup` reads a key
 * path from the document root and returns a plain JavaScript value.
 */
export type EvaluationContext = {
    loc: SourceLocation;
    env: Record<string, string | undefined>;
    state: EvaluationState;
    filename: string | undefined;
    fail(message: string, opts?: { related?: RelatedInformation[]; cause?: unknown }): never;
    evaluate(node: Expression): Promise<EvaluatedValue>;
    resolve(node: Expression): Promise<EvaluatedValue>;
    lookup(path: string): Promise<ResolvedValue | undefined>;
};

export type ExportedVariable = {
    value: EvaluatedValue;
    isConstant: boolean;
};

/** An evaluated file, before conversion to plain values. */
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

declare const builtin: unique symbol;

/**
 * A built-in modifier. It can be registered under another name, but not called directly, because it
 * depends on evaluator internals.
 */
export type BuiltinModifier = { readonly [builtin]: "modifier" };

/**
 * A built-in directive. It can be registered under another name, but not called directly, because
 * it depends on evaluator internals.
 */
export type BuiltinDirective = { readonly [builtin]: "directive" };

export type EvaluatorOpts = {
    filename?: string;
    env?: Record<string, string | undefined>;
    state?: EvaluationState;
    /**
     * Loads bconf files for `@import` and `bconf.load`. Omit to use the default loader for the
     * current environment, or pass `null` to disallow file access entirely.
     */
    loadFile?: FileLoader | null;
    modifiers?: Record<string, ModifierFn | BuiltinModifier>;
    directives?: Record<string, DirectiveFn | BuiltinDirective>;
};
