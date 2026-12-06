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
