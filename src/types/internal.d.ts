import type { BlockValue } from "../eval/index.d.ts";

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

/** The entries that a type or a parameter can have. */
export type Shape = {
    /** Every entry with its default. */
    defaults: BlockValue;
    /** Start of the message for an entry that is not one of them. */
    expected: string;
};

/** Why a value does not match a type. `path` leads from the checked block to the value. */
export type Mismatch = { path: (string | number)[]; expected: string; found: string };
