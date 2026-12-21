import type { EvaluatorOpts, ResolvedObject } from "./eval/index.d.ts";

export { BconfError } from "./diagnostics/index.js";
export type {
    Diagnostic,
    ErrorCode,
    RelatedInformation,
    Severity,
    SourceLocation,
} from "./diagnostics/index.js";
export type {
    DirectiveDefinition,
    DirectiveFn,
    DirectiveResult,
    EvaluatedValue,
    FileLoader,
    FunctionContext,
    ImportedFile,
    LoadedFile,
    Logger,
    ModifierFn,
    ResolvedObject,
    ResolvedValue,
    ScopedContext,
    EvaluatorOpts,
} from "./eval/index.d.ts";

export interface Bconf {
    /**
     * Parses and evaluates bconf text. `opts.filename` is where the text comes from: errors name
     * it, and relative imports resolve from it.
     */
    parse<T extends object = ResolvedObject>(source: string, opts?: EvaluatorOpts): Promise<T>;

    /** Loads a bconf file through the file loader, then parses and evaluates it. */
    load<T extends object = ResolvedObject>(
        specifier: string | URL,
        opts?: EvaluatorOpts,
    ): Promise<T>;
}

declare const bconf: Readonly<Bconf>;

export default bconf;
