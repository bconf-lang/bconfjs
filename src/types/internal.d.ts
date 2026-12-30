import type { Value } from "../eval/types.d.ts";
import type { Item } from "../eval/values.js";
import type { FindMismatchesOpts, Mismatch } from "./types.d.ts";

export type { FindMismatchesOpts, Mismatch };

/** The state of comparing one value with a type. */
export type Check = {
    found: Mismatch[];
    isFirstOnly: boolean;
    /**
     * Whether a branch of a union is being tried. Only whether it matches is used then, so the
     * texts that take the longest to write are left out.
     */
    isBranch?: boolean;
    opts: FindMismatchesOpts;
    /** Whether there is anything sensitive in the value. */
    hasMarks?: boolean;
    /** The mark of the value that is checked, if it or something around it is sensitive. */
    marked?: Item | undefined;
};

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
