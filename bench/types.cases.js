/**
 * @param {number} count
 * @param {(index: number) => string} line
 * @returns {string}
 */
function lines(count, line) {
    return Array.from({ length: count }, (_, index) => line(index)).join("\n");
}

const SERVER = `$Server = @type block : {
    host = @type string : { min = 1 }
    port ?= @type int : { min = 1; max = 65535 }
    tags = [...@type string]
    mode ?= ("dev" | "prod")
}`;

/**
 * Documents with types and schemas, each built from `size` repeated parts. `checked` documents are
 * evaluated both with and without `checkSchemas`, to show what checking costs.
 *
 * @type {{ name: string; checked: boolean; source: (size: number) => string }[]}
 */
export const typeCases = [
    {
        name: "type definitions",
        checked: false,
        source: (size) =>
            lines(
                size,
                (i) =>
                    `$T${i} = @type block : { host = @type string; port ?= @type int : { min = ${i} }; tags = [...@type string]; mode ?= ("dev" | "prod") }`,
            ),
    },
    {
        name: "type expansion",
        checked: false,
        source: (size) =>
            `${SERVER}\n${lines(size, (i) => `$T${i} = @type $Server : { name${i} = @type string }`)}`,
    },
    {
        name: "schema over an array of blocks",
        checked: true,
        source: (size) =>
            `${SERVER}\n@schema block : { servers = [...$Server] }\nservers = [\n${lines(
                size,
                (i) =>
                    `    { host = "h${i}"; port = ${(i % 65_535) + 1}; tags = ["a", "b"]; mode = "dev" },`,
            )}\n]`,
    },
    {
        name: "schema in every block",
        checked: true,
        source: (size) =>
            `${SERVER}\n${lines(
                size,
                (i) => `server${i} = { @schema $Server; host = "h${i}"; port = 80; tags = [] }`,
            )}`,
    },
    {
        name: "pattern keys",
        checked: true,
        source: (size) =>
            `@schema block : { "x-\${@type string}-\${@type string : { max = 8 }}" = @type int }\n${lines(
                size,
                (i) => `x-header-key${i} = ${i}`,
            )}`,
    },
    {
        name: "strict schema",
        checked: true,
        source: (size) =>
            `$Key = @type int\n@schema block : { "\${@type string}" = $Key } { strict }\n${lines(
                size,
                (i) => `key${i} = ${i}`,
            )}`,
    },
    {
        name: "recursive type",
        checked: true,
        source: (size) =>
            `$Node = @type block : { value = @type int; children ?= [...@type self] }\n@schema block : { root = $Node }\nroot = { value = 0; children = [\n${lines(
                size,
                (i) => `    { value = ${i}; children = [{ value = ${i} }] },`,
            )}\n] }`,
    },
];
