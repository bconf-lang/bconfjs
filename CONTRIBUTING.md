# Contributing

## Checks

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm format
```

`pnpm test:browser` runs the tests in Chromium.

## Spec tests

`test/suite/` has a copy of the [shared bconf test suite](https://bconf-lang.org/en/specs/v0.7.1/tests)
for each supported version of the spec, and `pnpm test` runs every one. Don't edit the files in it. To
add or update a version, run `pnpm fetch-suite` with its number, such as `pnpm fetch-suite 0.7.1`. To
drop one, delete its folder.

The tests in `src/` are for what the suite does not cover, such as error messages, syntax trees and
the JavaScript API.

## Benchmarks

`pnpm bench` measures parsing and evaluation in Node.js, and `pnpm bench:browser` in Chromium. Pass
`-t` to run only some of them, such as `pnpm bench -t evaluate`.

`pnpm test` also checks that both stages take linear time.

## Bundle size

`pnpm size` prints how much each entry point adds to a web page, bundled for browsers and minified,
with and without gzip. Pass a git ref to compare with it, such as `pnpm size main`.
