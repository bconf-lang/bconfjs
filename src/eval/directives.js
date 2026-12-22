/* oxlint-disable no-await-in-loop -- the statements of a block are evaluated in order */
/**
 * @import {
 *   BlockLiteralNode,
 *   Expression,
 *   WordNode
 * } from "../parser/ast.d.ts"
 * @import {
 *   DirectiveFn,
 *   FunctionContext,
 *   Value
 * } from "./types.d.ts"
 */

// Every export is a built-in directive, with the name it has in bconf.

import { describeNode, quoteLiteral } from "../diagnostics/utils.js";
import { isRemote } from "../loaders/remote.js";
import { TYPE_NAMES, expectCount, invalidArgument, wrongType } from "./arguments.js";
import { BlockValue, describeValue } from "./values.js";

/** Every way to write a bconf version that this implementation supports. */
const SUPPORTED_VERSIONS = ["0.6", "0.6.0"];

/**
 * Checks that a directive's argument is a block.
 *
 * @param {FunctionContext} ctx
 * @param {number} index
 * @param {Expression | WordNode | undefined} node
 * @returns {BlockLiteralNode}
 */
function expectBlock(ctx, index, node) {
    return node?.type === "block" ? node : wrongNode(ctx, index, TYPE_NAMES.block, node);
}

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
 * @param {BlockLiteralNode} node
 * @param {string} option
 * @param {"string" | "boolean"} type
 * @returns {Promise<Value | undefined>}
 */
async function readOption(ctx, node, option, type) {
    const values = /** @type {BlockValue} */ (await ctx.resolve(node));
    for (const [name, value] of values) {
        if (name !== option) {
            invalidArgument(
                ctx,
                `only the option \`${option}\` is valid but found ${quoteLiteral(name)}`,
                node,
            );
        }

        if (typeof value !== type) {
            invalidArgument(
                ctx,
                `option \`${option}\` must be a ${type} but found ${describeValue(value)}`,
                node,
            );
        }
    }

    return values.get(option);
}

/**
 * A directive that is only available from the types subpath. It does nothing and warns once per
 * evaluation.
 *
 * @type {DirectiveFn}
 */
function unregistered(_args, ctx) {
    ctx.warn(`Directive ${quoteLiteral(ctx.node.name)} is not registered`, { once: true });
    return undefined;
}

export const type = unregistered;

export const schema = unregistered;

/** @type {DirectiveFn} */
export const bconf = async (args, ctx) => {
    expectCount(ctx, args, 1);
    const options = expectBlock(ctx, 0, args[0]);
    const version = await readOption(ctx, options, "version", "string");
    return typeof version !== "string" || SUPPORTED_VERSIONS.includes(version)
        ? undefined
        : ctx.fail(
              `Unsupported bconf version ${quoteLiteral(version)}: supported versions are ${SUPPORTED_VERSIONS.map(quoteLiteral).join(", ")}`,
              { code: "eval.unsupported-version", at: options },
          );
};

/** @type {DirectiveFn} */
const importDirective = async (args, ctx) => {
    expectCount(ctx, args, 1, 2);
    const [pathNode, options] = args;
    if (pathNode === undefined || pathNode.type === "word") {
        return wrongNode(ctx, 0, "a string path", pathNode);
    }

    const path = await ctx.resolve(pathNode);
    if (typeof path !== "string") {
        return wrongType(ctx, 0, "a string path", describeValue(path));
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
                : "only paths and file:, http: and https: URLs can be imported";
            return ctx.fail(`Cannot import ${quoteLiteral(path)}: ${reason}`, {
                code: "eval.invalid-import",
            });
        }
    }

    const optional =
        options !== undefined &&
        (await readOption(ctx, expectBlock(ctx, 1, options), "optional", "boolean")) === true;
    const file = await ctx.load(specifier, { optional });
    if (file === undefined) {
        ctx.warn(`Optional file ${quoteLiteral(specifier)} could not be loaded`);
        return new BlockValue();
    }

    return new BlockValue(file.block, new Map(file.exports));
};

// Assignments run in a private block, so they stay private and later ones see earlier ones. A
// standalone `$name` exports the variable visible where `@export` is called.
/** @type {DirectiveFn} */
const exportDirective = async (args, ctx) => {
    expectCount(ctx, args, 1);
    const scoped = ctx.scoped();

    for (const statement of expectBlock(ctx, 0, args[0]).body) {
        const segments = statement.type === "keyValue" ? statement.path.segments : [];
        const [first] = segments;
        if (statement.type !== "keyValue" || first?.type !== "variableKey") {
            return invalidArgument(ctx, "only variables can be exported", statement);
        }

        let source = ctx;
        if (statement.value !== null) {
            await scoped.run([statement]);
            source = scoped;
        } else if (segments.length > 1) {
            return invalidArgument(ctx, "a standalone export must be a single variable", statement);
        }

        const value = await source.resolve({
            type: "variable",
            segments: [first],
            start: statement.start,
        });
        ctx.export(first.name, value);
    }

    return undefined;
};

export { exportDirective as export, importDirective as import };
