/**
 * get_project_info.ts — Discovery tool.
 *
 * Runs `xcodebuild -list -json` and returns only the condensed
 * { schemes, targets, configurations } object.
 */

import { exec } from "../utils/exec.js";

export interface ProjectInfo {
    project_name: string;
    schemes: string[];
    targets: string[];
    configurations: string[];
}

export async function getProjectInfo(args: {
    workspace?: string;
    project?: string;
}): Promise<ProjectInfo> {
    const cmdArgs = ["-list", "-json"];

    if (args.workspace) {
        cmdArgs.push("-workspace", args.workspace);
    } else if (args.project) {
        cmdArgs.push("-project", args.project);
    }

    const result = await exec("xcodebuild", cmdArgs);

    if (result.exitCode === 127) {
        throw new Error(result.stderr);
    }

    if (result.exitCode !== 0) {
        throw new Error(
            `xcodebuild -list failed (exit ${result.exitCode}): ${result.stderr.slice(0, 300)}`
        );
    }

    // xcodebuild -list -json sometimes prefixes non-JSON lines before the JSON block.
    // Find the first '{' and parse from there.
    const jsonStart = result.stdout.indexOf("{");
    if (jsonStart === -1) {
        throw new Error("No JSON output from xcodebuild -list.");
    }

    const raw = JSON.parse(result.stdout.slice(jsonStart));

    // The JSON structure is either { project: { ... } } or { workspace: { ... } }
    const root = raw.project ?? raw.workspace ?? {};

    return {
        project_name: root.projectName ?? root.name ?? "Unknown",
        schemes: root.schemes ?? [],
        targets: root.targets ?? [],
        configurations: root.configurations ?? [],
    };
}
