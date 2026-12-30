import type { ResolvedObject, ResolvedValue, Value } from "./types.d.ts";

/**
 * A float. Integers are numbers and bigints, so that `5.0` and `5` stay different. Operators such
 * as `*` and `<` can use it like a number, but `===` needs its `value`.
 */
export interface FloatValue {
    /** The float as a JavaScript number. */
    readonly value: number;
    /** The same as `value`. */
    toPlain(): number;
    /** The same as `value`. */
    valueOf(): number;
    /** The float as bconf writes it in a string, such as `5.0`. */
    toString(): string;
}

/** Creates a float value. */
export declare const FloatValue: {
    new (value: number): FloatValue;
};

/** A block, which is a `Map` of its entries. */
export interface BlockValue extends Map<string, Value> {
    /** The variables the block declares, or `null`. */
    variables: Map<string, Value> | null;
    /** Converts the block to a plain object, without its variables. */
    toPlain(): ResolvedObject;
    /** The same as `toPlain`, so that `JSON.stringify` writes the entries. */
    toJSON(): ResolvedObject;
}

/** Creates a block value. */
export declare const BlockValue: {
    new (
        entries?: Iterable<readonly [string, Value]> | null,
        variables?: Map<string, Value> | null,
    ): BlockValue;
};

/** Names the kind of a value. */
export declare function typeOf(
    value: Value,
): "string" | "int" | "float" | "boolean" | "null" | "array" | "block";

/** What `ctx.sensitive` returns, for a function to return, or to put in what it returns. */
export interface MarkedValue {
    readonly value: Value;
    readonly isSensitive: boolean;
    /** @internal */
    readonly shown: string | null;
}

/** @internal */
export declare const MarkedValue: {
    new (value: Value, isSensitive?: boolean, shown?: string | null): MarkedValue;
};

/** Whether the value at a key of a block, or an index of an array, is sensitive. */
export declare function isSensitive(
    container: readonly Value[] | ReadonlyMap<string, Value>,
    key: string | number,
): boolean;

/** An evaluated value, with its mark if it is sensitive. */
export type Item = Value | MarkedValue;

/** @internal */
export declare function unmark(item: Item): Value;

/** @internal */
export declare function copyMarks<T extends object>(from: object, to: T): T;

/** @internal */
export declare function readItem(
    container: readonly Value[] | ReadonlyMap<string, Value>,
    key: string | number,
): Item | undefined;

/** @internal */
export declare function writeItem(
    container: Value[] | Map<string, Value>,
    key: string | number,
    item: Item,
): void;

/** @internal */
export declare function hasMarks(value: Value): boolean;

/** @internal */
export declare function convertItem(value: unknown): Item;

/** @internal */
export declare function shownText(item: Item): string;

/**
 * Converts any runtime value to the plain JavaScript value it represents. Blocks and floats also
 * have it as a method.
 */
export declare function toPlain(value: Value): ResolvedValue;

/** Converts a plain JavaScript value to a runtime value, throwing a `TypeError` if it is invalid. */
export declare function fromPlain(value: unknown): Value;

/** @internal */
export declare function unwrapFloat<T extends Value>(value: T): Exclude<T, FloatValue> | number;

/** @internal */
export declare function freeze<T extends Value>(value: T): T;

/** @internal */
export declare function own<T extends Value[] | BlockValue>(container: T): T;

/** @internal */
export declare function primitiveToString(value: Value): string | undefined;

/** @internal */
export declare function writeValue(item: Item): string;

/** @internal */
export declare function comparable(value: Value): Exclude<Value, FloatValue>;

/** @internal */
export declare function constrainedEqual(left: Value, right: Value): boolean;

/** @internal */
export declare function codePointLength(text: string): number;

/** @internal */
export declare function compareCodePoints(left: string, right: string): number;
