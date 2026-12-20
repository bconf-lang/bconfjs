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
