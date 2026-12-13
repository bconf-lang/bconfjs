import type { DocumentNode } from "../ast/index.d.ts";

import type {
    BuiltinDirective,
    BuiltinModifier,
    EvaluatorOpts,
    ExportedVariable,
    FileEvaluation,
    FileLoader,
    ResolvedObject,
} from "./types.d.ts";

export type * from "./types.d.ts";

/** Built-in directives by name, without the `@`. */
export declare const builtinDirectives: Readonly<Record<string, BuiltinDirective>>;
/** Built-in modifiers by name. */
export declare const builtinModifiers: Readonly<Record<string, BuiltinModifier>>;

/** File loader used by `@import` when no `loadFile` option is given. */
export declare const defaultFileLoader: FileLoader;

export declare class Evaluator {
    constructor(opts?: EvaluatorOpts);

    /** Exports of the most recent finished `evaluate` or `load` call. */
    readonly exports: ReadonlyMap<string, ExportedVariable>;

    /** Evaluates a parsed document and returns a plain value. Starts from an empty scope. */
    evaluate<T extends object = ResolvedObject>(document: DocumentNode): Promise<T>;

    /** Loads a bconf file through the file loader, then evaluates it. Returns a plain value. */
    load<T extends object = ResolvedObject>(specifier: string | URL): Promise<T>;

    /** Loads and parses a bconf file, then returns its evaluated root and exports. */
    evaluateFile(specifier: string): Promise<FileEvaluation>;
}
