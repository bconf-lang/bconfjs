import type { BlockLiteralNode, Expression, IdentifierNode } from "../ast/index.d.ts";
import type { SourceLocation } from "../diagnostics/index.d.ts";
import type {
    DirectiveResult,
    EvaluatedValue,
    EvaluationContext,
    ExportedVariable,
    MaybePromise,
} from "./types.d.ts";

export type FileEvaluation = {
    root: BlockLiteralNode;
    exports: ReadonlyMap<string, ExportedVariable>;
};

/** Context passed to the built-in modifiers and directives, which need evaluator internals. */
export type BuiltinContext = EvaluationContext & {
    evaluateFile(specifier: string): Promise<FileEvaluation>;
    exportVariable(name: string, loc?: SourceLocation): void;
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
