/** @import {SourceLocation} from "./types.d.ts" */

/**
 * Maps source offsets to line and column numbers.
 *
 * Line starts are collected on the first lookup, then found by binary search. Work is only done
 * when a location is needed, never while parsing valid input.
 */
export class LineIndex {
    /** @type {string} */ #source;
    /** @type {number[] | undefined} */ #starts;
    /** @type {SourceLocation | undefined} */ #last;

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
        const target = Math.min(Math.max(offset, 0), source.length);
        const starts = (this.#starts ??= collectLineStarts(source));
        const line = findLine(starts, target);
        const row = line + 1;

        // Continuing from the last lookup keeps many lookups on one long line linear.
        const last = this.#last;
        const resume = last !== undefined && last.row === row && last.offset <= target;
        let position = resume ? last.offset : /** @type {number} */ (starts[line]);
        let col = resume ? last.col : 1;

        while (position < target) {
            position += /** @type {number} */ (source.codePointAt(position)) > 0xffff ? 2 : 1;
            col++;
        }

        this.#last = { offset: position, row, col };
        return { offset, row, col };
    }
}

/**
 * @param {string} source
 * @returns {number[]}
 */
function collectLineStarts(source) {
    // A leading byte order mark is not a column.
    const starts = [source.startsWith("\uFEFF") ? 1 : 0];
    let index = source.indexOf("\n");

    while (index !== -1) {
        starts.push(index + 1);
        index = source.indexOf("\n", index + 1);
    }

    return starts;
}

/**
 * @param {number[]} starts
 * @param {number} offset
 * @returns {number} Index of the last line that starts at or before `offset`
 */
function findLine(starts, offset) {
    let low = 0;
    let high = starts.length - 1;

    while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (/** @type {number} */ (starts[middle]) <= offset) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }

    return low;
}
