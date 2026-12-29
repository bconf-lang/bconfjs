/**
 * @import {FunctionContext} from "../eval/types.d.ts"
 * @import {
 *   Expression,
 *   WordNode
 * } from "../parser/ast.d.ts"
 */

import { describeMismatch, findMismatch } from "./check.js";
import { invalidType, readType } from "./read.js";

export { readType as typeDirective } from "./read.js";

/**
 * @param {(WordNode | Expression)[]} args
 * @param {FunctionContext} ctx
 * @returns {Promise<undefined>}
 */
export async function schemaDirective(args, ctx) {
    const type = await readType(args, ctx);
    if (type.hasOpenSelf) {
        const reason = "Expected `self` inside a block type but found it outside one";
        invalidType(reason, args[0] ?? ctx.node, ctx);
    }

    ctx.after((block) => {
        const found = findMismatch(block, type, null);
        if (found !== undefined) {
            ctx.fail(describeMismatch(found), { code: "eval.schema-mismatch" });
        }
    });
    return undefined;
}

/**
 * Does nothing. Declarations are for tools such as editors, and do not change how a document is
 * evaluated.
 *
 * @returns {undefined}
 */
export function declareDirective() {
    return undefined;
}
