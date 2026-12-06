import type {
    ArrayLiteralNode,
    BadExpression,
    BadStatement,
    BlockLiteralNode,
    BooleanLiteralNode,
    CommentNode,
    DirectiveNode,
    DocumentNode,
    EmbeddedValueChunk,
    EscapeSequenceChunk,
    Expression,
    FloatLiteralNode,
    IdentifierNode,
    IndexKeyComponent,
    IntLiteralNode,
    KeyComponent,
    KeyPathNode,
    KeyValueNode,
    ModifierNode,
    NullLiteralNode,
    ResolverBranchNode,
    ResolverNode,
    SpreadNode,
    Statement,
    StringChunk,
    StringLiteralNode,
    TextChunk,
    VariableKeyComponent,
    VariablePathNode,
} from "../ast/nodes.d.ts";
import type {
    DirectiveFn,
    EvaluatedValue,
    FileEvaluation,
    FileLoader,
    ModifierFn,
    ResolvedValue,
    ExportedVariable,
} from "./evaluation.js";
import type { EvaluatorOpts, LexerOpts, ParserOpts } from "./options.js";
import type { ParseResult, SourceLocation, Diagnostic } from "./diagnostics.js";
import type { Token, TokenType } from "./tokens.js";

export * from "./errors.js";
export type * from "./tokens.js";
export type * from "./diagnostics.js";
export type * from "../ast/builders.js";
export type * from "./options.js";
export type * from "./evaluation.js";

/** Token type names, keyed by themselves. */
export declare const TokenTypes: { readonly [K in TokenType]: K };

/** Character code points used by the lexer. */
export declare const Char: Readonly<Record<string, number>>;

export declare class Lexer {
    constructor(input: string, opts?: LexerOpts);

    readonly diagnostics: Diagnostic[];

    nextToken(): Token;

    reset(input: string, opts?: LexerOpts): void;

    tokenize(): Token[];
}

export declare function tokenize(input: string, opts?: LexerOpts): Token[];

export declare class Parser {
    constructor(tokens: Token[], opts?: ParserOpts);

    readonly diagnostics: Diagnostic[];
    readonly diagsTruncated: boolean;

    reset(tokens: Token[], opts?: ParserOpts): void;

    parseDocument(): DocumentNode;
}

/**
 * Parses source text. Unlike the public `parse`, this returns diagnostics and supports error
 * recovery when `recover` is set.
 */
export declare function parse(input: string, opts?: ParserOpts): ParseResult;

export declare class Evaluator {
    constructor(opts?: EvaluatorOpts);

    readonly exports: ReadonlyMap<string, ExportedVariable>;

    evaluate(document: DocumentNode): Promise<ResolvedValue>;

    load(specifier: string): Promise<ResolvedValue>;

    evaluateFile(specifier: string, loc?: SourceLocation): Promise<FileEvaluation>;
}

export declare function evaluate(
    document: DocumentNode,
    opts?: EvaluatorOpts,
): Promise<ResolvedValue>;

export declare function load(specifier: string, opts?: EvaluatorOpts): Promise<ResolvedValue>;

/** Default loader for the current environment: reads from disk in Node, fetches in browsers. */
export declare const defaultFileLoader: FileLoader;

export declare const builtinModifiers: Readonly<Record<string, ModifierFn>>;

export declare const builtinDirectives: Readonly<Record<string, DirectiveFn>>;

export declare function keyComponentName(component: KeyComponent): string;

export declare function primitiveToString(value: EvaluatedValue): string | undefined;

export declare function stringValue(value: StringLiteralNode): string;

export declare function createDocumentNode(body: Statement[], loc: SourceLocation): DocumentNode;

export declare function createCommentNode(text: string, loc: SourceLocation): CommentNode;

export declare function createKeyValueNode(
    path: KeyPathNode,
    op: KeyValueNode["op"],
    value: Expression,
    loc: SourceLocation,
): KeyValueNode;

export declare function createDirectiveNode(
    name: string,
    args: (IdentifierNode | Expression)[],
    loc: SourceLocation,
): DirectiveNode;

export declare function createSpreadNode(source: Expression, loc: SourceLocation): SpreadNode;

export declare function createKeyPathNode(
    segments: KeyComponent[],
    loc: SourceLocation,
): KeyPathNode;

export declare function createBlockLiteralNode(
    body: Statement[],
    loc: SourceLocation,
): BlockLiteralNode;

export declare function createArrayLiteralNode(
    values: Expression[],
    loc: SourceLocation,
): ArrayLiteralNode;

export declare function createIntLiteralNode(value: number, loc: SourceLocation): IntLiteralNode;

export declare function createFloatLiteralNode(
    value: number,
    loc: SourceLocation,
): FloatLiteralNode;

export declare function createBooleanLiteralNode(
    value: boolean,
    loc: SourceLocation,
): BooleanLiteralNode;

export declare function createNullLiteralNode(loc: SourceLocation): NullLiteralNode;

export declare function createStringLiteralNode(
    chunks: StringChunk[],
    isMulti: boolean,
    loc: SourceLocation,
): StringLiteralNode;

export declare function createTextChunk(text: string, loc: SourceLocation): TextChunk;

export declare function createEmbeddedValueChunk(
    value: Expression,
    loc: SourceLocation,
): EmbeddedValueChunk;

export declare function createEscapeSequenceChunk(
    value: string,
    loc: SourceLocation,
): EscapeSequenceChunk;

export declare function createVariablePathNode(
    segments: KeyComponent[],
    loc: SourceLocation,
): VariablePathNode;

export declare function createModifierNode(
    name: string,
    args: Expression[],
    loc: SourceLocation,
): ModifierNode;

export declare function createResolverNode(
    branches: ResolverBranchNode[],
    loc: SourceLocation,
): ResolverNode;

export declare function createResolverBranchNode(
    value: ResolverBranchNode | Expression,
    loc: SourceLocation,
    condition?: ResolverBranchNode | Expression,
): ResolverBranchNode;

export declare function createIdentifierNode(name: string, loc: SourceLocation): IdentifierNode;

export declare function createVariableKeyComponent(
    name: string,
    isConstant: boolean,
    loc: SourceLocation,
): VariableKeyComponent;

export declare function createIndexComponent(index: number, loc: SourceLocation): IndexKeyComponent;

export declare function createBadStatement(loc: SourceLocation): BadStatement;

export declare function createBadExpression(loc: SourceLocation): BadExpression;
