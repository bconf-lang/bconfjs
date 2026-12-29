import type { Value } from "../eval/types.d.ts";
import type { FindMismatchesOpts, Mismatch } from "./types.d.ts";

export type { FindMismatchesOpts, Mismatch };

/** The state of comparing one value with a type. */
export type Check = { found: Mismatch[]; isFirstOnly: boolean; opts: FindMismatchesOpts };

/** An entry in the data of a type. */
export type Entry = {
    /** Checks the value of the entry and returns the value to keep, or throws `InvalidType`. */
    read: (value: Value) => Value;
    /** An entry with this value is left out. */
    default?: Value;
    isRequired?: boolean;
    /** Whether it can be written in the details of `@type`. */
    isDetail?: boolean;
};

/** The entries that a block can have, by name. */
export type Shape = ReadonlyMap<string, Entry>;
