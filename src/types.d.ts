import type { ErrorCode, EvaluationError } from "./errors.js";

export type TokenType =
    | "Illegal"
    | "EOF"
    | "Text" // Raw text content in strings and comments
    | "Boolean"
    | "Null"
    | "Integer"
    // This only covers exponents like `123e1` since dots are structurally significant,
    // so a float with a decimal point (eg. `123.4`) would be INTEGER DOT INTEGER,
    // while a float that has a decimal point AND an exponent (eg. `123.4e5`) would
    // be INTEGER DOT FLOAT
    | "Float"
    | "Identifier"
    | "MutableVar" // $mutable
    | "ConstantVar" // $$constant
    | "Directive" // @directive
    | "AssignOp" // =
    | "AppendOp" // <<
    | "ConditionalAssignmentOp" // ?=
    | "Dot" // .
    | "Comma" // |
    | "DollarLeftCurlyBrace" // ${
    | "LeftCurlyBrace" // {
    | "RightCurlyBrace" // }
    | "LeftSquareBracket" // [
    | "RightSquareBracket" // ]
    | "LeftParen" // (
    | "RightParen" // )
    | "Newline" // LF or CRLF
    | "Semicolon" // ;
    | "Spread" // ...
    | "Pipe" // |
    | "Arrow" // =>
    | "Comment" // //
    | "DoubleQuote" // "
    | "TripleQuote" // """
    | "EscapeSequence"; // \n, \t, \uXXXX, \UXXXXXXXX, etc.;

export type Token = {
    type: TokenType;
    literal: string;
    loc: SourceLocation;
};

export type ErrorParams = {
    found?: Token | undefined;
    expected?: string | undefined;
    expectedTypes?: string[] | undefined;
    literal?: string | undefined;
    immediate?: boolean | undefined;
    context?: string | undefined;
    detail?: string | undefined;
    hint?: string | undefined;
    message?: string | undefined;
    type?: string | undefined;
    actual?: string | number | undefined;
    index?: number | undefined;
    length?: number | undefined;
    name?: string | undefined;
    path?: string | undefined;
    fn?: string | undefined;
    position?: number | undefined;
    value?: string | undefined;
    target?: string | undefined;
    from?: string | undefined;
    specifier?: string | undefined;
    chain?: string | undefined;
};

export type SourceLocation = {
    /** 0-based UTF-16 code unit offset into the source. */
    offset: number;
    /** 1-based line number. */
    row: number;
    /** 1-based column number, counted in code points. */
    col: number;
};

export type RelatedInformation = {
    reason: string;
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
};

export type Diagnostic = {
    severity: "error" | "warning";
    code: ErrorCodeValue;
    /** Location-free description of the problem. */
    reason: string;
    loc?: SourceLocation | undefined;
    filename?: string | undefined;
    /** Optional number of source characters to underline. */
    length?: number | undefined;
    hint?: string | undefined;
    related?: RelatedInformation[] | undefined;
};

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

export type ParseResult = {
    document: DocumentNode;
    diagnostics: Diagnostic[];
    diagsTruncated: boolean;
};

export type LexerOpts = {
    /**
     * Whether or not an error should be thrown when encountering an illegal token. By default,
     * tokenization continues and illegal tokens are collected and returned
     *
     * @default false
     */
    throwOnIllegal?: boolean;

    /** Optional filename attached to diagnostics produced by the lexer. */
    filename?: string | undefined;
};

export type ParserOpts = {
    /**
     * Whether or not parsing should continue while parsing a bad document. When true, this will
     * create BadStatement and BadExpression nodes
     *
     * @default false
     */
    recover?: boolean;

    /** Optional filename attached to diagnostics produced by the parser. */
    filename?: string | undefined;

    /**
     * Maximum number of recovery diagnostics to record. Parsing continues after the limit, but
     * further diagnostics are suppressed.
     *
     * @default 100
     */
    maxDiagnostics?: number | undefined;
};

export type DocumentNode = {
    type: "doc";
    body: Statement[];
    comments?: CommentNode[];
    loc: SourceLocation;
};

export type Node = Statement | Expression;
export type Statement = KeyValueNode | DirectiveNode | SpreadNode | BadStatement;
export type Expression =
    | BlockLiteralNode
    | ArrayLiteralNode
    | IntLiteralNode
    | FloatLiteralNode
    | BooleanLiteralNode
    | NullLiteralNode
    | StringLiteralNode
    | VariablePathNode
    | ModifierNode
    | DirectiveNode
    | SpreadNode
    | ResolverNode
    | BadExpression;

export type KeyComponent =
    | IdentifierNode
    | VariableKeyComponent
    | IndexComponent
    | StringLiteralNode
    | BadExpression;

export type InnerCommentableNode =
    | BlockLiteralNode
    | ArrayLiteralNode
    | ModifierNode
    | ResolverNode
    | ResolverBranchNode
    | IndexComponent
    | EmbeddedValueChunk;

export type StringChunk = TextChunk | EmbeddedValueChunk | EscapeSequenceChunk | BadExpression;

