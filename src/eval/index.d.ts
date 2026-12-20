import type { DocumentNode } from "../parser/ast.d.ts";

import type { Evaluation, EvaluatorOpts, FileLoader, ResolvedObject } from "./types.d.ts";

export type * from "./types.d.ts";
export { ArrayValue, BlockValue, FloatValue, fromPlain, toPlain, typeOf } from "./values.js";

/** File loader used by `@import` when no `loadFile` option is given. */
export declare const defaultFileLoader: FileLoader;

export declare class Evaluator {
    constructor(opts?: EvaluatorOpts);

    /** Evaluates a parsed document. Starts from an empty scope. */
    evaluate<T extends object = ResolvedObject>(document: DocumentNode): Promise<Evaluation<T>>;

    /** Loads a bconf file through the file loader, then evaluates it. */
    load<T extends object = ResolvedObject>(specifier: string | URL): Promise<Evaluation<T>>;
}
