import type { DocumentNode } from "../ast/index.d.ts";

import type {
    DirectiveFn,
    EvaluatorOpts,
    FileLoader,
    ModifierFn,
    ResolvedValue,
} from "./types.d.ts";

export type * from "./types.d.ts";
export { Evaluator } from "./evaluator.js";
export declare const builtinDirectives: Readonly<Record<string, DirectiveFn>>;
export declare const builtinModifiers: Readonly<Record<string, ModifierFn>>;
export declare const defaultFileLoader: FileLoader;
export declare function evaluate(
    document: DocumentNode,
    opts?: EvaluatorOpts,
): Promise<ResolvedValue>;

export declare function load<T extends Record<string, unknown>>(
    specifier: string,
    opts?: EvaluatorOpts,
): Promise<T>;
