# Tooling

Formatters, linters and editors can use each stage on its own. `bconfjs/tooling` exports:

- `Lexer`, which splits text into tokens
- `Parser` and `parseTokens`, which build the syntax tree
- `Evaluator`, which `bconf.parse` and `bconf.load` use
- `LineIndex`, which turns offsets into lines and columns
- types for tokens, syntax nodes, diagnostics and error codes

A bundle only includes the ones you import.

## Collecting errors

The lexer and parser throw on the first error. With `recover`, they continue and collect all of them
instead:

```js
import { Parser } from "bconfjs/tooling";

const { document, diagnostics } = new Parser("a = ]\nb = 1", { recover: true }).parse();
diagnostics[0].reason; // Expected a value but found `]`
```

What could not be parsed becomes a `badStatement` or `badExpression` node in the document.

Your own tools can use the `Diagnostic` type too, with their own codes and the severities `"warning"`,
`"info"` and `"hint"`:

```ts
import type { Diagnostic } from "bconfjs/tooling";

const unused: Diagnostic<"lint.unused-variable"> = {
    severity: "warning",
    code: "lint.unused-variable",
    reason: "`$port` is never used",
};
```

## Positions

Every node has a `start` offset in the source. Pass `endPositions: true` to the parser to also get an
`end`, so that `source.slice(node.start, node.end)` is the text of the node.

Use `LineIndex` to turn an offset into a line and column:

```js
import { LineIndex } from "bconfjs/tooling";

const lines = new LineIndex("a = 1\nb = 2");
lines.locationAt(6); // { offset: 6, row: 2, col: 1 }
```

## Tokens and comments

The syntax tree has no comments. If you need them, read the tokens with the lexer and parse those, so
the source is only read once:

```js
import { Lexer, parseTokens } from "bconfjs/tooling";

const source = "port = 8080 // default";
const lexed = new Lexer(source, { recover: true }).tokenize();
const parsed = parseTokens(lexed.tokens, source, { recover: true });

const comments = lexed.tokens.filter((token) => token.type === "Comment");
const diagnostics = [...lexed.diagnostics, ...parsed.diagnostics];
```

`parseTokens` takes the same options as `Parser`, but only returns the parser's own diagnostics. A
token ends at `token.offset + token.literal.length`.

To read tokens one at a time, call `lexer.nextToken()` until its `type` is `"EOF"`. The lexer emits
`Word` tokens for unquoted directive arguments, so `parseTokens` sees them too.

## Evaluating a document

`Evaluator` takes the same options as `bconf.parse`, but only has the
[functions you pass](custom-functions.md#built-in-functions). It also returns the variables that a
document exports, and can evaluate the same document more than once:

```js
import { exportDirective } from "bconfjs/core";
import { Evaluator, Parser } from "bconfjs/tooling";

const { document } = new Parser("port = 8080\n@export { $debug = true }").parse();
const evaluator = new Evaluator({ directives: { export: exportDirective } });
const { result, exports } = await evaluator.evaluate(document);
// result is { port: 8080 }, and exports.get("$debug") is true
```

`evaluator.load(path)` does the same for a file.
