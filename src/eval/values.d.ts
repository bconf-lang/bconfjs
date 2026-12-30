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

/** A value that is marked as sensitive, or as not sensitive. It is never in an array or block. */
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

/** A value, with its mark if it is sensitive. */
export type Item = Value | MarkedValue;

/**
 * An `Item`. A `Value` alone is a type error, because whether it is sensitive is not known: read it
 * with `readItem`.
 */
type WithMark<T> = T &
    ([MarkedValue] extends [T] ? unknown : [T] extends [MarkedValue] ? unknown : never);

/** Whether a value from `readItem`, `readKey` or `ctx.resolveItem` is sensitive. */
export declare function isSensitive<T extends Item | undefined>(item: WithMark<T>): boolean;

/** Returns the value without its mark. */
export declare function unmark<T>(item: T | MarkedValue): Exclude<T, MarkedValue> | Value;

/** @internal */
export declare function copyMarks<T extends object>(from: object, to: T): T;

/**
 * Reads the value at a key of a block, or an index of an array such as `args`, with its mark.
 * Everything in a sensitive value is sensitive. Pass `container` when it is not `outer` itself that
 * has the key, but its variables or a copy.
 */
export declare function readItem(
    outer: Item | ReadonlyMap<string, Value>,
    key: string | number,
    container?: Value | ReadonlyMap<string, Value>,
): Item | undefined;

/** @internal */
export declare function writeItem(
    container: Value[] | Map<string, Value>,
    key: string | number | MarkedValue,
    item: Item,
): void;

/** Returns a key of a block with its mark. */
export declare function readKey(
    outer: Item | ReadonlyMap<string, Value>,
    key: string,
): string | MarkedValue;

/** @internal */
export declare function join(left: Item, right: Item): string | MarkedValue;

/** @internal */
export declare function collect(items: Item[]): Value[];

/** @internal */
export declare function hasOwnMarks(container: object): boolean;

/** @internal */
export declare function hasMarks(value: Value | ReadonlyMap<string, Value>): boolean;

/** @internal */
export declare function convertItem(value: unknown): Item;

/** Converts a primitive to text for an error message, which hides what is sensitive. */
export declare function shownText<T extends Item | undefined>(item: WithMark<T>): string;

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
export declare function isFrozen(container: object): boolean;

/** @internal */
export declare function freeze<T extends Value>(value: T): T;

/** @internal */
export declare function freezeItem(item: Item): Item;

/** @internal */
export declare function own<T extends Value[] | BlockValue>(container: T): T;

/** @internal */
export declare function primitiveToString(value: Value): string | undefined;

/**
 * Writes a value for an error message as bconf writes it, in backticks, and hides what is
 * sensitive. An array or block becomes its type.
 */
export declare function writeValue<T extends Item | undefined>(item: WithMark<T>): string;

/**
 * The same as `writeValue`, for a value that cannot be sensitive.
 *
 * @internal
 */
export declare function writeLiteral(value: Value): string;

/** @internal */
export declare function comparable(value: Value): Exclude<Value, FloatValue>;

/** @internal */
export declare function constrainedEqual(left: Value, right: Value): boolean;

/** @internal */
export declare function codePointLength(text: string): number;

/** @internal */
export declare function compareCodePoints(left: string, right: string): number;
