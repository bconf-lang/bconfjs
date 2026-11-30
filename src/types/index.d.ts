import type { DocumentNode } from "./ast.js";
import type { EvaluatorOpts } from "./options.js";
import type { ResolvedValue } from "./evaluation.js";

export {
    BconfError,
    ErrorCode,
    EvaluationError,
    formatDiagnostic,
    LexError,
    ParseError,
} from "./errors.js";
export type { ErrorCodeValue, ErrorOptions } from "./errors.js";
export type { Diagnostic, ErrorParams, RelatedInformation, SourceLocation } from "./diagnostics.js";
export type {
    DirectiveFn,
    DirectiveResult,
    EvaluatedValue,
    EvaluationContext,
    FileLoader,
    LoadedFile,
    ModifierFn,
    ResolvedValue,
} from "./evaluation.js";
export type { DocumentNode } from "./ast.js";
export type { EvaluatorOpts } from "./options.js";

export interface ParseOptions {
    /** Filename attached to any error location. */
    filename?: string | undefined;
}

export interface Bconf {
    /**
     * Parses source text into a document. Throws a `LexError` or `ParseError` on the first syntax
     * error.
     */
    parse(source: string, opts?: ParseOptions): DocumentNode;

    /**
     * Evaluates a parsed document. `@import` and `@extends` use `opts.loadFile`, or the default
     * loader for the current environment when it is omitted. Pass `null` to disallow file access.
     */
    evaluate(document: DocumentNode, opts?: EvaluatorOpts): Promise<ResolvedValue>;

    /** Loads a file through the file loader, then parses and evaluates it. */
    load(specifier: string, opts?: EvaluatorOpts): Promise<ResolvedValue>;
}

declare const bconf: Readonly<Bconf>;

export default bconf;
