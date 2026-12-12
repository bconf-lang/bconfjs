import type { BlockLiteralNode, Expression, IdentifierNode } from "../ast/index.d.ts";
import type { SourceLocation } from "../diagnostics/index.d.ts";
import type {
    DirectiveResult,
    EvaluatedValue,
    FileEvaluation,
    FunctionContext,
    MaybePromise,
} from "./types.d.ts";

/** Context passed to the built-in modifiers and directives, which need evaluator internals. */
export type BuiltinContext = Pick<FunctionContext, "loc" | "env"> & {
    /** Start offset of the call, where nodes created by a built-in are located. */
    start: number;
    /** Evaluates an expression in the calling scope and returns the evaluated node. */
    evaluate(node: Expression): Promise<EvaluatedValue>;
    evaluateFile(specifier: string): Promise<FileEvaluation>;
    exportVariable(name: string, start?: number): void;
    runVariableDeclarations(block: BlockLiteralNode): Promise<void>;
    lookupNode(path: string): Promise<EvaluatedValue | undefined>;
};

export type BuiltinModifierFn = (
    args: EvaluatedValue[],
    ctx: BuiltinContext,
) => MaybePromise<EvaluatedValue>;

export type BuiltinDirectiveFn = (
    args: (IdentifierNode | Expression)[],
    ctx: BuiltinContext,
) => MaybePromise<DirectiveResult>;
