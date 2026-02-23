/**
 * exec.ts — Robust subprocess execution with graceful degradation.
 *
 * Handles:
 *  - Massively increased maxBuffer (200 MB) to survive raw xcodebuild output.
 *  - Missing-tool detection that returns a clean install instruction instead of stack traces.
 *  - Timeout support.
 */

import { execFile } from "node:child_process";

/** 200 MB — enough for the largest xcodebuild logs. */
const MAX_BUFFER = 200 * 1024 * 1024;

/** Default timeout: 10 minutes. Builds can be long. */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

export interface ExecResult {
    stdout: string;
    stderr: string;
    exitCode: number;
}

/**
 * Map of CLI tool names to their Homebrew install commands.
 * Used for graceful degradation when a tool is missing.
 */
const INSTALL_HINTS: Record<string, string> = {
    xcbeautify: "brew install xcbeautify",
    xcodemake: "brew install xcodemake",
    periphery: "brew install peripheryapp/periphery/periphery",
    xcodebuild:
        "Xcode Command Line Tools are required. Run: xcode-select --install",
    xcrun: "Xcode Command Line Tools are required. Run: xcode-select --install",
};

/**
 * Execute a command and return structured output.
 * Never throws — always returns an ExecResult.
 */
export function exec(
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> }
): Promise<ExecResult> {
    return new Promise((resolve) => {
        const child = execFile(
            command,
            args,
            {
                maxBuffer: MAX_BUFFER,
                timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
                cwd: options?.cwd,
                env: { ...process.env, ...options?.env },
                shell: false,
            },
            (error, stdout, stderr) => {
                if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
                    const hint =
                        INSTALL_HINTS[command] ?? `brew install ${command}`;
                    resolve({
                        stdout: "",
                        stderr: `Tool missing: ${command} is not installed. Please run: ${hint}`,
                        exitCode: 127,
                    });
                    return;
                }
                resolve({
                    stdout: (stdout ?? "").toString(),
                    stderr: (stderr ?? "").toString(),
                    exitCode: error ? (error as any).code ?? 1 : 0,
                });
            }
        );

        // Safety: if the child process itself errors out (e.g. EPERM), still resolve.
        child.on("error", (err) => {
            const errno = err as NodeJS.ErrnoException;
            if (errno.code === "ENOENT") {
                const hint =
                    INSTALL_HINTS[command] ?? `brew install ${command}`;
                resolve({
                    stdout: "",
                    stderr: `Tool missing: ${command} is not installed. Please run: ${hint}`,
                    exitCode: 127,
                });
            } else {
                resolve({
                    stdout: "",
                    stderr: `Execution error: ${err.message}`,
                    exitCode: 1,
                });
            }
        });
    });
}

/**
 * Execute a shell pipeline (e.g. `xcodebuild | xcbeautify`).
 * Uses /bin/sh to handle piping.
 */
export function execPipe(
    pipeline: string,
    options?: { cwd?: string; timeoutMs?: number }
): Promise<ExecResult> {
    return new Promise((resolve) => {
        execFile(
            "/bin/sh",
            ["-c", pipeline],
            {
                maxBuffer: MAX_BUFFER,
                timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
                cwd: options?.cwd,
                env: process.env,
                shell: false,
            },
            (error, stdout, stderr) => {
                resolve({
                    stdout: (stdout ?? "").toString(),
                    stderr: (stderr ?? "").toString(),
                    exitCode: error ? (error as any).code ?? 1 : 0,
                });
            }
        );
    });
}
