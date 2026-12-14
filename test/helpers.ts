/** Helpers shared by the tests. */
import { expect, vi } from "vitest";
import { BconfError, type Diagnostic } from "../src/diagnostics/index.js";
import { Evaluator } from "../src/eval/index.js";
import { Parser } from "../src/parser/index.js";
import type { EvaluatorOpts, FileLoader } from "../src/eval/types.d.ts";
import type { DocumentNode } from "../src/parser/ast.d.ts";
import type { ParserOpts } from "../src/parser/types.d.ts";

export function parse(source: string, opts?: ParserOpts): DocumentNode {
    return new Parser(source, opts).parse().document;
}

export function parseRecovering(
    source: string,
    opts?: ParserOpts,
): { document: DocumentNode; diagnostics: Diagnostic[] } {
    return new Parser(source, { ...opts, recover: true }).parse();
}

export async function evalSource(source: string, opts?: EvaluatorOpts): Promise<unknown> {
    const { result } = await new Evaluator(opts).evaluate(parse(source));
    return result;
}

// Returns the error that `run` throws, after checking that it is a `BconfError`.
export function getThrown(run: () => unknown): BconfError {
    try {
        run();
    } catch (error) {
        expect(error).toBeInstanceOf(BconfError);
        return error as BconfError;
    }

    throw new Error("Expected the callback to throw");
}

// Returns the error that `promise` rejects with, after checking that it is a `BconfError`.
export async function getRejection(promise: Promise<unknown>): Promise<BconfError> {
    try {
        await promise;
    } catch (error) {
        expect(error).toBeInstanceOf(BconfError);
        return error as BconfError;
    }

    throw new Error("Expected the promise to reject");
}

export async function rejectSource(
    source: string,
    message: RegExp,
    opts?: EvaluatorOpts,
): Promise<void> {
    await expect(evalSource(source, opts)).rejects.toThrow(message);
}

// A loader for in-memory files. Specifiers must match a name in `files` exactly.
export function makeLoader(files: Record<string, string>): FileLoader {
    return (specifier) => {
        const source = files[specifier];

        if (source === undefined) {
            throw new Error(`Missing test file ${specifier}`);
        }

        return { id: specifier, source };
    };
}

// Replaces `fetch` until `vi.unstubAllGlobals()`. Returns the URLs that were requested.
export function stubFetch(handler: (url: string) => Response): string[] {
    const requested: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request): Promise<Response> => {
        const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requested.push(url);
        return handler(url);
    });
    return requested;
}
