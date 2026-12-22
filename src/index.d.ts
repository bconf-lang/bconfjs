export type * from "./public-types.d.ts";
export {
    type Bconf,
    BconfError,
    BlockValue,
    FloatValue,
    fromPlain,
    toPlain,
    typeOf,
} from "./core.js";

import type { Bconf } from "./core.js";

/** Has every built-in modifier and directive. */
declare const bconf: Readonly<Bconf>;

export default bconf;
