import type { Value } from "../eval/types.d.ts";
import type { BlockValue } from "../eval/values.js";

/** What is wrong with a value. */
export type Mismatch = {
    /**
     * What is wrong, for tools to compare instead of the texts:
     *
     * - `"missing"`: a required key is not there.
     * - `"unknown"`: a key that a strict block type does not describe, or an entry that is not part
     *   of its type.
     * - `"duplicate"`: an item that is in a `unique` array already, a name twice in `optional`, or a
     *   pattern with a key that another one has.
     * - `"value"`: everything else.
     */
    kind: "value" | "missing" | "unknown" | "duplicate";
    /** The keys and indexes that lead to it from the value that was checked. */
    path: (string | number)[];
    /**
     * What the type allows, such as `` `int` ``. It is `nothing` for an unknown key and for a
     * duplicate. For a missing key it is its type, or empty where no type is known, which is only
     * so in the data of a type.
     */
    expected: string;
    /** What is there instead, such as `` `80` ``. It is `nothing` for a missing key. */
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
