import { shippedDirectives } from "../eval/functions.js";
import { typeDirective } from "../eval/typing.js";

const type = { run: typeDirective };
shippedDirectives.set(type, { run: typeDirective, discardable: false });

/** The `@type` and `@schema` directives, for the `directives` option. */
export const typeDirectives = { type };
