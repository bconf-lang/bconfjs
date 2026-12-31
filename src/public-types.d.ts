/** The types that `bconfjs` and `bconfjs/core` both export. */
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
export type { Item, MarkedValue } from "./eval/values.js";
