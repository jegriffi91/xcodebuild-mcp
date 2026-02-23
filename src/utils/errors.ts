/**
 * errors.ts — Build error parsing, isolation, and truncation.
 *
 * Implements the "Error Isolation" and "Strict Truncation" rules:
 *  - Regex-parse xcbeautify / raw xcodebuild output for file_path, line_number, error_message.
 *  - Cap at N errors and append a hidden-count note.
 */

export interface BuildError {
    file_path: string;
    line_number: number | null;
    error_message: string;
}

export interface BuildResult {
    success: boolean;
    errors: BuildError[];
    warnings_count: number;
    truncation_notice: string | null;
    raw_summary: string | null;
}

/**
 * Common error patterns emitted by xcodebuild and xcbeautify.
 *
 * Matches lines like:
 *   /path/to/File.swift:42:10: error: use of undeclared identifier 'foo'
 *   /path/to/File.m:10: error: expected ';'
 */
const ERROR_REGEX =
    /^(.+?):(\d+)(?::\d+)?:\s*(?:fatal )?error:\s*(.+)$/;

const WARNING_REGEX =
    /^(.+?):(\d+)(?::\d+)?:\s*warning:\s*(.+)$/;

/**
 * Parse build output into a structured, truncated BuildResult.
 *
 * @param output  Combined stdout+stderr from the build command.
 * @param maxErrors  Maximum errors to return (default 5).
 */
export function parseBuildOutput(
    output: string,
    maxErrors: number = 5
): BuildResult {
    const lines = output.split("\n");
    const allErrors: BuildError[] = [];
    let warningsCount = 0;

    for (const line of lines) {
        const errMatch = ERROR_REGEX.exec(line);
        if (errMatch) {
            allErrors.push({
                file_path: errMatch[1],
                line_number: parseInt(errMatch[2], 10),
                error_message: errMatch[3].trim(),
            });
            continue;
        }
        const warnMatch = WARNING_REGEX.exec(line);
        if (warnMatch) {
            warningsCount++;
        }
    }

    const totalErrors = allErrors.length;

    // De-duplicate identical errors (same file + line + message)
    const seen = new Set<string>();
    const uniqueErrors: BuildError[] = [];
    for (const err of allErrors) {
        const key = `${err.file_path}:${err.line_number}:${err.error_message}`;
        if (!seen.has(key)) {
            seen.add(key);
            uniqueErrors.push(err);
        }
    }

    const truncated = uniqueErrors.slice(0, maxErrors);
    const hiddenCount = uniqueErrors.length - truncated.length;

    // Determine success: no errors found at all.
    const success = totalErrors === 0;

    // Build a one-line summary if the build succeeded.
    let rawSummary: string | null = null;
    if (success) {
        const buildSucceeded = lines.find((l) =>
            l.includes("BUILD SUCCEEDED") || l.includes("Build Succeeded")
        );
        rawSummary = buildSucceeded?.trim() ?? "Build completed with no errors.";
    }

    return {
        success,
        errors: truncated,
        warnings_count: warningsCount,
        truncation_notice:
            hiddenCount > 0
                ? `...and ${hiddenCount} more error(s) hidden to save context. Fix these first.`
                : null,
        raw_summary: rawSummary,
    };
}
