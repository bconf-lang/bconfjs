# bconfjs

A JavaScript implementation of [bconf](https://bconf-lang.org), a configuration language made for
composing large or complex configurations. It implements version 0.6.0 of the spec.

## Install

```sh
npm install bconfjs
```

It works in browsers and in Node.js 22.18 or newer.

## Usage

```bconf
// config.bconf
$domain = "example.com"

server = {
    host = "api.${$domain}"
    port = int(env("PORT", "8080"))
    tls
}
```

```js
import bconf from "bconfjs";
import { loadFile } from "bconfjs/node";

const config = await bconf.load("./config.bconf", { loadFile, env: process.env });
// { server: { host: "api.example.com", port: 8080, tls: true } }
```

Use `parse` if you already have the text:

```js
const config = await bconf.parse("port = 8080");
// { port: 8080 }
```

Files are only read through the `loadFile` you pass, so text can't read files or make requests on its
own. In browsers, use `loadUrl` from `bconfjs/browser`. See [file loading](docs/file-loading.md).

Integers that a JavaScript number cannot hold exactly are returned as a `bigint`.

### Options

`load` and `parse` take the same options:

| Option           | Description                                                                         |
| ---------------- | ----------------------------------------------------------------------------------- |
| `env`            | Values for the `env()` modifier. Empty by default, so pass `process.env` to use it. |
| `filename`       | The path or URL of the text. Errors name it, and relative imports resolve from it.  |
| `modifiers`      | [Custom modifiers](docs/custom-functions.md#modifiers), by name.                    |
| `directives`     | [Custom directives](docs/custom-functions.md#directives), by name.                  |
| `state`          | An object that custom modifiers and directives can share.                           |
| `loadFile`       | Loads the files for `load` and `@import`. Both fail without it.                     |
| `maxImportDepth` | How deep imports can nest. 20 by default.                                           |
| `logger`         | An object such as `console` that receives warnings. Nothing is logged by default.   |

### Types and schemas

`@type` and `@schema` come from a separate import, so they only add to your bundle if you use them.
Without it, they do nothing and send a warning to the `logger`.

```js
import { typeDirectives } from "bconfjs/types";

const config = await bconf.load("./config.bconf", { loadFile, directives: typeDirectives });
```

With them registered, every `@schema` in the document and the files it imports is checked.

### Smaller bundles

`bconfjs/core` is the same, but without the built-in modifiers and directives. You import and pass
only the [ones you need](docs/custom-functions.md#built-in-functions).

### Errors

Both functions reject with a `BconfError` on the first problem:

```js
import bconf, { BconfError } from "bconfjs";

try {
    await bconf.parse("port = ", { filename: "app.bconf" });
} catch (error) {
    if (error instanceof BconfError) {
        error.message; // Expected a value but found end of input at app.bconf:1:8
        error.code; // syntax.unexpected
        error.filename; // app.bconf
        error.loc; // { offset: 7, row: 1, col: 8 }
    }
}
```

## More

- [File loading](docs/file-loading.md): the loaders for Node.js and browsers, remote files, and
  loading files yourself.
- [Custom functions](docs/custom-functions.md): add your own modifiers and directives.
- [Tooling](docs/tooling.md): use the lexer, parser and evaluator for formatters, linters and
  editors.
- [Contributing](CONTRIBUTING.md): checks and benchmarks.
