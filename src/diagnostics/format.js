/**
 * @import {
 *   Diagnostic,
 *   SourceLocation
 * } from "./types.d.ts"
 */
import { formatLocation } from "./errors.js";

/**
 * Renders a diagnostic, optionally with a source frame.
 *
 * @param {Diagnostic} diagnostic
 * @param {string} [source]
 * @returns {string}
 */
export function formatDiagnostic(diagnostic, source) {
    const location = formatLocation(diagnostic);
    const header = `${location === undefined ? "" : `${location}: `}${diagnostic.severity}[${diagnostic.code}]: ${diagnostic.reason}`;
    const lines = [header];

    if (source !== undefined && diagnostic.loc !== undefined && source.length > 0) {
        lines.push(renderSourceFrame(diagnostic, source));
    }

    for (const related of diagnostic.related ?? []) {
        const relatedLocation = formatLocation(related);
        lines.push(
            `  = note: ${related.reason}${relatedLocation === undefined ? "" : ` (${relatedLocation})`}`,
        );
    }

    return lines.join("\n");
}

/**
 * @param {Diagnostic} diagnostic
 * @param {string} source
 * @returns {string}
 */
function renderSourceFrame(diagnostic, source) {
    const loc = /** @type {SourceLocation} */ (diagnostic.loc);
    const offset = Math.min(Math.max(loc.offset, 0), source.length);
    const lineStart = offset === 0 ? 0 : source.lastIndexOf("\n", offset - 1) + 1;
    const lineEnd = source.indexOf("\n", offset);
    const rawLine = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const column = Math.min(Math.max(offset - lineStart, 0), line.length);
    const displayLine = expandTabs(line);
    const caretIndent = expandTabs(line.slice(0, column)).length;
    const available = Math.max(line.length - column, 0);
    const width = Math.max(1, Math.min(diagnostic.length ?? 1, available));
    const rowLabel = String(loc.row);
    const gutter = " ".repeat(rowLabel.length);

    return [
        `  ${rowLabel} | ${displayLine}`,
        `  ${gutter} | ${" ".repeat(caretIndent)}${"^".repeat(width)}`,
    ].join("\n");
}

/**
 * @param {string} text
 * @returns {string}
 */
function expandTabs(text) {
    return text.replaceAll("\t", "    ");
}
