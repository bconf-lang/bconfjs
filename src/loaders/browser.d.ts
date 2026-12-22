import type { LoadedFile } from "../eval/types.d.ts";

/**
 * Fetches files. Relative URLs resolve from the importing file, or from the page or worker without
 * one.
 */
export declare function loadUrl(specifier: string, from?: string): Promise<LoadedFile>;
