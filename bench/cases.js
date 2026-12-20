/**
 * @typedef {object} BenchmarkCase
 * @property {string} name What the document stresses
 * @property {(size: number) => string} source Builds a document with `size` repeated parts
 */

/**
 * @param {number} count
 * @param {(index: number) => string} line
 * @returns {string}
 */
function lines(count, line) {
    return Array.from({ length: count }, (_, index) => line(index)).join("\n");
}

/**
 * Document shapes that each stress one part of the pipeline.
 *
 * @type {BenchmarkCase[]}
 */
export const cases = [
    { name: "flat keys", source: (size) => lines(size, (i) => `key${i} = ${i}`) },
    { name: "dotted keys", source: (size) => lines(size, (i) => `root.group${i}.value = ${i}`) },
    {
        name: "nested blocks",
        source: (size) =>
            lines(
                size,
                (i) =>
                    `server${i} = {\n    host = "h${i}"\n    port = ${i}\n    tags = ["a", "b"]\n}`,
            ),
    },
    {
        name: "array index writes",
        source: (size) =>
            `list = [${"0, ".repeat(size)}]\n${lines(size, (i) => `list[${i}] = ${i}`)}`,
    },
    {
        name: "variable index writes",
        source: (size) =>
            `$list = [${"0, ".repeat(size)}]\n${lines(size, (i) => `$list[${i}] = ${i}`)}`,
    },
    {
        name: "variable path writes",
        source: (size) => `$config = {}\n${lines(size, (i) => `$config.key${i} = ${i}`)}`,
    },
    {
        name: "embedded values",
        source: (size) => `$name = "app"\n${lines(size, (i) => `key${i} = "\${$name}-${i}"`)}`,
    },
    {
        name: "modifiers and resolvers",
        source: (size) => lines(size, (i) => `key${i} = (gt(${i}, 10) => upper("a") | "b")`),
    },
    {
        name: "block spread",
        source: (size) => `$base = {\n${lines(size, (i) => `key${i} = ${i}`)}\n}\n...$base`,
    },
];
