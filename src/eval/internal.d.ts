import type { IdentifierNode, IndexKeyComponent, VariableKeyComponent } from "../parser/ast.d.ts";
import type { SourceLocation } from "../diagnostics/types.d.ts";
import type { Evaluator } from "./evaluator.js";
import type { MaybePromise, Value } from "./types.d.ts";
import type { BlockValue, FloatValue, MarkedValue } from "./values.js";

/** State shared by every file, import and custom document of one evaluation. */
export type Session = {
    evaluator: Evaluator;
    /** Callbacks to run after evaluation finishes. */
    after: (() => MaybePromise<void>)[];
};

/**
 * The text that nodes come from, and the document it is evaluated for. Parts of one document can
 * come from other text, such as a key path in a string or a document a directive resolves; they
 * share the document's `root` and `exports`.
 */
export type Source = {
    session: Session;
    filename: string | undefined;
    locate: (offset: number) => SourceLocation;
    /** Files being evaluated, ending with this one. */
    chain: readonly string[];
    /** Block the document builds. */
    root: BlockValue;
    exports: Map<string, Value>;
};

/** What a call got that is sensitive, which decides whether its result is. */
export type Received = {
    /** Whether it got a value that is sensitive itself. */
    isSensitive: boolean;
    /** Whether it got an array or block with such a value in it. */
    hasParts: boolean;
};

/** What is sensitive of an entry: its value, its key, or both. */
export type Mark = { item: MarkedValue | undefined; key: MarkedValue | undefined };

/** A key path segment whose name is known. Quoted keys are evaluated to an identifier. */
export type PathSegment =
    | (IdentifierNode & { key?: string | MarkedValue })
    | VariableKeyComponent
    | IndexKeyComponent;

/** An integer, or a float in its wrapper. */
export type NumberValue = number | bigint | FloatValue;

/** What each type of argument of a built-in modifier allows. A `list` is a string or an array. */
export type ArgumentTypes = {
    any: Value;
    string: string;
    number: NumberValue;
    boolean: boolean;
    block: BlockValue;
    list: string | Value[];
};

export type ArgumentType = keyof ArgumentTypes;

/** The arguments of a modifier that declares `T`. */
export type Arguments<T extends ArgumentType[]> = { [I in keyof T]: ArgumentTypes[T[I]] };
