/**
 * @import {
 *   ErrorCode,
 *   ErrorParams
 * } from "./types.d.ts"
 */
import { quoteLiteral } from "./utils.js";

/**
 * Single source of truth for every user-facing error message.
 *
 * Templates receive the structured `params` passed to the error constructor. `reason` values never
 * contain a location; `BconfError` appends it.
 *
 * @type {Readonly<{ [C in ErrorCode]: (params: ErrorParams[C]) => string }>}
 */
export const ErrorMessages = Object.freeze({
    // Syntax: characters
    "syntax.unexpected-character": ({ character, context }) =>
        `Unexpected character ${quoteLiteral(character)}${
            context === undefined ? "" : context === "string" ? " in a string" : " in a comment"
        }`,
    "syntax.missing-name": ({ sigil }) => `Expected a name after ${quoteLiteral(sigil)}`,

    // Syntax: expectations
    "syntax.expected-statement": ({ found }) => `Expected a statement but found ${found}`,
    "syntax.expected-statement-terminator": ({ found }) =>
        `Expected a newline or semicolon after the statement but found ${found}`,
    "syntax.expected-key": ({ found }) => `Expected a key but found ${found}`,
    "syntax.expected-value": ({ found }) => `Expected a value but found ${found}`,
    "syntax.expected-token": ({ expected, found }) => `Expected ${expected} but found ${found}`,
    "syntax.unexpected-whitespace": ({ position }) => `Unexpected whitespace ${position}`,
    "syntax.missing-whitespace": () => "Expected whitespace before the directive argument",

    // Syntax: structure
    "syntax.unclosed": ({ construct, expected }) =>
        `Unclosed ${construct}: expected ${expected} before end of input`,
    "syntax.invalid-escape": ({ sequence, detail }) =>
        `Invalid escape sequence ${quoteLiteral(sequence)}${detail ? `: ${detail}` : ""}`,
    "syntax.number-out-of-range": ({ literal }) =>
        `Numeric literal ${quoteLiteral(literal)} is out of range`,
    "syntax.empty-key": () => "Quoted keys cannot be empty",
    "syntax.invalid-embedded-value": () => "Embedded values cannot contain block or array literals",
    "syntax.invalid-resolver-condition": () =>
        "Resolver conditions must be a boolean or dynamic value",
    "syntax.too-deep": ({ limit }) => `Nesting is deeper than ${limit} levels`,

    // Evaluator: values and paths
    "eval.invalid-syntax": () => "Cannot evaluate a document containing invalid syntax",
    "eval.invalid-node": ({ detail }) => `Invalid node: ${detail}`,
    "eval.empty-key": () => "Quoted key cannot resolve to an empty string",
    "eval.undefined-variable": ({ name }) => `Undefined variable ${quoteLiteral(name)}`,
    "eval.undefined-key": ({ path }) => `Undefined key ${quoteLiteral(path)}`,
    "eval.index-out-of-bounds": ({ index, length }) =>
        `Array index ${index} is out of bounds for an array of length ${length}`,
    "eval.invalid-key-path": ({ path, detail }) =>
        `Invalid key path ${quoteLiteral(path)}${detail ? `: ${detail}` : ""}`,
    "eval.type-mismatch": ({ subject, expected, actual }) =>
        `${subject} must be ${expected} but found ${actual}`,
    "eval.argument-count": ({ name, expected, actual }) =>
        `${name} expects ${expected} argument(s) but received ${actual}`,
    "eval.argument-type": ({ name, position, expected, actual }) =>
        `${name} argument ${position} must be ${expected} but found ${actual}`,
    "eval.invalid-argument": ({ name, detail }) => `${name}: ${detail}`,
    "eval.invalid-conversion": ({ value, target }) => `Cannot convert ${value} to ${target}`,
    "eval.missing-env": ({ name }) => `Environment variable ${quoteLiteral(name)} is not set`,

    // Evaluator: declarations and directives
    "eval.constant-assignment": ({ name }) => `Cannot modify constant ${quoteLiteral(name)}`,
    "eval.duplicate-export": ({ name }) => `Variable ${quoteLiteral(name)} is already exported`,
    "eval.not-exported": ({ name, path }) =>
        `Variable ${quoteLiteral(name)} is not exported by ${quoteLiteral(path)}`,
    "eval.remote-import": ({ specifier }) =>
        `Cannot import ${quoteLiteral(specifier)}: only paths and file: URLs can be imported`,
    "eval.unknown-modifier": ({ name }) => `Unknown modifier ${quoteLiteral(name)}`,
    "eval.unknown-directive": ({ name }) => `Unknown directive ${quoteLiteral(name)}`,
    "eval.invalid-result": ({ kind, name, expected, actual }) =>
        `${kind === "modifier" ? "Modifier" : "Directive"} ${quoteLiteral(name)} must return ${expected} but returned ${actual}`,
    "eval.function-threw": ({ kind, name, message }) =>
        `${kind === "modifier" ? "Modifier" : "Directive"} ${quoteLiteral(name)} threw during evaluation: ${message}`,
    "eval.resolver-no-match": () => "Resolver did not match any branch",
    "eval.circular-file": ({ chain }) =>
        `Circular file evaluation${chain.length > 0 ? `: ${chain.join(" -> ")}` : ""}`,
    "eval.no-file-loader": ({ specifier }) =>
        `No file loader is configured${specifier ? ` for ${quoteLiteral(specifier)}` : ""}`,
    "eval.file-load-failed": ({ specifier, from, message }) =>
        `Failed to load ${quoteLiteral(specifier)}${from ? ` from ${quoteLiteral(from)}` : ""}: ${message}`,

    // Evaluator: internal
    "eval.custom": ({ message }) => message,
    "eval.too-deep": () => "Value is nested too deeply",
    "eval.internal": ({ message }) => `Internal evaluation error${message ? `: ${message}` : ""}`,
});
