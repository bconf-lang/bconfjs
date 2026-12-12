export type ParserOpts = {
    /**
     * Whether or not parsing should continue while parsing a bad document. When true, this will
     * create BadStatement and BadExpression nodes and collect the errors as diagnostics. When
     * false, the parser throws a `BconfError` on the first error.
     *
     * @default false
     */
    recover?: boolean;

    /** Optional filename attached to diagnostics produced by the parser. */
    filename?: string | undefined;

    /**
     * Whether or not every node should have the offset just past its last character in `loc.end`.
     * This uses more memory, so only turn it on when the full source range of a node is needed.
     *
     * @default false
     */
    endPositions?: boolean;
};
