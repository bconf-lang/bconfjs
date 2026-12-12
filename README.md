# bconfjs

A JavaScript implementation of the bconf configuration language.

Requires Node.js 22.18 or newer.

## Usage

```js
import bconf from "bconfjs";

const config = await bconf.load("./config.bconf");
```

### API

The default export has three functions:

- `bconf.parse(source, opts?)` parses source text into a document. It throws a `BconfError` on the
  first syntax error. `opts.filename` is attached to error locations.
- `bconf.evaluate(document, opts?)` evaluates a parsed document and returns a plain JavaScript
  value. Each call starts from an empty scope.
- `bconf.load(specifier, opts?)` reads a file through the file loader, then parses and evaluates
  it.

Named exports:

- `BconfError`: the error class. Compare `error.code` against string codes such as
  `"eval.no-file-loader"`.

### Options

`evaluate` and `load` accept these options:

- `env`: environment values available to the `env()` modifier.
- `state`: a mutable object shared with custom modifiers and directives.
- `filename`: the path of the document being evaluated, used to resolve relative imports.
- `loadFile`: the file loader (see below).
- `modifiers` and `directives`: custom functions that extend or override the built-ins.

### File loading

`@import` and `bconf.load` read other files through a loader.

- Omit `loadFile` to use the default loader for your environment. In Node.js it reads from disk,
  resolving relative specifiers against the importing file's directory. In browsers it fetches
  URLs, resolving against the importing file's URL.
- Pass `loadFile: null` to disable file access. Any import then fails with
  `"eval.no-file-loader"`, while the document's own variables and values still work.
- Pass a function to use your own loader:

```js
const config = await bconf.load("config.bconf", {
    loadFile: (specifier, from) => ({ id: specifier, source: lookUp(specifier) }),
});
```

### Subpath API

Each stage of the pipeline is exposed as its own entrypoint:

- `bconfjs/ast`: AST node types and builder functions.
- `bconfjs/diagnostics`: error classes, error codes, diagnostic types, and `formatDiagnostic`.
- `bconfjs/eval`: evaluator, built-in modifiers and directives, and the default file loader.
- `bconfjs/lexer`: lexer, token types, and the `tokenize` helper, which returns `{ tokens, diagnostics }`.
- `bconfjs/parser`: parser, parser options, and parse results.

Use these for custom tooling, such as editor integrations that need diagnostics and error
recovery:

```js
import { parse } from "bconfjs/parser";

const { document, diagnostics } = parse(source, { recover: true });
```

Tokenize directly when needed:

```js
import { tokenize } from "bconfjs/lexer";

const { tokens, diagnostics } = tokenize(source);
```

## Benchmarks

`pnpm bench` measures parsing and evaluation for several document shapes in Node.js, and
`pnpm bench:browser` does the same in Chromium. Pass `-t` to run only some of them, such as
`pnpm bench -t evaluate`. `pnpm test` also checks that both stages scale linearly with document size.
