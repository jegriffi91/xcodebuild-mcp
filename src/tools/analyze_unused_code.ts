/**
 * analyze_unused_code.ts — Cleanup tool.
 *
 * Runs `periphery scan` and returns results grouped by file path,
 * paginated to 15 results per page.
 */

import { exec } from "../utils/exec.js";

export interface UnusedDeclaration {
    file_path: string;
    line_number: number | null;
    kind: string;
    name: string;
    message: string;
}

export interface UnusedCodeResult {
    declarations: UnusedDeclaration[];
    page: number;
    total_results: number;
    total_pages: number;
    has_more: boolean;
}

/**
 * Parse Periphery output lines.
 *
 * Periphery emits lines like:
 *   /path/to/File.swift:42:10: warning: Property 'foo' is unused
 *   /path/to/File.swift:10:3: warning: Function 'bar()' is unused
 *   /path/to/File.swift:5:1: warning: Class 'Baz' is unused
 */
const PERIPHERY_REGEX =
    /^(.+?):(\d+):\d+:\s*warning:\s*(?:(Protocol|Class|Struct|Enum|Function|Property|Initializer|Typealias|Method)\s+'([^']+)'\s+)?(.+)$/;

function parsePeripheryOutput(output: string): UnusedDeclaration[] {
    const lines = output.split("\n");
    const results: UnusedDeclaration[] = [];

    for (const line of lines) {
        const match = PERIPHERY_REGEX.exec(line.trim());
        if (match) {
            results.push({
                file_path: match[1],
                line_number: parseInt(match[2], 10),
                kind: match[3] ?? "Unknown",
                name: match[4] ?? "",
                message: match[5].trim(),
            });
        }
    }

    return results;
}

export async function analyzeUnusedCode(args: {
    page?: number;
    page_size?: number;
    project?: string;
    scheme?: string;
    targets?: string[];
    extra_args?: string[];
}): Promise<UnusedCodeResult> {
    const cmdArgs: string[] = ["scan"];

    if (args.project) cmdArgs.push("--project", args.project);
    if (args.scheme) cmdArgs.push("--schemes", args.scheme);
    if (args.targets) {
        for (const t of args.targets) {
            cmdArgs.push("--targets", t);
        }
    }
    if (args.extra_args) cmdArgs.push(...args.extra_args);

    const result = await exec("periphery", cmdArgs);

    if (result.exitCode === 127) {
        throw new Error(result.stderr);
    }

    // Periphery can exit non-zero when it finds issues (that's expected).
    const output = result.stdout + "\n" + result.stderr;
    const allDeclarations = parsePeripheryOutput(output);

    // ── Pagination ─────────────────────────────────────────
    const pageSize = Math.min(args.page_size ?? 15, 20); // Cap at 20
    const page = Math.max(args.page ?? 1, 1);
    const totalResults = allDeclarations.length;
    const totalPages = Math.max(1, Math.ceil(totalResults / pageSize));
    const startIdx = (page - 1) * pageSize;
    const pageItems = allDeclarations.slice(startIdx, startIdx + pageSize);

    return {
        declarations: pageItems,
        page,
        total_results: totalResults,
        total_pages: totalPages,
        has_more: page < totalPages,
    };
}
