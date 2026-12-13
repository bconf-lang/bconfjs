/**
 * @import {
 *   BlockLiteralNode,
 *   DocumentNode
 * } from "../ast/index.d.ts"
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {
 *   ImportedFile,
 *   InternalDirectiveFn,
 *   InternalModifierFn
 * } from "./internal.d.ts"
 * @import {
 *   EvaluatorOpts,
 *   FileEvaluation,
 *   FileLoader,
 *   ResolvedObject,
 *   ResolvedValue
 * } from "./types.d.ts"
 */

import { defaultFileLoader } from "#default-loader";
import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { Parser } from "../parser/parser.js";
import { builtinDirectives, builtinModifiers } from "./builtins.js";
import { evaluateStatements } from "./evaluate.js";
import { adaptDirective, adaptModifier } from "./functions.js";
import { Scope, Source } from "./scope.js";
import { toNode, toPlain } from "./values.js";

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** @type {ReadonlySet<unknown>} */
const builtins = new Set([...Object.values(builtinModifiers), ...Object.values(builtinDirectives)]);

/**
 * Merges custom functions into the built-in ones. A built-in one can be registered under another
 * name, so it is recognised by the function itself.
 *
 * @template {Function} T
 * @template C
 * @param {Record<string, T>} builtin
 * @param {Record<string, C | object> | undefined} custom
 * @param {(fn: C) => T} adapt
 * @returns {Map<string, T>}
 */
function functions(builtin, custom = {}, adapt) {
    const all = new Map(Object.entries(builtin));
    for (const [name, fn] of Object.entries(custom)) {
        all.set(name, builtins.has(fn) ? /** @type {T} */ (fn) : adapt(/** @type {C} */ (fn)));
    }
    return all;
}

/**
 * What every document it evaluates shares: the options, and the parsed files. The state of one
 * document is in its `Source`.
 */
export class Evaluator {
    /** @type {ReadonlyMap<string, InternalModifierFn>} */ modifiers;
    /** @type {ReadonlyMap<string, InternalDirectiveFn>} */ directives;
    /** @type {Record<string, string | undefined>} */ env;
    /** @type {Record<string, unknown>} */ state;
    /** @type {string | undefined} */ #filename;
    /** @type {FileLoader | null} */ #loadFile;
    /** @type {Map<string, DocumentNode>} */ #documents = new Map();
    /** @type {ReadonlyMap<string, ResolvedValue>} */ exports = new Map();

    /** @param {EvaluatorOpts} [opts] */
    constructor(opts = {}) {
        this.modifiers = functions(builtinModifiers, opts.modifiers, adaptModifier);
        this.directives = functions(builtinDirectives, opts.directives, adaptDirective);
        this.env = opts.env ?? {};
        this.state = opts.state ?? {};
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
        this.#loadFile = opts.loadFile === undefined ? defaultFileLoader : opts.loadFile;
    }

    /**
     * Evaluates a document parsed from source. Each call starts from an empty scope.
     *
     * @template {object} [T=ResolvedObject]
     * @param {DocumentNode} document
     * @returns {Promise<T>}
     */
    async evaluate(document) {
        const filename = this.#filename ?? document.filename;
        const source = this.#source(document, filename, filename === undefined ? [] : [filename]);
        return source.attribute(async () => this.#finish(await evaluateDocument(document, source)));
    }

    /**
     * Loads, parses and evaluates a file through the configured file loader.
     *
     * @template {object} [T=ResolvedObject]
     * @param {string | URL} specifier
     * @returns {Promise<T>}
     */
    async load(specifier) {
        const source = this.#caller();
        return source.attribute(async () =>
            this.#finish(await this.run(String(specifier), source)),
        );
    }

    /**
     * Loads and parses a bconf file, then returns its evaluated root and exports.
     *
     * @param {string} specifier
     * @returns {Promise<FileEvaluation>}
     */
    async evaluateFile(specifier) {
        const { block, exports } = await this.run(specifier, this.#caller());
        // A block value always becomes a block node.
        const root = /** @type {BlockLiteralNode} */ (toNode(block, 0));
        return { root, exports: plainExports(exports) };
    }

    /**
     * Loads and evaluates a file that keeps runtime values.
     *
     * @param {string} specifier
     * @param {Source} from Where the file is loaded from
     * @param {() => SourceLocation} [locate] Location to report if it cannot be loaded
     * @returns {Promise<ImportedFile>}
     */
    async run(specifier, { filename, chain: outer }, locate) {
        if (this.#loadFile === null) {
            throw new BconfError(
                "eval.no-file-loader",
                { specifier },
                { loc: locate?.(), filename },
            );
        }

        let file;
        let text;
        try {
            file = await this.#loadFile(specifier, filename);
            text = typeof file.source === "string" ? file.source : decoder.decode(file.source);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new BconfError(
                "eval.file-load-failed",
                { specifier, from: filename, message },
                { loc: locate?.(), filename, cause: error },
            );
        }

        const chain = [...outer, file.id];
        if (outer.includes(file.id)) {
            throw new BconfError("eval.circular-file", { chain }, { filename: file.id });
        }

        let document = this.#documents.get(file.id);
        if (document?.source !== text) {
            document = new Parser(text, { filename: file.id }).parseDocument();
            this.#documents.set(file.id, document);
        }

        return evaluateDocument(document, this.#source(document, file.id, chain));
    }

    /**
     * @param {DocumentNode} document
     * @param {string | undefined} filename
     * @param {readonly string[]} chain
     * @returns {Source}
     */
    #source(document, filename, chain) {
        const lines = new LineIndex(document.source);
        return new Source(this, filename, (offset) => lines.locationAt(offset), chain);
    }

    /** @returns {Source} Source of a file that is loaded directly, not from a document. */
    #caller() {
        return new Source(this, this.#filename, (offset) => ({ offset, row: 1, col: 1 }), []);
    }

    /**
     * @template {object} T
     * @param {ImportedFile} file
     * @returns {T}
     */
    #finish({ block, exports }) {
        this.exports = plainExports(exports);
        return /** @type {T} */ (/** @type {unknown} */ (toPlain(block)));
    }
}

/**
 * @param {DocumentNode} document
 * @param {Source} source
 * @returns {Promise<ImportedFile>}
 */
async function evaluateDocument(document, source) {
    const { root, exports } = source;
    await source.attribute(() => evaluateStatements(document.body, new Scope(root, null, source)));
    return { block: root, exports };
}

/**
 * @param {ImportedFile["exports"]} exports
 * @returns {ReadonlyMap<string, ResolvedValue>}
 */
function plainExports(exports) {
    return new Map(Array.from(exports, ([name, value]) => [name, toPlain(value)]));
}
