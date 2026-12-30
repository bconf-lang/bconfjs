/* oxlint-disable no-await-in-loop -- the statements of a block are evaluated in order */
/**
 * @import {
 *   Expression,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   DirectiveFn,
 *   FunctionContext,
 *   Value
 * } from "./types.d.ts"
 * @import {Item} from "./values.js"
 */

// Every export is a built-in directive, with the name it has in bconf.

import { quoteLiteral } from "../diagnostics/utils.js";
import { isRemote } from "../loaders/remote.js";
import {
    argumentAt,
    describeNode,
    expectCount,
    findEntry,
    invalidArgument,
    wrongType,
} from "./arguments.js";
import {
    BlockValue,
    MarkedValue,
    copyMarks,
    readItem,
    shownText,
    unmark,
    writeValue,
} from "./values.js";

/** Every way to write a bconf version that this implementation supports. */
const SUPPORTED_VERSIONS = ["0.7", "0.7.0", "0.7.1"];

/**
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {string} expected
 * @param {Expression | WordNode | undefined} node
 * @returns {never}
 */
function wrongNode(ctx, index, expected, node) {
    return wrongType(ctx, index, expected, node === undefined ? "nothing" : describeNode(node));
}

/**
 * Evaluates an options block that allows only one option, and returns its value.
 *
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {Expression | WordNode | undefined} node
 * @param {string} option
 * @param {"string" | "boolean"} type
 * @returns {Promise<Item | undefined>}
 */
async function readOption(ctx, index, node, option, type) {
    // No word is a block, and resolving one that is not a value fails with a less exact error.
    if (node === undefined || node.type === "word") {
        return wrongNode(ctx, index, "`block`", node);
    }

    const values = await ctx.resolve(node);
    if (!(values instanceof BlockValue)) {
        return wrongType(ctx, index, "`block`", writeValue(values));
    }

    for (const [name, value] of values) {
        if (name !== option) {
            invalidArgument(ctx, `Unknown option ${quoteLiteral(name)}`, findEntry(node, name));
        }

        if (typeof value !== type) {
            const message = `Expected \`${type}\`, found ${writeValue(readItem(values, name) ?? value)}`;
            invalidArgument(ctx, message, findEntry(node, name));
        }
    }

    return readItem(values, option);
}

/**
 * Evaluates a node as the only item of an array, which keeps its mark.
 *
 * @param {FunctionContext} ctx
 * @param {Expression} node
 * @returns {Promise<Item>}
 */
async function resolveItem(ctx, node) {
    const items = await ctx.resolve({ type: "array", values: [node], start: node.start });
    return (Array.isArray(items) ? readItem(items, 0) : undefined) ?? null;
}

/** @type {DirectiveFn} */
export const bconf = async (args, ctx) => {
    expectCount(ctx, args, 1);
    const [options] = args;
    const item = await readOption(ctx, 0, options, "version", "string");
    const version = unmark(item ?? null);
    if (typeof version !== "string" || SUPPORTED_VERSIONS.includes(version)) {
        return undefined;
    }

    const supported = SUPPORTED_VERSIONS.map((each) => JSON.stringify(each)).join(" | ");
    return ctx.fail(`Expected \`${supported}\`, found ${writeValue(item ?? null)}`, {
        code: "eval.unsupported-version",
        at: findEntry(options ?? ctx.node, "version"),
    });
};

/** @type {DirectiveFn} */
const importDirective = async (args, ctx) => {
    expectCount(ctx, args, 1, 2);
    const [pathNode, options] = args;
    if (pathNode === undefined || pathNode.type === "word") {
        return wrongNode(ctx, 0, "`string`", pathNode);
    }

    const item = await resolveItem(ctx, pathNode);
    const path = unmark(item);
    if (typeof path !== "string") {
        return wrongType(ctx, 0, "`string`", writeValue(item));
    }

    const { filename } = ctx;
    const fromRemote = isRemote(filename);
    const url = URL.parse(path, fromRemote ? filename : "file:///");
    let specifier = path;
    if (url !== null && isRemote(url.href)) {
        // Loaders get the full URL of a remote file, so they never have to resolve one.
        specifier = url.href;
    } else {
        // A two-character protocol is a Windows drive letter, such as `c:`.
        const isLocal = url?.host === "" && (url.protocol === "file:" || url.protocol.length === 2);
        if (!isLocal || fromRemote) {
            const reason = isLocal
                ? "a remote file cannot import local files"
                : "only paths and `file:`, `http:` and `https:` URLs can be imported";
            return ctx.fail(`Cannot import ${quoteLiteral(shownText(item))}: ${reason}`, {
                code: "eval.invalid-import",
                at: argumentAt(ctx, 0) ?? ctx.node,
            });
        }
    }

    const optional =
        options !== undefined &&
        unmark((await readOption(ctx, 1, options, "optional", "boolean")) ?? null) === true;
    const isHidden = item instanceof MarkedValue;
    const file = await ctx.load(
        isHidden ? new MarkedValue(specifier, true, shownText(item)) : specifier,
        { optional },
    );
    if (file === undefined) {
        const shown = isHidden ? shownText(item) : specifier;
        ctx.warn(`Optional file ${quoteLiteral(shown)} could not be loaded`);
        return new BlockValue();
    }

    // What is in the file has its own marks.
    const variables = copyMarks(file.exports, new Map(file.exports));
    return ctx.sensitive(new BlockValue(file.block, variables), false);
};

// Assignments run in a private block, so they stay private and later ones see earlier ones. A
// standalone `$name` exports the variable visible where `@export` is called.
/** @type {DirectiveFn} */
const exportDirective = async (args, ctx) => {
    expectCount(ctx, args, 1);
    const scoped = ctx.scoped();

    // The spec requires a literal block here.
    const [block] = args;
    if (block?.type !== "block") {
        return wrongNode(ctx, 0, "a literal block", block);
    }

    for (const statement of block.body) {
        const segments = statement.type === "keyValue" ? statement.path.segments : [];
        const [first] = segments;
        if (statement.type !== "keyValue" || first?.type !== "variableKey") {
            return invalidArgument(ctx, "Only variables can be exported", statement);
        }

        let source = ctx;
        if (statement.value !== null) {
            await scoped.run([statement]);
            source = scoped;
        } else if (segments.length > 1) {
            return invalidArgument(ctx, "Cannot export a part of a variable", statement);
        }

        const item = await resolveItem(source, {
            type: "variable",
            segments: [first],
            start: statement.start,
        });
        ctx.export(first.name, item instanceof MarkedValue ? item : ctx.sensitive(item, false));
    }

    return undefined;
};

export { exportDirective as export, importDirective as import };
export {
    declareDirective as declare,
    schemaDirective as schema,
    typeDirective as type,
} from "../types/directives.js";
