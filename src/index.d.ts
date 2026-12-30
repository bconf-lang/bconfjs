export type * from "./public-types.d.ts";
export {
    type Bconf,
    BconfError,
    BlockValue,
    FloatValue,
    fromPlain,
    isSensitive,
    readItem,
    readKey,
    shownText,
    toPlain,
    typeOf,
    unmark,
    writeValue,
} from "./core.js";

import type { Bconf } from "./core.js";

/** Has every built-in modifier and directive. */
declare const bconf: Readonly<Bconf>;

/** The version of this package, not of the bconf specification. */
export declare const version: string;

export default bconf;
