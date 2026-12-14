import type { DocumentNode } from "./parser/ast.d.ts";
import type { EvaluatorOpts, ResolvedObject } from "./eval/index.d.ts";

export { BconfError } from "./diagnostics/index.js";
export type {
    Diagnostic,
    ErrorCode,
    ErrorParams,
    RelatedInformation,
    SourceLocation,
} from "./diagnostics/index.js";
export type {
    DirectiveContext,
    DirectiveFn,
    DirectiveResult,
    EvaluatedValue,
    FileLoader,
    FunctionContext,
    LoadedFile,
    ModifierContext,
    ModifierFn,
    ResolvedObject,
    ResolvedValue,
    EvaluatorOpts,
} from "./eval/index.d.ts";

/** Options for `bconf.parse`. */
export type ParseOpts = {
    /** Attached to error locations and remembered by the parsed document. */
    filename?: string | URL | undefined;
};

export interface Bconf {
    /** Parses source text into a document. Throws a `BconfError` on the first syntax error. */
    parse(source: string, opts?: ParseOpts): DocumentNode;

    /**
     * Evaluates a parsed document and returns a plain value. `@import` uses `opts.loadFile`, or the
     * default loader for the current environment when it is omitted. Pass `null` to disallow file
     * access.
     */
    evaluate<T extends object = ResolvedObject>(
        document: DocumentNode,
        opts?: EvaluatorOpts,
    ): Promise<T>;

    /** Loads a bconf file through the file loader, then parses and evaluates it. */
    load<T extends object = ResolvedObject>(
        specifier: string | URL,
        opts?: EvaluatorOpts,
    ): Promise<T>;
}

declare const bconf: Readonly<Bconf>;

export default bconf;
