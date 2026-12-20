import { shippedDirectives } from "../eval/functions.js";
import { schemaDirective, typeDirective } from "../eval/typing.js";

const type = { run: typeDirective };
const schema = { run: schemaDirective };
shippedDirectives.set(type, { ...type, discardable: false });
shippedDirectives.set(schema, { ...schema, discardable: false });

/** The `@type` and `@schema` directives, for the `directives` option. */
export const typeDirectives = { type, schema };
