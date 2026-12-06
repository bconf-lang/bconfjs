/**
 * @import {DocumentNode} from "./ast/index.d.ts"
 * @import {ParserOpts} from "./parser/index.d.ts"
 */

import { evaluate, load } from "./eval/index.js";
import { parse as _parse } from "./parser/index.js";

export {
    BconfError,
    ErrorCode,
    EvaluationError,
    formatDiagnostic,
    LexError,
    ParseError,
} from "./diagnostics/index.js";

/**
 * @param {string} source
 * @param {ParserOpts} [opts]
 * @returns {DocumentNode}
 */
function parse(source, opts) {
    return _parse(source, { filename: opts?.filename }).document;
}

export default Object.freeze({ parse, evaluate, load });
