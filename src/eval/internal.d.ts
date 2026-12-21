import type { IdentifierNode, IndexKeyComponent, VariableKeyComponent } from "../parser/ast.d.ts";
import type { SourceLocation } from "../diagnostics/index.d.ts";
import type { Evaluator } from "./evaluator.js";
import type { MaybePromise, Value } from "./types.d.ts";
import type { BlockValue, FloatValue } from "./values.js";

/** State shared by every file, import and custom document of one evaluation. */
export type Session = {
    evaluator: Evaluator;
    /** Warnings already logged with `once`. */
    warned: Set<string>;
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

/** A key path segment whose name is known. Quoted keys are evaluated to an identifier. */
export type PathSegment = IdentifierNode | VariableKeyComponent | IndexKeyComponent;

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

/** The kind of a type, which is the value of its `kind` detail. */
export type TypeKind =
    | "any"
    | "string"
    | "number"
    | "int"
    | "float"
    | "boolean"
    | "null"
    | "self"
    | "word"
    | "void"
    | "array"
    | "block"
    | "modifier"
    | "directive";

/**
 * Where a type is written, which decides the kinds it can have. `type` is the first argument of
 * `@type`, where every kind is allowed.
 */
export type TypePosition = "type" | "value" | "rest" | "param" | "returns";

/** Why a value does not match a type. `path` leads from the checked block to the value. */
export type Mismatch = { path: (string | number)[]; expected: string; found: string };
