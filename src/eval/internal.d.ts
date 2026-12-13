import type { BlockLiteralNode, Expression, IdentifierNode } from "../ast/index.d.ts";
import type { FunctionContext, MaybePromise } from "./types.d.ts";
import type { BlockValue, Value } from "./values.js";

/** An evaluated file that keeps runtime values, for built-ins such as `@import`. */
export type ImportedFile = {
    block: BlockValue;
    exports: ReadonlyMap<string, Value>;
};

/** Context passed to the built-in modifiers and directives, which need evaluator internals. */
export type BuiltinContext = Pick<FunctionContext, "loc" | "env"> & {
    /** Evaluates an expression in the calling scope. */
    evaluate(node: Expression): MaybePromise<Value>;
    evaluateFile(specifier: string): Promise<ImportedFile>;
    /** Evaluates an `@export` block and records its variables. */
    exportVariables(block: BlockLiteralNode): Promise<void>;
    /** Reads a key path from the document root, or returns `undefined` when it does not exist. */
    lookup(path: string): Promise<Value | undefined>;
};

export type BuiltinModifierFn = (args: Value[], ctx: BuiltinContext) => MaybePromise<Value>;

export type BuiltinDirectiveFn = (
    args: (IdentifierNode | Expression)[],
    ctx: BuiltinContext,
) => MaybePromise<BlockValue | undefined>;
