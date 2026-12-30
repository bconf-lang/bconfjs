/**
 * @import {Bconf} from "./core.js"
 * @import {EvaluatorOpts} from "./eval/types.d.ts"
 */

import core from "./core.js";
import * as directives from "./eval/directives.js";
import * as modifiers from "./eval/modifiers.js";
import packageJson from "../package.json" with { type: "json" };
export const version = packageJson.version;

export {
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

// Reading a name from a module object is slow, so the built-in functions are copied once.
const builtinDirectives = { ...directives };
const builtinModifiers = { ...modifiers };

/**
 * @param {EvaluatorOpts} [opts]
 * @returns {EvaluatorOpts} The options with every built-in function that they do not replace
 */
function withBuiltins(opts) {
    return {
        ...opts,
        directives: { ...builtinDirectives, ...opts?.directives },
        modifiers: { ...builtinModifiers, ...opts?.modifiers },
    };
}

/** @type {Bconf} */
const bconf = {
    parse: (source, opts) => core.parse(source, withBuiltins(opts)),
    load: (specifier, opts) => core.load(specifier, withBuiltins(opts)),
};

export default Object.freeze(bconf);
