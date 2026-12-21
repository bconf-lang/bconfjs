/**
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {Evaluator} from "./evaluator.js"
 * @import {Value} from "./types.d.ts"
 * @import {BlockValue} from "./values.js"
 */

import { attachFilename, BconfError } from "../diagnostics/errors.js";

/** State shared by every file, import and custom document of one evaluation. */
export class Session {
    /** @type {Evaluator} */ evaluator;
    /** @type {Set<string>} Warnings already logged */
    warned = new Set();
    /** @type {(() => void)[]} Callbacks to run after evaluation finishes */
    after = [];

    /** @param {Evaluator} evaluator */
    constructor(evaluator) {
        this.evaluator = evaluator;
    }
}

/**
 * The text that nodes come from, and the document it is evaluated for. Parts of one document can
 * come from other text, such as a key path in a string or a file a directive returned; they share
 * the document's `root` and `exports`.
 */
export class Source {
    /** @type {Session} */ session;
    /** @type {string | undefined} */ filename;
    /** @type {(offset: number) => SourceLocation} */ locate;
    /** @type {readonly string[]} Files being evaluated, ending with this one */ chain;
    /** @type {BlockValue} */ root;
    /** @type {Map<string, Value>} */ exports;

    /**
     * @param {Session} session
     * @param {string | undefined} filename
     * @param {(offset: number) => SourceLocation} locate
     * @param {readonly string[]} chain
     * @param {BlockValue} root Block the document builds
     * @param {Map<string, Value>} exports
     */
    constructor(session, filename, locate, chain, root, exports) {
        this.session = session;
        this.filename = filename;
        this.locate = locate;
        this.chain = chain;
        this.root = root;
        this.exports = exports;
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
