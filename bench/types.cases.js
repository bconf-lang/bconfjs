/**
 * @param {number} count
 * @param {(index: number) => string} line
 * @returns {string}
 */
function lines(count, line) {
    return Array.from({ length: count }, (_, index) => line(index)).join("\n");
}

const SERVER = `$Server = @type {
    host = @type string : { min = 1 }
    port ?= @type int : { min = 1; max = 65535 }
    tags = @type array :: string
    mode ?= ("dev" | "prod")
}`;

/**
 * Documents with types and schemas, each built from `size` repeated parts.
 *
 * @type {{ name: string; source: (size: number) => string }[]}
 */
export const typeCases = [
    {
        name: "type definitions",
        source: (size) =>
            lines(
                size,
                (i) =>
                    `$T${i} = @type { host = @type string; port ?= @type int : { min = ${i} }; tags = @type array :: string; mode ?= ("dev" | "prod") }`,
            ),
    },
    {
        name: "type expansion",
        source: (size) =>
            `${SERVER}\n${lines(size, (i) => `$T${i} = @type { ...$Server; name${i} = @type string }`)}`,
    },
    {
        name: "schema over an array of blocks",
        source: (size) =>
            `${SERVER}\n@schema { servers = @type array :: $Server }\nservers = [\n${lines(
                size,
                (i) =>
                    `    { host = "h${i}"; port = ${(i % 65_535) + 1}; tags = ["a", "b"]; mode = "dev" },`,
            )}\n]`,
    },
    {
        name: "schema in every block",
        source: (size) =>
            `${SERVER}\n${lines(
                size,
                (i) => `server${i} = { @schema $Server; host = "h${i}"; port = 80; tags = [] }`,
            )}`,
    },
    {
        name: "pattern keys",
        source: (size) =>
            `@schema { "x-\${@type string}-\${@type string : { max = 8 }}" = @type int }\n${lines(
                size,
                (i) => `x-header-key${i} = ${i}`,
            )}`,
    },
    {
        name: "strict schema",
        source: (size) =>
            `$Key = @type int\n@schema { "\${@type string}" = $Key } : { strict }\n${lines(
                size,
                (i) => `key${i} = ${i}`,
            )}`,
    },
    {
        name: "recursive type",
        source: (size) =>
            `$Node = @type { value = @type int; children ?= @type array :: self }\n@schema { root = $Node }\nroot = { value = 0; children = [\n${lines(
                size,
                (i) => `    { value = ${i}; children = [{ value = ${i} }] },`,
            )}\n] }`,
    },
    {
        name: "union with many values",
        source: (size) =>
            `$Name = @type (${lines(size, (i) => `| "name${i}"`)})\n@schema { names = @type array :: ($Name | null) }\nnames = [${"null, ".repeat(size)}]`,
    },
];
