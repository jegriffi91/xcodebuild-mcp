/**
 * fast_incremental_build.ts — Efficiency & Caching.
 *
 * Runs `xcodemake` for significantly faster incremental builds.
 * Applies the same error isolation and truncation rules as build_project.
 */

import { exec } from "../utils/exec.js";
import { parseBuildOutput, type BuildResult } from "../utils/errors.js";

export interface FastBuildArgs {
    target?: string;
    max_errors?: number;
    extra_args?: string[];
}

export async function fastIncrementalBuild(
    args: FastBuildArgs
): Promise<BuildResult> {
    const cmdArgs: string[] = [];

    if (args.target) cmdArgs.push(args.target);
    if (args.extra_args) cmdArgs.push(...args.extra_args);

    const result = await exec("xcodemake", cmdArgs);

    if (result.exitCode === 127) {
        throw new Error(result.stderr);
    }

    const output = result.stdout + "\n" + result.stderr;
    return parseBuildOutput(output, args.max_errors ?? 5);
}
