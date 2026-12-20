import type {
    DirectiveNode,
    DocumentNode,
    Expression,
    IdentifierNode,
    IndexKeyComponent,
    ModifierNode,
    VariableKeyComponent,
    WordNode,
} from "../parser/ast.d.ts";
import type { Scope } from "./scope.js";
import type { EvaluatedValue, MaybePromise } from "./types.d.ts";
import type { ArrayValue, BlockValue, FloatValue } from "./values.js";

/**
 * An evaluated value. Integers are numbers, or bigints if a number cannot hold them exactly. Floats
 * are kept apart from them, and variables live on blocks only.
 */
export type Value =
    | string
    | number
    | bigint
    | boolean
    | null
    | FloatValue
    | ArrayValue
    | BlockValue;

/** A key path segment whose name is known. Quoted keys are evaluated to an identifier. */
export type PathSegment = IdentifierNode | VariableKeyComponent | IndexKeyComponent;

/** An evaluated file that keeps runtime values, for built-ins such as `@import`. */
export type ImportedFile = {
    block: BlockValue;
    exports: ReadonlyMap<string, Value>;
};

/** One call of a modifier or directive. */
export type Call = { node: ModifierNode | DirectiveNode; scope: Scope };

/** How the evaluator calls every modifier. `adaptModifier` turns a custom one into this. */
export type InternalModifierFn = (args: Value[], call: Call) => MaybePromise<Value>;

/**
 * How the evaluator calls every directive. `adaptDirective` turns a custom one into this. A node is
 * returned unevaluated, so its dynamic parts are resolved in the scope of the call.
 */
export type InternalDirectiveFn = (
    args: (WordNode | Expression)[],
    call: Call,
) => MaybePromise<BlockValue | EvaluatedValue | DocumentNode | undefined>;

/** A registered directive, with whether a statement may drop its result without evaluating it. */
export type InternalDirective = {
    run: InternalDirectiveFn;
    discardable: boolean;
};

/** An integer, or a float in its wrapper. */
export type NumberValue = number | bigint | FloatValue;

/** A type that lists allowed values, such as `@type string : ("dev" | "prod")`. */
export type ScalarType = {
    kind: "string" | "number" | "int" | "float" | "boolean";
    /** The length of a string, or the value of a number. Always `null` for a boolean. */
    min: NumberValue | null;
    max: NumberValue | null;
    values: Value[] | null;
};

export type AnyType = { kind: "any"; values: TypeDesc[] | null };

export type ArrayType = {
    kind: "array";
    min: NumberValue | null;
    max: NumberValue | null;
    items: TypeDesc[];
    rest: TypeDesc;
};

export type BlockType = {
    kind: "block";
    keys: Map<string, TypeDesc>;
    optional: Set<string>;
    patterns: PatternKey[];
};

/** Text, or a type of the kind `string`, for each part of a pattern key. */
export type PatternKey = { key: (string | ScalarType)[]; type: TypeDesc };

export type FunctionType = {
    kind: "modifier" | "directive";
    name: string | null;
    desc: string | null;
    params: Param[];
    rest: Param | null;
    returns: TypeDesc;
    /** Always `false` for a modifier. */
    discardable: boolean;
};

/** A parameter of a modifier or directive. `optional` is always `false` for `rest`. */
export type Param = { name: string | null; desc: string | null; type: TypeDesc; optional: boolean };

export type MarkerType = { kind: "null" | "self" | "word" | "void" };

/** What `@type` describes, read from type data or a layout. */
export type TypeDesc = AnyType | ScalarType | ArrayType | BlockType | FunctionType | MarkerType;

export type TypeKind = TypeDesc["kind"];

/**
 * Where a type is written, which decides the kinds it can have. `type` is the first argument of
 * `@type`, where every kind is allowed.
 */
export type TypePosition = "type" | "value" | "rest" | "param" | "returns";
