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
    /** Text or UTF-8 bytes. Bytes are decoded strictly, so invalid UTF-8 is an error. */
    source: string | Uint8Array;
};

export type FileLoader = (specifier: string, from: string | undefined) => MaybePromise<LoadedFile>;

export type EvaluationState = Record<string, unknown>;

/**
 * Members shared by every custom modifier and directive context.
 *
 * `lookup` reads a key path from the document root and returns a plain JavaScript value.
 */
export type FunctionContext = {
    /** Source location of the call. */
    loc: SourceLocation;
    /** The `env` option. */
    env: Record<string, string | undefined>;
    /** The mutable `state` option. */
    state: EvaluationState;
    /** Filename of the document being evaluated. */
    filename: string | undefined;
    /** Throws a `BconfError` with code `"eval.custom"`. */
    fail(message: string, opts?: { related?: RelatedInformation[]; cause?: unknown }): never;
    /** Reads a key path from the document root, or returns `undefined` when it does not exist. */
    lookup(path: string): Promise<ResolvedValue | undefined>;
};

/**
 * Context passed to custom modifiers.
 *
 * `args` holds the evaluated argument nodes. Use it when a modifier needs the int/float distinction
 * or argument locations.
 */
export type ModifierContext = FunctionContext & {
    args: EvaluatedValue[];
};

/**
 * Context passed to custom directives.
 *
 * Directives receive raw argument nodes and return nodes. `evaluate` and `resolve` evaluate a node
 * in the calling scope; `toNode` converts a plain value to a node that starts at the call
 * location.
 */
export type DirectiveContext = FunctionContext & {
    /** Evaluates an expression in the calling scope and returns the evaluated node. */
    evaluate(node: Expression): Promise<EvaluatedValue>;
    /** Evaluates an expression in the calling scope and returns the plain value. */
    resolve(node: Expression): Promise<ResolvedValue>;
    /** Converts a plain value to an evaluated node that starts at the call location. */
    toNode(value: ResolvedValue): EvaluatedValue;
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

/** A custom modifier. Arguments and the return value are plain JavaScript values. */
export type ModifierFn = (
    args: ResolvedValue[],
    ctx: ModifierContext,
) => MaybePromise<ResolvedValue>;

export type DirectiveResult = EvaluatedValue | DocumentNode | undefined;

/**
 * A custom directive. Its arguments and result are AST nodes. The result takes the place of the
 * call, and a document counts as a block. It can contain dynamic values, which are resolved in the
 * calling scope, but it cannot be one itself.
 */
export type DirectiveFn = (
    args: (IdentifierNode | Expression)[],
    ctx: DirectiveContext,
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
    filename?: string | URL;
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
