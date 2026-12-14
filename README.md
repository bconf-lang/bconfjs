# bconfjs

A JavaScript implementation of the bconf configuration language.

Requires Node.js 22.18 or newer.

## Usage

```js
import bconf from "bconfjs";

// From a file
const config = await bconf.load("./config.bconf");

// From text
const inline = await bconf.parse("port = 8080");
```

### API

The default export has two functions. Both return a promise of a plain JavaScript object, which
rejects with a `BconfError` on the first error:

- `bconf.parse(source, opts?)` parses and evaluates source text.
- `bconf.load(specifier, opts?)` does the same for a file, which it reads through the file loader.
  `specifier` may be a path or a `URL`.

To work with the syntax tree, or to evaluate one document several times, use the
[subpath API](#subpath-api).

Ints can be as large as 64 bits. One that a JavaScript number cannot hold exactly, above
`Number.MAX_SAFE_INTEGER` or below `Number.MIN_SAFE_INTEGER`, is a `bigint` in the result.
`JSON.stringify` throws on those unless you convert them first.

Assigning to an index outside an array fills the gap with `null`. One index can add up to 1,000,000
items, and more is an error.

Named exports:

- `BconfError`: the error class. Compare `error.code` against string codes such as
  `"eval.no-file-loader"`.

### Options

`parse` and `load` accept these options:

- `env`: environment values available to the `env()` modifier.
- `state`: a mutable object shared with custom modifiers and directives.
- `filename`: the path or URL of the document being evaluated. Errors name it, and relative imports
  resolve from it. It may be a `URL` object.
- `loadFile`: the loader for bconf files (see below).
- `maxImportDepth`: how deep imports can nest, 20 by default. It does not limit how many files one
  document imports.
- `modifiers` and `directives`: custom functions that extend or override the built-ins.

### File loading

`@import` and `bconf.load` read bconf files through a loader. The loader is only used for bconf
files. Files must be UTF-8.

- `@import` takes a path, a `file:` URL, which is treated as the path it contains, or an `http:` or
  `https:` URL. Any other URL is an error.
- A relative import path resolves from the document containing the `@import`: from the directory of a
  local file, or from the URL of a remote one. For a document that was not loaded from a file, that
  is its `filename`. A relative `filename` is resolved against the working directory in Node.js, and
  against the page or worker URL in browsers. Without a `filename`, imports resolve against those
  directly.
- A remote file cannot import local files. Its paths always resolve to a URL, and a `file:` URL is an
  error.
- Omit `loadFile` to use the default loader for your environment. In Node.js it reads paths from disk
  and fetches `http:` and `https:` URLs; in browsers it fetches everything.
- Pass `loadFile: null` to disable file access. Any import then fails with
  `"eval.no-file-loader"`, while the document's own variables and values still work.
- Pass a function to use your own loader. Its first argument is the import path as written, or the
  full URL of a remote file. The second is the filename of the document containing the `@import`. The
  `id` it returns is the absolute path or URL of the file, which imports in that file resolve from:

```js
const config = await bconf.load("config.bconf", {
    loadFile: (specifier, from) => ({ id: specifier, source: lookUp(specifier) }),
});
```

Wrap the default loader to restrict remote files, or to fetch them with your own headers or timeout:

```js
import { defaultFileLoader } from "bconfjs/eval";

const config = await bconf.load("./config.bconf", {
    loadFile: (specifier, from) => {
        if (/^https?:/i.test(specifier)) {
            throw new Error("Remote files are not allowed");
        }
        return defaultFileLoader(specifier, from);
    },
});
```

The default loader follows redirects, so a server you allow can still send it to another one.

`source` can be a string or a `Uint8Array`. Prefer bytes when you read from a file or a response:
they are decoded as strict UTF-8, while `readFile(path, "utf8")` and `response.text()` silently
replace invalid bytes.

Each file is evaluated every time it is imported, so a custom function in a shared file runs once
per import. Only parsing is cached.

### Custom modifiers and directives

Custom modifiers take and return plain JavaScript values:

```js
const config = await bconf.parse(source, {
    modifiers: {
        double: ([value]) => value * 2,
        server: ([host], ctx) => ({ host, debug: ctx.env.DEBUG === "1" }),
    },
});
```

Whole numbers become ints and other numbers become floats, so a modifier cannot return `2.0` as a
float. Whole numbers above `Number.MAX_SAFE_INTEGER` also become floats, because they may already be
rounded. Return a `bigint` for an int that large.

Custom directives receive raw argument nodes and return nodes. Use `resolve` for plain values and
`toNode` to convert a plain value back to a node:

```js
const config = await bconf.parse(source, {
    directives: {
        // `@retry 3` adds a `retry` block to the document.
        retry: async ([limit], ctx) => ctx.toNode({ retry: { limit: await ctx.resolve(limit) } }),
    },
});
```

A directive can return nothing, or a string, number, boolean, null, block or array node. A parsed
document counts as a block. The node can contain variables, modifiers and other dynamic values,
which are resolved where the directive was called, but it cannot be one itself. Resolve those with
`evaluate` first.

To return a document, parse it with `Parser` from `bconfjs/parser`. Give it a `filename`, so that its
errors show positions in that file and its relative imports resolve from it. Without one, its errors
point at the directive call.

- Used as a statement, a returned block is merged into the surrounding block. Other nodes are errors.
- Used as a value, the node is the value, and returning nothing means `null`.

Contexts have these members:

- Shared: `loc` (the source location of the call), `env`, `state`, `filename`,
  `fail(message, opts?)`, `lookup(path)`. `loc` is computed only when it is read. `fail` throws a
  `BconfError` with code `"eval.custom"`. `lookup` reads a key path from the document root and
  returns a plain value, or `undefined` when the key does not exist.
- Modifiers: `args`, the arguments as AST nodes that start at the call. Use it when a modifier needs
  the int/float distinction. The nodes are only built when it is read.
- Directives: `evaluate(node)` returns the evaluated node, `resolve(node)` returns the plain value,
  and `toNode(value)` converts a plain value to a node that starts at the call's location.

### Subpath API

Each stage of the pipeline is exposed on its own subpath:

- `bconfjs`: the default export with `parse` and `load`, plus `BconfError`.
- `bconfjs/diagnostics`: `BconfError`, `LineIndex`, error codes and diagnostic types.
- `bconfjs/eval`: `Evaluator`, `defaultFileLoader` and types.
- `bconfjs/lexer`: `Lexer` and token types.
- `bconfjs/parser`: `Parser`, `parseTokens`, their options and the AST node types. Nodes are plain
  objects.

Use these for tooling that decides for itself how to lex, parse and evaluate. The caller chooses
whether bad input throws or is collected. `recover` controls both stages and defaults to false, so
both throw by default.

Set `endPositions: true` on the parser to add an `end` offset to every node, so
`source.slice(node.start, node.end)` is the node's full source text. Without it nodes carry only
`start`. A token ends at `token.offset + token.literal.length`.

A `keyValue` node keeps the written form: `op` is `null` when no operator was written, as in `a`
and `c { }`, and `value` is `null` only for a standalone key such as `a`, which means `true`.

Parse with recovery and collect every diagnostic:

```js
import { Parser } from "bconfjs/parser";

const parser = new Parser(source, { recover: true, endPositions: true });
const { document, diagnostics } = parser.parse();
```

`diagnostics` holds the lexer's diagnostics followed by the parser's own. An error's `loc` is always
the start of a token.

The parser does not keep the tokens it reads, and nodes don't include comments. A tool that needs
them, such as a formatter, can read the tokens itself and parse those. There is one `Comment` token
for each comment, with its offset:

```js
import { Lexer } from "bconfjs/lexer";
import { parseTokens } from "bconfjs/parser";

const { tokens, diagnostics: lexerDiagnostics } = new Lexer(source, { recover: true }).tokenize();
const { document, diagnostics } = parseTokens(tokens, source, { recover: true });
```

`parseTokens` takes the same options as `Parser`. Its `diagnostics` are only the parser's own.

bconf only reports errors, but the `Diagnostic` type also allows the severities `"warning"`,
`"info"` and `"hint"`, and other codes. A linter can use it for its own problems:

```ts
import type { Diagnostic } from "bconfjs/diagnostics";

const unused: Diagnostic<"lint.unused-variable"> = {
    severity: "warning",
    code: "lint.unused-variable",
    reason: "`$port` is never used",
};
```

Evaluate a document and get the variables it exports:

```js
import { Evaluator } from "bconfjs/eval";

const { result, exports } = await new Evaluator().evaluate(document);
```

`Evaluator` takes the same options as `bconf.parse`. Without a `filename`, it uses the one the
document was parsed with. `evaluator.load(path)` returns the same for a file.

Read tokens one at a time:

```js
import { Lexer } from "bconfjs/lexer";

const lexer = new Lexer(source);

while (true) {
    const token = lexer.nextToken();
    if (token.type === "EOF") {
        break;
    }

    console.log(token.literal);
}
```

### Locating offsets

Nodes carry plain source offsets. To turn one into a line and column, use `LineIndex`:

```js
import { LineIndex } from "bconfjs/diagnostics";

const lines = new LineIndex(source);
lines.locationAt(document.body[0].start); // { offset, row, col }
```

The first lookup collects the line starts; later lookups are binary searches.

## Benchmarks

`pnpm bench` measures parsing and evaluation for several document shapes in Node.js, and
`pnpm bench:browser` does the same in Chromium. Pass `-t` to run only some of them, such as
`pnpm bench -t evaluate`. `pnpm test` also checks that both stages scale linearly with document size.

## Releasing

```sh
pnpm release minor   # or patch, major
```

Run it on an up-to-date `main`. It bumps the version in `package.json`, pushes a `release/vX.Y.Z`
branch and prints a link that opens the PR, with the changes since the last release filled in. Add
`--pr` to open the PR from the terminal instead, which needs the
[GitHub CLI](https://cli.github.com/). Merging the PR publishes it; closing the PR cancels it.

On every push to `main`, the [publish workflow](.github/workflows/publish.yml) checks whether the
version in `package.json` has a tag. If not, it runs the CI checks, publishes to npm, then creates
the tag and GitHub release. If a step fails, use **Re-run failed jobs** on the workflow run.
