/**
 * @import {SourceLocation} from "../diagnostics/index.d.ts"
 * @import {DocumentNode} from "../parser/ast.d.ts"
 * @import {
 *   ImportedFile,
 *   InternalDirective,
 *   InternalModifierFn
 * } from "./internal.d.ts"
 * @import {
 *   Evaluation,
 *   EvaluatorOpts,
 *   FileLoader,
 *   Logger,
 *   ResolvedObject
 * } from "./types.d.ts"
 */

import { defaultFileLoader } from "#default-loader";
import { BconfError } from "../diagnostics/errors.js";
import { LineIndex } from "../diagnostics/lines.js";
import { quoteLiteral } from "../diagnostics/utils.js";
import { Parser } from "../parser/parser.js";
import { builtinDirectives, builtinModifiers } from "./builtins.js";
import { evaluateStatements } from "./evaluate.js";
import { adaptDirective, adaptModifier } from "./functions.js";
import { warn } from "./log.js";
import { Scope, Source } from "./scope.js";
import { BlockValue, toPlain } from "./values.js";

/**
 * A file that is loaded directly is not named in any document.
 *
 * @returns {SourceLocation}
 */
const NOWHERE = () => ({ offset: 0, row: 1, col: 1 });

// `ignoreBOM` keeps a leading BOM so the lexer discards exactly one.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const DEFAULT_MAX_IMPORT_DEPTH = 20;

/**
 * What every document it evaluates shares: the options, and the parsed files. The state of one
 * document is in its `Source`.
 */
export class Evaluator {
    /** @type {Map<string, InternalModifierFn>} */
    modifiers = new Map(Object.entries(builtinModifiers));
    /** @type {Map<string, InternalDirective>} */
    directives;
    /** @type {Record<string, string | undefined>} */ env;
    /** @type {Record<string, unknown>} */ state;
    /** @type {Logger | undefined} */ logger;
    /** @type {string | undefined} */ #filename;
    /** @type {FileLoader | null} */ #loadFile;
    /** @type {number} */ #maxImportDepth;
    /** @type {Map<string, DocumentNode>} */ #documents = new Map();

    /** @param {EvaluatorOpts} [opts] */
    constructor(opts = {}) {
        this.directives = new Map();
        for (const [name, run] of Object.entries(builtinDirectives)) {
            this.directives.set(name, { run, discardable: false });
        }
        for (const [name, modifier] of Object.entries(opts.modifiers ?? {})) {
            this.modifiers.set(name, adaptModifier(modifier));
        }
        for (const [name, directive] of Object.entries(opts.directives ?? {})) {
            this.directives.set(name, adaptDirective(directive));
        }

        this.env = opts.env ?? {};
        this.state = opts.state ?? {};
        this.logger = opts.logger;
        this.#filename = opts.filename === undefined ? undefined : String(opts.filename);
        this.#loadFile = opts.loadFile === undefined ? defaultFileLoader : opts.loadFile;
        this.#maxImportDepth = opts.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH;
    }

    /**
     * Evaluates a document parsed from source. Each call starts from an empty scope.
     *
     * @template {object} [T=ResolvedObject]
     * @param {DocumentNode} document
     * @returns {Promise<Evaluation<T>>}
     */
    async evaluate(document) {
        const filename = this.#filename ?? document.filename;
        // The chain always starts with the document, so that its length is the import depth.
        const source = this.#source(document, filename, [filename ?? "<document>"]);
        return source.attribute(async () => {
            const file = await evaluateDocument(document, source);
            for (const hook of source.after) {
                hook();
            }
            return plain(file);
        });
    }

    /**
     * Loads, parses and evaluates a file through the configured file loader.
     *
     * @template {object} [T=ResolvedObject]
     * @param {string | URL} specifier
     * @returns {Promise<Evaluation<T>>}
     */
    async load(specifier) {
        const source = new Source(this, this.#filename, NOWHERE, []);
        return source.attribute(async () => {
            const file = await this.run(String(specifier), source);
            for (const hook of source.after) {
                hook();
            }
            return plain(file);
        });
    }

    /**
     * Loads and evaluates a file that keeps runtime values.
     *
     * @param {string} specifier
     * @param {Source} from Where the file is loaded from
     * @param {() => SourceLocation} [locate] Location to report if it cannot be loaded
     * @param {boolean} [optional] Return an empty file when the loader fails
     * @returns {Promise<ImportedFile>}
     */
    async run(specifier, from, locate, optional = false) {
        const { filename, chain: outer } = from;
        if (this.#loadFile === null) {
            throw new BconfError(
                "eval.no-file-loader",
                `No file loader is configured${specifier ? ` for ${quoteLiteral(specifier)}` : ""}`,
                { loc: locate?.(), filename },
            );
        }

        if (outer.length > this.#maxImportDepth) {
            throw new BconfError(
                "eval.too-deep",
                `Imports are nested deeper than ${this.#maxImportDepth} files`,
                { loc: locate?.(), filename },
            );
        }

        let file;
        try {
            file = await this.#loadFile(specifier, filename);
        } catch (error) {
            if (error instanceof BconfError) {
                throw error;
            }

            if (optional) {
                warn(
                    this,
                    `Optional file ${quoteLiteral(specifier)} could not be loaded`,
                    locate?.(),
                    filename,
                );
                return { block: new BlockValue(), exports: new Map() };
            }

            throw fileLoadError(specifier, filename, locate?.(), error);
        }

        let text;
        try {
            text = typeof file.source === "string" ? file.source : decoder.decode(file.source);
        } catch (error) {
            throw fileLoadError(specifier, filename, locate?.(), error);
        }

        const chain = [...outer, file.id];
        if (outer.includes(file.id)) {
            throw new BconfError(
                "eval.circular-file",
                `Circular file evaluation: ${chain.join(" -> ")}`,
                { filename: file.id },
            );
        }

        let document = this.#documents.get(file.id);
        if (document?.source !== text) {
            ({ document } = new Parser(text, { filename: file.id }).parse());
            this.#documents.set(file.id, document);
        }

        return evaluateDocument(
            document,
            this.#source(document, file.id, chain, from.warned, from.after),
        );
    }

    /**
     * @param {DocumentNode} document
     * @param {string | undefined} filename
     * @param {readonly string[]} chain
     * @param {Set<string>} [warned] Warnings already logged by the document that imports this one
     * @param {(() => void)[]} [after] Callbacks of the document that imports this one
     * @returns {Source}
     */
    #source(document, filename, chain, warned, after) {
        const lines = new LineIndex(document.source);
        return new Source(
            this,
            filename,
            (offset) => lines.locationAt(offset),
            chain,
            undefined,
            warned,
            after,
        );
    }
}

/**
 * @param {string} specifier
 * @param {string | undefined} filename
 * @param {SourceLocation | undefined} loc
 * @param {unknown} error
 * @returns {BconfError}
 */
function fileLoadError(specifier, filename, loc, error) {
    const message = error instanceof Error ? error.message : String(error);
    return new BconfError(
        "eval.file-load-failed",
        `Failed to load ${quoteLiteral(specifier)}${filename ? ` from ${quoteLiteral(filename)}` : ""}: ${message}`,
        { loc, filename, cause: error },
    );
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
 * @template {object} T
 * @param {ImportedFile} file
 * @returns {Evaluation<T>}
 */
function plain({ block, exports }) {
    return {
        result: /** @type {T} */ (/** @type {unknown} */ (toPlain(block))),
        exports: new Map(Array.from(exports, ([name, value]) => [name, toPlain(value)])),
    };
}
