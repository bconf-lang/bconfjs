import type { ResolvedValue, Value } from "./types.d.ts";

/** A float, kept apart from integers because JavaScript numbers are also whole numbers. */
export interface FloatValue {
    /** The float as a JavaScript number. */
    value: number;
}

/** Creates a float value. */
export declare const FloatValue: {
    new (value: number): FloatValue;
};

/** An array value. */
export interface ArrayValue {
    /** The items, in order. */
    items: Value[];
    /**
     * Whether the array is frozen for sharing.
     *
     * @internal
     */
    frozen: boolean;
}

/** Creates an array value. */
export declare const ArrayValue: {
    new (items?: Value[]): ArrayValue;
};

/** A block value. */
export interface BlockValue {
    /** The block's key-value entries. */
    entries: Map<string, Value>;
    /** The variables the block declares, or `null`. */
    variables: Map<string, Value> | null;
    /**
     * Whether the block is frozen for sharing.
     *
     * @internal
     */
    frozen: boolean;
    /**
     * Whether the block has a schema and must not be shared.
     *
     * @internal
     */
    checked: boolean;
}

/** Creates a block value. */
export declare const BlockValue: {
    new (entries?: Map<string, Value>, variables?: Map<string, Value> | null): BlockValue;
};

/** Names the kind of a value. */
export declare function typeOf(
    value: Value,
): "string" | "int" | "float" | "boolean" | "null" | "array" | "block";

/** Converts a runtime value to the plain JavaScript value it represents. */
export declare function toPlain(value: Value): ResolvedValue;

/** Converts a plain JavaScript value to a runtime value, throwing a `TypeError` if it is invalid. */
export declare function fromPlain(value: unknown): Value;

/** @internal */
export declare function freeze<T extends Value>(value: T): T;

/** @internal */
export declare function own<T extends ArrayValue | BlockValue>(container: T): T;

/** @internal */
export declare function toValue(value: unknown, invalid: (actual: string) => Error): Value;

/** @internal */
export declare function isValue(value: unknown): boolean;
