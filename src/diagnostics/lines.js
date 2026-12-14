/** @import {SourceLocation} from "./types.d.ts" */

/**
 * Maps source offsets to line and column numbers. Work is only done when a location is needed,
 * never while parsing valid input.
 */
export class LineIndex {
    /** @type {string} */ #source;
    /** @type {number[]} Where each line starts. Empty until the first lookup */ #starts = [];
    /** @type {SourceLocation} */ #last = { offset: 0, row: 1, col: 1 };

    /** @param {string} source */
    constructor(source) {
        this.#source = source;
    }

    /**
     * @param {number} offset
     * @returns {SourceLocation}
     */
    locationAt(offset) {
        const source = this.#source;
        const starts = this.#starts;
        const target = Math.min(Math.max(offset, 0), source.length);

        if (starts.length === 0) {
            let start = 0;
            do {
                starts.push(start);
                start = source.indexOf("\n", start) + 1;
            } while (start > 0);
        }

        // Binary search for the number of lines that start at or before the target.
        let row = 0;
        let end = starts.length;
        while (row < end) {
            const middle = (row + end) >> 1;
            if ((starts[middle] ?? 0) <= target) {
                row = middle + 1;
            } else {
                end = middle;
            }
        }

        // Continuing from the last lookup keeps many lookups on one long line linear.
        const last = this.#last;
        const resume = last.row === row && last.offset <= target;
        let position = resume ? last.offset : (starts[row - 1] ?? 0);
        let col = resume ? last.col : 1;

        while (position < target) {
            const character = source.codePointAt(position) ?? 0;
            // A leading byte order mark is not a column.
            col += position === 0 && character === 0xfeff ? 0 : 1;
            position += character > 0xffff ? 2 : 1;
        }

        this.#last = { offset: position, row, col };
        return { offset, row, col };
    }
}
