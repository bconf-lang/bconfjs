import type { DocumentNode } from "../ast/index.d.ts";

import type { EvaluationResult, EvaluatorOpts, FileLoader, ResolvedObject } from "./types.d.ts";

export type * from "./types.d.ts";

/** File loader used by `@import` when no `loadFile` option is given. */
export declare const defaultFileLoader: FileLoader;

/**
 * Evaluates a parsed document and returns the plain value and the variables exported with
 * `@export`.
 */
export declare function evaluate<T extends object = ResolvedObject>(
    document: DocumentNode,
    opts?: EvaluatorOpts,
): Promise<EvaluationResult<T>>;

/**
 * Loads a bconf file through the file loader, then parses and evaluates it. Returns the plain value
 * and the variables exported with `@export`.
 */
export declare function load<T extends object = ResolvedObject>(
    specifier: string,
    opts?: EvaluatorOpts,
): Promise<EvaluationResult<T>>;
