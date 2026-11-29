/** @import {SourceLocation} from "./types.js" */

export class EvaluationError extends Error {
    /** @type {SourceLocation | undefined} */
    loc;

    /**
     * @param {string} message
     * @param {SourceLocation} [loc]
     */
    constructor(message, loc) {
        super(loc === undefined ? message : `${message} at ${loc.row}:${loc.col}`);
        this.name = "EvaluationError";
        this.loc = loc;
    }
}
