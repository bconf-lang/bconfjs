# bconf test suite

Cases that every implementation of this version of bconf can check itself against. They are for the [specification](https://bconf-lang.org/en/specs/v0.7.1) of the same version.

A case only checks what a document resolves to, or that it is an error. The message of an error, and where or when it is found, are up to the implementation, so the text of an `error` is only an explanation.

The specification always takes precedence, so a case that does not match it is a mistake in the suite.

## Format

Each `.json` file is an array of cases about one part of the language, so that an implementation can check that part on its own:

- `spec`: each part of the syntax and evaluation, such as `spec/numbers.json`.
- `builtins`: each modifier and directive, such as `builtins/gt.json`. Importing over HTTP is separate, in `builtins/remote-files.json`.
- `types`: each built-in type, such as `types/string.json`, and the other parts of a type, such as `types/details.json`.

```json
[
    {
        "name": "An array can end with a trailing comma",
        "spec": "spec.md#arrays",
        "input": "ports = [80,]",
        "expected": {
            "output": {
                "type": "block",
                "value": { "ports": { "type": "array", "value": [{ "type": "int", "value": "80" }] } }
            }
        }
    },
    {
        "name": "An integer with a leading zero",
        "spec": "spec.md#numbers",
        "input": "port = 07",
        "expected": { "error": "An integer cannot have a leading zero" }
    }
]
```

| Key | Description |
| --- | --- |
| `name` | What the case checks. It is unique in its file. |
| `spec` | The section of the specification that the case checks. |
| `input` | The bconf document. |
| `expected` | Either `output`, the [value](#values) that the document resolves to, or `error`, the rule that the document breaks if it must fail. |
| `setup` | What the document needs, if anything. See [setup](#setup). |

### Values

Every value in `output` is an object with a `type` and a `value`, including the document itself, which is always a block:

| `type` | `value` |
| --- | --- |
| `block` | An object with a value for each key |
| `array` | An array of values |
| `string` | A string |
| `int` | A string with the integer in base 10, such as `"8080"` |
| `float` | A string with the float, such as `"0.5"`. It always has a decimal point and can have an exponent, such as `"1.0e+300"`. |
| `boolean` | `true` or `false` |
| `null` | `null` |

Numbers are strings so that a JSON parser does not round them. Read a float as the nearest double.

### Setup

Every key of `setup` is optional:

| Key | Description |
| --- | --- |
| `checkSchemas` | `true` if [schemas are checked](https://bconf-lang.org/en/specs/v0.7.1/types#when-schemas-are-checked). Otherwise, checking is off. |
| `env` | The environment variables, by name. |
| `files` | The content of other local files, by their path relative to the document. The document itself is named `main.bconf`. |
| `remote` | The responses of remote servers, by URL. |

The names of environment variables start with `BCONF_TEST_`. One that is not in `env` is not set.

Each response in `remote` has a `status`, which decides what else it has:

- `{ "status": 200, "body": "port = 8080" }` is a file with this content.
- `{ "status": 302, "location": "https://bconf-lang.org/test-suite/new/main.bconf" }` is a redirect to another URL in `remote`.
- `{ "status": 404 }`, or any other error status, is a request that fails.

The test can answer every request itself, so that it needs no network. The URLs also exist and respond like this, so that a test can request them instead.

## Adding cases

- Only check what the specification requires. If two careful readers could disagree about the result, the specification has to be clarified first.
- A document that must fail breaks exactly one rule, so that it cannot fail for another reason. A file that is missing on purpose is named `does-not-exist.bconf`.
- Put a remote file under `https://bconf-lang.org/test-suite/`, or under `https://tests.bconf-lang.org/` if it needs another status than 200 or 404, or a second server. Both get their responses from the cases, so a URL has the same response in every case and every version.
- Write invisible characters as escape sequences, such as `\u200b`.

Run `node scripts/check-tests.mjs` from the root of the repository to check the structure of every case.
