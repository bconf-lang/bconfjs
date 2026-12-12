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
  value.
- `bconf.load(specifier, opts?)` reads a bconf file through the file loader, then parses and
  evaluates it.

Named exports:

- `BconfError`: the error class. Compare `error.code` against string codes such as
  `"eval.no-file-loader"`.

### Options

`evaluate` and `load` accept these options:

- `env`: environment values available to the `env()` modifier.
- `state`: a mutable object shared with custom modifiers and directives.
- `filename`: the path of the document being evaluated, used to resolve relative imports.
- `loadFile`: the loader for bconf files (see below).
- `modifiers` and `directives`: custom functions that extend or override the built-ins.

### File loading

`@import` and `bconf.load` read bconf files through a loader. The loader is only used for bconf
files.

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

### Custom modifiers and directives

Custom functions receive a context with these members:

- `loc`: the source location of the call.
- `env`: the `env` option.
- `state`: the `state` option.
- `filename`: the filename of the document being evaluated.
- `fail(message, opts?)`: throws a `BconfError` with code `"eval.custom"`.
- `evaluate(node)`: evaluates an expression node in the current scope.
- `resolve(node)`: evaluates an expression node in the current scope.
- `lookup(path)`: reads a key path from the document root. Returns a plain value, or `undefined`
  when the key does not exist.

### Subpath API

Each stage of the pipeline is exposed as its own entrypoint:

- `bconfjs/ast`: AST node types and builder functions.
- `bconfjs/diagnostics`: error classes, error codes, diagnostic types, and `formatDiagnostic`.
- `bconfjs/eval`: `evaluate`, `load`, the default file loader, and types. `evaluate` and `load`
  return `{ value, exports }`, where `exports` holds the variables exported with `@export`.
- `bconfjs/lexer`: token types and the `tokenize` helper, which returns `{ tokens, diagnostics }`.
- `bconfjs/parser`: the recovering `parse` function, parser options, and parse results.

Use these for custom tooling, such as editor integrations that need diagnostics and error
recovery:

```js
import { parse } from "bconfjs/parser";

const { document, diagnostics } = parse(source);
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
