/**
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {Evaluator} from "./evaluator.js"
 */

import { formatReason } from "../diagnostics/errors.js";

/**
 * Logs a warning through the evaluator's logger, if it has one. The location is added the same way
 * error messages add theirs.
 *
 * @param {Evaluator} evaluator
 * @param {string} reason
 * @param {SourceLocation | undefined} loc
 * @param {string | undefined} filename
 * @returns {void}
 */
export function warn(evaluator, reason, loc, filename) {
    const logger = evaluator.logger;
    if (logger?.warn !== undefined) {
        logger.warn(formatReason(reason, loc, filename));
    }
}
