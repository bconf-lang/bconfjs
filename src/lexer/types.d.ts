import type { Diagnostic } from "../diagnostics/types.d.ts";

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
    | "Word" // An unquoted directive argument, read only inside a directive's arguments
    | "Variable" // $name
    | "Directive" // @directive
    | "AssignOp" // =
    | "ConditionalAssignmentOp" // ?=
    | "Dot" // .
    | "Comma" // ,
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
    | "SingleQuote" // '
    | "TripleSingleQuote" // '''
    | "EscapeSequence"; // \n, \t, \uXXXX, \UXXXXXXXX, etc.;

/** What opens and closes a string. */
export type Quote = "DoubleQuote" | "TripleQuote" | "SingleQuote" | "TripleSingleQuote";

export type Token = {
    type: TokenType;
    literal: string;
    /** 0-based UTF-16 code unit offset of the first character. */
    offset: number;
};

export type LexerOpts = {
    /**
     * Whether or not tokenization should continue after an illegal character. When true, illegal
     * characters become `Illegal` tokens and the errors are collected as diagnostics. When false,
     * the lexer throws a `BconfError` on the first illegal character.
     *
     * @default false
     */
    recover?: boolean;

    /** Optional filename attached to diagnostics produced by the lexer. */
    filename?: string | URL | undefined;
};

export type TokenizeResult = {
    tokens: Token[];
    diagnostics: Diagnostic[];
};
