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
};
