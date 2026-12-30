import type {
    BconfErrorOptions,
    Diagnostic,
    ErrorCode,
    RelatedInformation,
    SourceLocation,
} from "./diagnostics/types.d.ts";
import type { DirectiveFn, EvaluatorOpts, ModifierFn, ResolvedObject } from "./eval/types.d.ts";

export {
    BlockValue,
    FloatValue,
    fromPlain,
    isSensitive,
    readItem,
    readKey,
    shownText,
    toPlain,
    typeOf,
    unmark,
    writeValue,
} from "./eval/values.js";
export type * from "./public-types.d.ts";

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

// The built-in modifiers, for the `modifiers` option.
export declare const ref: ModifierFn;
export declare const defined: ModifierFn;
export declare const env: ModifierFn;
export declare const string: ModifierFn;
export declare const number: ModifierFn;
export declare const int: ModifierFn;
export declare const float: ModifierFn;
export declare const bool: ModifierFn;
export declare const eq: ModifierFn;
export declare const lt: ModifierFn;
export declare const gt: ModifierFn;
export declare const not: ModifierFn;
export declare const all: ModifierFn;
export declare const some: ModifierFn;
export declare const coalesce: ModifierFn;
export declare const contains: ModifierFn;
export declare const len: ModifierFn;
export declare const keys: ModifierFn;
export declare const values: ModifierFn;
export declare const entries: ModifierFn;
export declare const trim: ModifierFn;
export declare const lower: ModifierFn;
export declare const upper: ModifierFn;
export declare const min: ModifierFn;
export declare const max: ModifierFn;
export declare const clamp: ModifierFn;

// The built-in directives, for the `directives` option. Their names in bconf have no suffix.
export declare const bconfDirective: DirectiveFn;
export declare const importDirective: DirectiveFn;
export declare const exportDirective: DirectiveFn;
export declare const typeDirective: DirectiveFn;
export declare const schemaDirective: DirectiveFn;
export declare const declareDirective: DirectiveFn;

/** `@type`, `@schema` and `@declare`, to spread into the `directives` option. */
export declare const allTypeDirectives: Readonly<
    Record<"type" | "schema" | "declare", DirectiveFn>
>;

/** Has no modifiers or directives other than the ones in the options. */
declare const bconf: Readonly<Bconf>;

export default bconf;
