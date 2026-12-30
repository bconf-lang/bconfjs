/** @import {Value} from "./types.d.ts" */

// Hides what comes from environment variables in messages, because those end up in logs.

import { quoteLiteral } from "../diagnostics/utils.js";
import { primitiveToString } from "./values.js";

/** The values of one evaluation that messages must not show. */
export class Masking {
    /** @type {Map<string, string>} The text of each value, and what a message shows instead */
    #shown = new Map();

    /**
     * @param {string} text
     * @returns {string}
     */
    show(text) {
        return this.#shown.get(text) ?? text;
    }

    /**
     * @param {unknown} value
     * @returns {boolean}
     */
    has(value) {
        const text = this.#shown.size === 0 ? undefined : primitiveToString(value);
        return text !== undefined && this.#shown.has(text);
    }

    /**
     * @param {string} text
     * @param {string} shown
     * @returns {void}
     */
    add(text, shown) {
        if (text !== shown && !this.#shown.has(text)) {
            this.#shown.set(text, shown);
        }
    }

    /**
     * Hides a primitive, except for up to three of its first characters, and never more than a
     * quarter of it.
     *
     * @param {Value} value
     * @returns {void}
     */
    addValue(value) {
        const text = primitiveToString(value);
        if (text !== undefined && text !== "true" && text !== "false" && text !== "null") {
            const chars = Array.from(text);
            const start = chars.slice(0, Math.min(3, Math.floor(chars.length / 4)));
            this.add(text, start.join("") + "*".repeat(chars.length - start.length));
        }
    }

    /**
     * Hides the values in a message, where strings are in backticks and numbers in parentheses.
     *
     * @param {string} message
     * @returns {string}
     */
    hide(message) {
        let result = message;
        for (const [text, shown] of this.#shown) {
            result = result
                .replaceAll(quoteLiteral(text), () => quoteLiteral(shown))
                .replaceAll(`(${text})`, () => `(${shown})`);
        }
        return result;
    }
}
