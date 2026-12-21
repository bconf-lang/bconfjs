import type { IdentifierNode, IndexKeyComponent, VariableKeyComponent } from "../parser/ast.d.ts";
import type { Value } from "./types.d.ts";
import type { BlockValue, FloatValue } from "./values.js";

/** A key path segment whose name is known. Quoted keys are evaluated to an identifier. */
export type PathSegment = IdentifierNode | VariableKeyComponent | IndexKeyComponent;

/** An integer, or a float in its wrapper. */
export type NumberValue = number | bigint | FloatValue;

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
