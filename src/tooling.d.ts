import type { Diagnostic, SourceLocation } from "./diagnostics/types.d.ts";
import type { Evaluation, EvaluatorOpts, ResolvedObject } from "./eval/types.d.ts";
import type { LexerOpts, Token, TokenizeResult } from "./lexer/types.d.ts";
import type { DocumentNode } from "./parser/ast.d.ts";
import type { ParseResult, ParserOpts } from "./parser/types.d.ts";

export type * from "./diagnostics/types.d.ts";
export type * from "./eval/types.d.ts";
export type * from "./lexer/types.d.ts";
export type * from "./parser/ast.d.ts";
export type { ParseResult, ParserOpts } from "./parser/types.d.ts";

export declare class Lexer {
    constructor(input: string, opts?: LexerOpts);

    /** Diagnostics collected so far, in source order. */
    readonly diagnostics: Diagnostic[];

    nextToken(): Token;

    tokenize(): TokenizeResult;
}

export declare class Parser {
    constructor(source: string, opts?: ParserOpts);

    parse(): ParseResult;
}

/**
 * Parses the tokens of `source`, for tools that also need the tokens themselves. The diagnostics
 * are only the parser's, because the lexer already returned its own. Use the same `recover` for
 * both.
 */
export declare function parseTokens(
    tokens: readonly Token[],
    source: string,
    opts?: ParserOpts,
): ParseResult;

export declare class Evaluator {
    constructor(opts?: EvaluatorOpts);

    /** Evaluates a parsed document. Starts from an empty scope. */
    evaluate<T extends object = ResolvedObject>(document: DocumentNode): Promise<Evaluation<T>>;

    /** Loads a bconf file through the file loader, then evaluates it. */
    load<T extends object = ResolvedObject>(specifier: string | URL): Promise<Evaluation<T>>;
}

/**
 * Maps source offsets to 1-based row and column numbers.
 *
 * Line starts are collected on the first call to `locationAt`, then found by binary search.
 */
export declare class LineIndex {
    constructor(source: string);
    locationAt(offset: number): SourceLocation;
}
