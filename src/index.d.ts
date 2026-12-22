import type {
    BconfErrorOptions,
    Diagnostic,
    ErrorCode,
    RelatedInformation,
    SourceLocation,
} from "./diagnostics/types.d.ts";
import type { EvaluatorOpts, ResolvedObject } from "./eval/types.d.ts";

export { BlockValue, FloatValue, fromPlain, toPlain, typeOf } from "./eval/values.js";
export type {
    Diagnostic,
    ErrorCode,
    RelatedInformation,
    Severity,
    SourceLocation,
} from "./diagnostics/types.d.ts";
export type {
    DirectiveDefinition,
    DirectiveFn,
    DirectiveResult,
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
    Value,
    ValueInput,
} from "./eval/types.d.ts";

/**
 * Base class for every error produced by bconf.
 *
 * `reason` describes the problem, and `message` adds where it is.
 */
export declare class BconfError extends Error {
    code: ErrorCode;
    readonly reason: string;
    loc: SourceLocation | undefined;
    filename: string | undefined;
    related: RelatedInformation[] | undefined;
    constructor(code: ErrorCode, reason: string, opts?: BconfErrorOptions);
    toDiagnostic(): Diagnostic;
}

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
