/**
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {Evaluator} from "./evaluator.js"
 * @import {Value} from "./types.d.ts"
 */

import { attachFilename, BconfError } from "../diagnostics/errors.js";
import { BlockValue } from "./values.js";

/**
 * The text that nodes come from, and the document it is evaluated for. Parts of one document can
 * come from other text, such as a key path in a string or a file a directive returned.
 */
export class Source {
    /** @type {Evaluator} */ evaluator;
    /** @type {string | undefined} */ filename;
    /** @type {(offset: number) => SourceLocation} */ locate;
    /** @type {readonly string[]} Files being evaluated, ending with this one */ chain;
    /** @type {BlockValue} */ root = new BlockValue();
    /** @type {Map<string, Value>} */ exports = new Map();
    /** @type {Set<string>} Warnings already logged in this evaluation, imports included */
    warned;
    /** @type {(() => void)[]} Callbacks to run after evaluation finishes, imports included */
    after = [];

    /**
     * @param {Evaluator} evaluator
     * @param {string | undefined} filename
     * @param {(offset: number) => SourceLocation} locate
     * @param {readonly string[]} chain
     * @param {{
     *     root: BlockValue;
     *     exports: Map<string, Value>;
     *     warned: Set<string>;
     *     after: (() => void)[];
     * }} [document]
     *   Document to add to
     * @param {Set<string>} [warned] Warnings already logged by the document that imports this one
     * @param {(() => void)[]} [after] Callbacks of the document that imports this one
     */
    constructor(evaluator, filename, locate, chain, document, warned, after) {
        this.evaluator = evaluator;
        this.filename = filename;
        this.locate = locate;
        this.chain = chain;
        this.warned = warned ?? new Set();
        this.after = after ?? [];

        if (document !== undefined) {
            this.root = document.root;
            this.exports = document.exports;
            this.warned = document.warned;
            this.after = document.after;
        }
    }

    /**
     * Runs something and adds the filename to the errors it throws. What is not a `BconfError`,
     * such as a stack overflow, becomes one.
     *
     * @template T
     * @param {() => T | Promise<T>} run
     * @returns {Promise<T>}
     */
    async attribute(run) {
        const { filename } = this;

        try {
            return await run();
        } catch (error) {
            if (error instanceof BconfError) {
                throw attachFilename(error, filename);
            }

            if (isStackOverflow(error)) {
                throw new BconfError("eval.too-deep", "Value is nested too deeply", {
                    filename,
                    cause: error,
                });
            }

            const message = error instanceof Error ? error.message : String(error);
            throw new BconfError(
                "eval.internal",
                `Internal evaluation error${message ? `: ${message}` : ""}`,
                { filename, cause: error },
            );
        }
    }
}

/** A block that names are looked up in, and the source of the nodes evaluated in it. */
export class Scope {
    /** @type {BlockValue} */ block;
    /** @type {Scope | null} */ parent;
    /** @type {Source} */ source;

    /**
     * @param {BlockValue} block
     * @param {Scope | null} parent
     * @param {Source} source
     */
    constructor(block, parent, source) {
        this.block = block;
        this.parent = parent;
        this.source = source;
    }

    /**
     * @param {string} name
     * @returns {Value | undefined}
     */
    get(name) {
        /** @type {Scope | null} */
        let scope = this;

        while (scope !== null) {
            const value = scope.block.variables?.get(name);
            if (value !== undefined) {
                return value;
            }
            scope = scope.parent;
        }

        return undefined;
    }

    /**
     * Location of a node, computed only when an error needs it.
     *
     * @param {{ start: number }} node
     * @returns {SourceLocation}
     */
    at(node) {
        return this.source.locate(node.start);
    }
}

/**
 * Whether the engine ran out of stack. V8 and Safari throw a `RangeError` and Firefox an
 * `InternalError`, so the message tells it apart from other errors of those types.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isStackOverflow(error) {
    return (
        error instanceof Error &&
        (error.name === "RangeError" || error.name === "InternalError") &&
        /call stack|too much recursion/i.test(error.message)
    );
}
