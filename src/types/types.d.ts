import type { Value } from "../eval/types.d.ts";
import type { BlockValue } from "../eval/values.js";

/** What is wrong with a value. */
export type Mismatch = {
    /** The keys and indexes that lead to it from the value that was checked. */
    path: (string | number)[];
    /** What the type allows, such as `an integer`. */
    expected: string;
    /** What is there instead, such as `int (80)`. */
    found: string;
};

/** What a tool does not know about the value it checks. */
export type FindMismatchesOpts = {
    /** Whether nothing is known about a value. It then matches every type. */
    isUnknown?: (value: Value) => boolean;
    /**
     * Whether a block or array can have more in it, anywhere, than it has here. What is missing
     * from it is then not a mismatch. An entry that could have been replaced has to be unknown.
     */
    isPartial?: (value: BlockValue | Value[]) => boolean;
};
