import type { DocumentNode } from "../ast/index.d.ts";
import type { SourceLocation } from "../diagnostics/index.d.ts";

import type {
    DirectiveFn,
    EvaluatorOpts,
    ExportedVariable,
    FileEvaluation,
    FileLoader,
    ModifierFn,
    ResolvedValue,
} from "./types.d.ts";

export type * from "./types.d.ts";

export declare const builtinDirectives: Readonly<Record<string, DirectiveFn>>;
export declare const builtinModifiers: Readonly<Record<string, ModifierFn>>;
export declare const defaultFileLoader: FileLoader;

export declare class Evaluator {
    constructor(opts?: EvaluatorOpts);

    readonly exports: ReadonlyMap<string, ExportedVariable>;

    evaluate(document: DocumentNode): Promise<ResolvedValue>;

    load<T extends Record<string, unknown>>(specifier: string): Promise<T>;

    evaluateFile(specifier: string, loc?: SourceLocation): Promise<FileEvaluation>;
}

export declare function evaluate(
    document: DocumentNode,
    opts?: EvaluatorOpts,
): Promise<ResolvedValue>;

export declare function load<T extends Record<string, unknown>>(
    specifier: string,
    opts?: EvaluatorOpts,
): Promise<T>;
