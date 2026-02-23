/**
 * build_project.ts — The Core Engine (HIGH BLOAT RISK).
 *
 * Runs `xcodebuild` piped through `xcbeautify --quieter`.
 * Parses the output for error isolation, de-duplicates, and truncates.
 * Returns a clean BuildResult with at most `max_errors` entries.
 */

import { exec, execPipe } from "../utils/exec.js";
import { parseBuildOutput, type BuildResult } from "../utils/errors.js";

export interface BuildProjectArgs {
    scheme?: string;
    target?: string;
    workspace?: string;
    project?: string;
    configuration?: string;
    destination?: string;
    max_errors?: number;
    extra_args?: string[];
}

/**
 * Check if xcbeautify is available. Returns true if installed.
 */
async function hasXcbeautify(): Promise<boolean> {
    const check = await exec("which", ["xcbeautify"]);
    return check.exitCode === 0;
}

export async function buildProject(
    args: BuildProjectArgs
): Promise<BuildResult> {
    // ── Assemble xcodebuild command ──────────────────────────
    const xcArgs: string[] = [];
    if (args.workspace) xcArgs.push("-workspace", args.workspace);
    if (args.project) xcArgs.push("-project", args.project);
    if (args.scheme) xcArgs.push("-scheme", args.scheme);
    if (args.target) xcArgs.push("-target", args.target);
    if (args.configuration) xcArgs.push("-configuration", args.configuration);
    if (args.destination) xcArgs.push("-destination", args.destination);
    if (args.extra_args) xcArgs.push(...args.extra_args);

    if (!args.scheme && !args.target) {
        throw new Error(
            "Either 'scheme' or 'target' must be provided for build_project."
        );
    }

    const maxErrors = args.max_errors ?? 5;

    // ── Try piping through xcbeautify for sanitised output ───
    const beautifyAvailable = await hasXcbeautify();

    let output: string;

    if (beautifyAvailable) {
        // Use xcbeautify --quieter to emit ONLY errors.
        const escapedArgs = xcArgs
            .map((a) => `'${a.replace(/'/g, "'\\''")}'`)
            .join(" ");
        const pipeline = `xcodebuild ${escapedArgs} 2>&1 | xcbeautify --quieter 2>&1`;
        const result = await execPipe(pipeline);
        output = result.stdout + "\n" + result.stderr;
    } else {
        // Graceful degradation: run xcodebuild directly and parse raw output.
        const result = await exec("xcodebuild", xcArgs);

        if (result.exitCode === 127) {
            throw new Error(result.stderr);
        }

        output = result.stdout + "\n" + result.stderr;
    }

    const buildResult = parseBuildOutput(output, maxErrors);

    // If xcbeautify was missing, prepend a one-line notice (but still return results).
    if (!beautifyAvailable && !buildResult.success) {
        buildResult.truncation_notice =
            `Note: xcbeautify not found; raw output was parsed. Install it for cleaner results: brew install xcbeautify` +
            (buildResult.truncation_notice
                ? `\n${buildResult.truncation_notice}`
                : "");
    }

    return buildResult;
}
