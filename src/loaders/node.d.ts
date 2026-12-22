import type { LoadedFile } from "../eval/types.d.ts";

/**
 * Reads files from disk. Relative paths resolve from the importing file, or from the working
 * directory without one. Remote files are an error, even in an optional import.
 */
export declare function loadFile(specifier: string, from?: string): Promise<LoadedFile>;

/** Reads files from disk like `loadFile`, and fetches `http:` and `https:` URLs. */
export declare function loadFileOrUrl(specifier: string, from?: string): Promise<LoadedFile>;
