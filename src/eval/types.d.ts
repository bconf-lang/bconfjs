import type {
    ArrayLiteralNode,
    BlockLiteralNode,
    BooleanLiteralNode,
    DocumentNode,
    Expression,
    FloatLiteralNode,
    IntLiteralNode,
    NullLiteralNode,
    StringLiteralNode,
    WordNode,
} from "../parser/ast.d.ts";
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

/** Integers are `bigint` values if a `number` cannot hold them exactly. */
export type ResolvedValue =
    | string
    | number
    | bigint
    | boolean
    | null
    | ResolvedValue[]
    | ResolvedObject;

export type LoadedFile = {
    /**
     * Absolute path or URL of the file. Imports in the file resolve from it, and an `http:` or
     * `https:` URL makes the file remote, so that it cannot import local files.
     */
    id: string;
    /** Text or UTF-8 bytes. Bytes are decoded strictly, so invalid UTF-8 is an error. */
    source: string | Uint8Array;
};

/**
 * `specifier` is the path or `file:` URL as written in the `@import`, or the full URL of a remote
 * file. `from` is the filename of the document that contains it.
 */
export type FileLoader = (specifier: string, from: string | undefined) => MaybePromise<LoadedFile>;

export type EvaluationState = Record<string, unknown>;

/** Where warnings and other messages are sent. Missing methods are not called. */
export type Logger = {
    debug?: (message: string) => void;
    info?: (message: string) => void;
    warn?: (message: string) => void;
    error?: (message: string) => void;
};

/** Context passed to custom modifiers and directives. Nodes are evaluated in the calling scope. */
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
    /** Evaluates an expression, word, or document and returns the evaluated node. */
    evaluate(node: Expression | WordNode | DocumentNode): Promise<EvaluatedValue>;
    /** Evaluates an expression, word, or document and returns the plain value. */
    resolve(node: Expression | WordNode | DocumentNode): Promise<ResolvedValue>;
    /** Converts a plain value to an evaluated node that starts at the call location. */
    toNode(value: ResolvedValue): EvaluatedValue;
};

/** What a document evaluates to. */
export type Evaluation<T extends object = ResolvedObject> = {
    result: T;
    /** Variables the document exports. */
    exports: ReadonlyMap<string, ResolvedValue>;
};

/** A custom modifier. Arguments and the return value are plain JavaScript values. */
export type ModifierFn = (
    args: ResolvedValue[],
    ctx: FunctionContext,
) => MaybePromise<ResolvedValue>;

export type DirectiveResult = EvaluatedValue | DocumentNode | undefined;

/**
 * A custom directive. Its arguments and result are AST nodes. The result takes the place of the
 * call, and a document counts as a block. It can contain dynamic values, which are resolved in the
 * calling scope, but it cannot be one itself.
 */
export type DirectiveFn = (
    args: (WordNode | Expression)[],
    ctx: FunctionContext,
) => MaybePromise<DirectiveResult>;

/**
 * A custom directive definition. `discardable` lets the directive's result be dropped without being
 * evaluated when the directive is used as a statement.
 */
export type DirectiveDefinition =
    | DirectiveFn
    | {
          run: DirectiveFn;
          discardable?: boolean;
      };

export type EvaluatorOpts = {
    filename?: string | URL;
    env?: Record<string, string | undefined>;
    state?: EvaluationState;
    /**
     * Loads bconf files for `@import` and `bconf.load`. Omit to use the default loader for the
     * current environment, or pass `null` to disallow file access entirely.
     */
    loadFile?: FileLoader | null;
    /**
     * How deep imports can nest: 1 allows imports, but not in the imported files. It does not limit
     * how many files one document imports.
     *
     * @default 20
     */
    maxImportDepth?: number;
    /** Receives warnings, such as an optional file that could not be loaded. */
    logger?: Logger;
    modifiers?: Record<string, ModifierFn>;
    directives?: Record<string, DirectiveDefinition>;
};
