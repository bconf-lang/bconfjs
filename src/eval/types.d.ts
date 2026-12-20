import type {
    ArrayLiteralNode,
    BlockLiteralNode,
    BooleanLiteralNode,
    DirectiveNode,
    DocumentNode,
    Expression,
    FloatLiteralNode,
    IntLiteralNode,
    ModifierNode,
    NullLiteralNode,
    SpreadNode,
    Statement,
    StringLiteralNode,
    WordNode,
} from "../parser/ast.d.ts";
import type { RelatedInformation, SourceLocation } from "../diagnostics/index.d.ts";
import type { ErrorCode } from "../diagnostics/types.d.ts";
import type { ArrayValue, BlockValue, FloatValue } from "./values.js";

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

/**
 * An evaluated value. Integers are numbers, or bigints if a number cannot hold them exactly. Floats
 * are kept apart from them, and variables live on blocks only.
 */
export type Value =
    | string
    | number
    | bigint
    | boolean
    | null
    | FloatValue
    | ArrayValue
    | BlockValue;

/** A runtime value, or plain JavaScript that is converted to one. */
export type ValueInput = Value | readonly ValueInput[] | { readonly [key: string]: ValueInput };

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
    /** The call. */
    readonly node: ModifierNode | DirectiveNode;
    /** Source location of the call. */
    loc: SourceLocation;
    /** The `env` option. */
    env: Record<string, string | undefined>;
    /** The mutable `state` option. */
    state: EvaluationState;
    /** Filename of the document being evaluated. */
    filename: string | undefined;
    /** Throws a `BconfError`, by default with code `"eval.custom"` at the call. */
    fail(
        message: string,
        opts?: {
            code?: ErrorCode;
            at?: { start: number };
            related?: RelatedInformation[];
            cause?: unknown;
        },
    ): never;
    /**
     * Reads a key path from the document root, or returns `undefined` when it does not exist. `at`
     * is the argument the path came from; when it is a string literal, errors point inside it.
     */
    lookup(
        path: string,
        opts?: { at?: Expression | SpreadNode | WordNode },
    ): Promise<Value | undefined>;
    /** Evaluates an expression, word, or document and returns the evaluated node. */
    evaluate(node: Expression | WordNode | DocumentNode): Promise<EvaluatedValue>;
    /** Evaluates an expression, word, or document and returns its runtime value. */
    resolve(node: Expression | WordNode | DocumentNode): Promise<Value>;
    /** Converts a runtime value or plain JavaScript value to an evaluated node. */
    toNode(value: ValueInput): EvaluatedValue;
    /**
     * Loads and evaluates a file relative to the calling document. When the loader fails, it throws
     * `eval.file-load-failed`, or with `optional` resolves to `undefined`. Other errors, including
     * those from files it imports, are always thrown.
     */
    load(specifier: string): Promise<ImportedFile>;
    load(specifier: string, opts: { optional?: boolean }): Promise<ImportedFile | undefined>;
    /**
     * Logs a warning at the call through the `logger` option. `once` logs a given message only the
     * first time per evaluation, imports included.
     */
    warn(message: string, opts?: { once?: boolean }): void;
    /** Adds a variable, including its `$`, to the document's exports. */
    export(name: string, value: ValueInput): void;
    /**
     * Runs `callback` once the whole evaluation has finished, imports included, with the block the
     * call is in, in its final state. The block is never frozen in place or shared, so that a copy
     * of it cannot change what the callback sees. Errors thrown through `fail` keep the filename of
     * the call.
     */
    after(callback: (block: BlockValue) => void): void;
    /**
     * A context for a new, private block nested in the calling scope. It sees the variables
     * declared in it, and nothing of it reaches the document.
     */
    scoped(): ScopedContext;
};

/** A context for a private block, which `run` fills with statements. */
export type ScopedContext = FunctionContext & {
    /** Evaluates statements into the private block, such as `$name = value`. */
    run(statements: Statement[]): Promise<void>;
};

/** A file evaluated by `FunctionContext.load`. */
export type ImportedFile = { block: BlockValue; exports: ReadonlyMap<string, Value> };

/** What a document evaluates to. */
export type Evaluation<T extends object = ResolvedObject> = {
    result: T;
    /** Variables the document exports. */
    exports: ReadonlyMap<string, ResolvedValue>;
};

/**
 * A custom modifier. Arguments are runtime values. The return value can be a runtime value or a
 * plain JavaScript value, which is converted.
 */
export type ModifierFn = (args: Value[], ctx: FunctionContext) => MaybePromise<ValueInput>;

export type DirectiveResult = EvaluatedValue | DocumentNode | Value | undefined;

/**
 * A custom directive. Its arguments are AST nodes. The result can be a runtime value or an AST
 * node: a node takes the place of the call, and a document counts as a block. A node can contain
 * dynamic values, which are resolved in the calling scope, but it cannot be one itself.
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
