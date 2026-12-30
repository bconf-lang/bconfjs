# Tooling

Formatters, linters and editors can use each stage on its own. `bconfjs/tooling` exports:

- `Lexer`, which splits text into tokens
- `Parser` and `parseTokens`, which build the syntax tree
- `Evaluator`, which `bconf.parse` and `bconf.load` use
- `LineIndex`, which turns offsets into lines and columns
- `findMismatches`, `describeMismatch` and `findKeyTypes`, which compare values with types
- types for tokens, syntax nodes, diagnostics and error codes

A bundle only includes the ones you import.

## Collecting errors

The lexer and parser throw on the first error. With `recover`, they continue and collect all of them
instead:

```js
import { Parser } from "bconfjs/tooling";

const { document, diagnostics } = new Parser("a = ]\nb = 1", { recover: true }).parse();
diagnostics[0].reason; // Expected a value, found `]`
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

## Checking values

A tool can compare its own values with types, without `@schema`. `findMismatches` returns everything
that is wrong, not only the first problem:

```js
import { fromPlain, typeDirective } from "bconfjs/core";
import { describeMismatch, Evaluator, findMismatches, Parser } from "bconfjs/tooling";

const { document } = new Parser("$T = @type { host = @type string; port = @type int }").parse();
let type;
await new Evaluator({
    directives: { type: async (args, ctx) => (type = await typeDirective(args, ctx)) },
}).evaluate(document);

const mismatches = findMismatches(fromPlain({ port: "80" }), type);
mismatches[1]; // { kind: "value", path: ["port"], expected: "`int`", found: '`"80"`' }
mismatches.map(describeMismatch);
// Missing key `host` of type `string`
// Expected `int` for `port`, found `"80"`
```

To tell mismatches apart, compare `kind` (`"value"`, `"missing"`, `"unknown"` or `"duplicate"`)
instead of the text.

If a tool does not know every value, two options keep it from reporting what may be fine:

- `isUnknown(value)`: nothing is known about the value, so it matches every type.
- `isPartial(value)`: the block or array can have more in it than it has here, as in
  `{ ...$unknown; port = 1 }`. Missing keys and items are not reported, but the ones that are there
  are still checked. An entry that the unknown part may have replaced has to be unknown itself. In an
  array, the items that the type lists by position are not checked, because their position can differ.

`findKeyTypes(type, key)` returns the types that a block type has for a key, whether it is listed,
matches pattern keys or falls under the contents.