export type CommentNode = {
    type: "comment";
    text: string;
    /** Whether the comment contained characters that are not allowed in comments. */
    invalid?: boolean;
    loc: SourceLocation;
};

export type AssignmentOperator = "=" | "?=" | "<<";

export type KeyValueNode = {
    type: "keyValue";
    path: KeyPathNode;
    op: AssignmentOperator;
    value: Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type DirectiveNode = {
    type: "directive";
    name: string;
    args: (IdentifierNode | Expression)[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type SpreadNode = {
    type: "spread";
    source: Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type KeyPathNode = {
    type: "keyPath";
    segments: KeyComponent[];
    loc: SourceLocation;
};

export type BlockLiteralNode = {
    type: "block";
    body: Statement[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type ArrayLiteralNode = {
    type: "array";
    values: Expression[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type IntLiteralNode = {
    type: "int";
    value: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type FloatLiteralNode = {
    type: "float";
    value: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type BooleanLiteralNode = {
    type: "boolean";
    value: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type NullLiteralNode = {
    type: "null";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type StringLiteralNode = {
    type: "string";
    chunks: StringChunk[];
    isMulti: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type TextChunk = {
    type: "textChunk";
    text: string;
    loc: SourceLocation;
};

export type EmbeddedValueChunk = {
    type: "embeddedValueChunk";
    value: Expression;
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type EscapeSequenceChunk = {
    type: "escapeSequenceChunk";
    value: string;
    loc: SourceLocation;
};

export type VariablePathNode = {
    type: "variable";
    segments: KeyComponent[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type ModifierNode = {
    type: "modifier";
    name: string;
    args: Expression[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type ResolverNode = {
    type: "resolver";
    branches: ResolverBranchNode[];
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type ResolverBranchNode = {
    type: "resolverBranch";
    condition?: ResolverBranchNode | Expression;
    value: ResolverBranchNode | Expression;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type IdentifierNode = {
    type: "identifier";
    name: string;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type VariableKeyComponent = {
    type: "variableKey";
    name: string;
    isConstant: boolean;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type IndexComponent = {
    type: "index";
    index: number;
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    innerComments?: CommentNode[];
    loc: SourceLocation;
};

export type BadStatement = {
    type: "badStatement";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type BadExpression = {
    type: "badExpression";
    leadingComments?: CommentNode[];
    trailingComments?: CommentNode[];
    loc: SourceLocation;
};

export type MaybePromise<T> = T | Promise<T>;

export type EvaluatedValue =
    | StringLiteralNode
    | IntLiteralNode
    | FloatLiteralNode
    | BooleanLiteralNode
    | NullLiteralNode
    | ArrayLiteralNode
    | BlockLiteralNode;

export type ResolvedValue =
    | string
    | number
    | boolean
    | null
    | ResolvedValue[]
    | { [key: string]: ResolvedValue };

export type LoadedFile = {
    id: string;
    source: string;
};

export type FileLoader = (specifier: string, from: string | undefined) => MaybePromise<LoadedFile>;

export type EvaluationState = Record<string, unknown>;

export type EvaluationContext = {
    loc: SourceLocation;
    env: Record<string, string | undefined>;
    state: EvaluationState;
    filename: string | undefined;
    fail(message: string): never;
    fail(error: EvaluationError): never;
    fail(
        code: ErrorCodeValue,
        params?: ErrorParams,
        opts?: { hint?: string; related?: RelatedInformation[]; cause?: unknown },
    ): never;
    evaluate(node: Expression): Promise<EvaluatedValue>;
    resolve(node: Expression): Promise<EvaluatedValue>;
    resolveKeyPath(path: KeyPathNode | string): Promise<EvaluatedValue>;
    hasKeyPath(path: KeyPathNode | string): Promise<boolean>;
    loadFile(specifier: string): Promise<LoadedFile>;
    evaluateFile(specifier: string): Promise<FileEvaluation>;
    runVariableDeclarations(block: BlockLiteralNode): Promise<void>;
    getVariable(name: string): ExportedVariable | undefined;
    exportVariable(name: string, loc?: SourceLocation): void;
    getExportedVariables(): ReadonlyMap<string, ExportedVariable>;
};

export type ExportedVariable = {
    value: EvaluatedValue;
    isConstant: boolean;
};

export type FileEvaluation = {
    root: BlockLiteralNode;
    exports: Map<string, ExportedVariable>;
};

export type ModifierFn = (
    args: EvaluatedValue[],
    ctx: EvaluationContext,
) => MaybePromise<EvaluatedValue>;

export type DirectiveResult = Statement | Expression | DocumentNode | undefined;

export type DirectiveFn = (
    args: (IdentifierNode | Expression)[],
    ctx: EvaluationContext,
) => MaybePromise<DirectiveResult>;

export type EvaluatorOpts = {
    filename?: string;
    env?: Record<string, string | undefined>;
    state?: EvaluationState;
    loadFile?: FileLoader;
    modifiers?: Record<string, ModifierFn>;
    directives?: Record<string, DirectiveFn>;
};
