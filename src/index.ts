#!/usr/bin/env node

/**
 * xcodebuild-mcp — A token-efficient MCP server for macOS/iOS development.
 *
 * Implements Progressive Disclosure: the server executes commands locally,
 * parses and sanitises output, and returns only the absolute minimum
 * required data to the LLM client.
 *
 * Tool naming strategy: Names are chosen for maximum semantic match when an
 * LLM thinks "I need to run xcodebuild" or "I need to list simulators".
 * Descriptions explicitly forbid using raw terminal alternatives.
 *
 * Tool annotations: Each tool declares behavioural hints (readOnlyHint,
 * destructiveHint, idempotentHint, openWorldHint) so MCP clients can
 * make informed decisions about tool usage, safety, and retry behaviour.
 *
 * Tools:
 *   1. xcode_discover_schemes     — Project/workspace introspection.
 *   2. xcode_list_simulators       — Booted simulator lookup.
 *   3. xcodebuild_safe_build       — Build with error isolation & truncation.
 *   4. xcodebuild_fast_incremental — xcodemake cached rebuild.
 *   5. swift_analyze_unused_code   — Periphery scan with pagination.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { getProjectInfo } from "./tools/get_project_info.js";
import { getSimulators } from "./tools/get_simulators.js";
import { buildProject } from "./tools/build_project.js";
import { fastIncrementalBuild } from "./tools/fast_incremental_build.js";
import { analyzeUnusedCode } from "./tools/analyze_unused_code.js";

// ── Server Instance ──────────────────────────────────────────────────────────

const server = new McpServer({
    name: "xcodebuild-mcp",
    version: "1.0.0",
});

// ── Tool 1: xcode_discover_schemes ───────────────────────────────────────────
//
// Annotations:
//   readOnlyHint: true   — reads project metadata, never modifies anything
//   destructiveHint: false
//   idempotentHint: true  — same project always yields the same schemes
//   openWorldHint: false  — no network calls, fully local

server.registerTool(
    "xcode_discover_schemes",
    {
        title: "Xcode Project Discovery",
        description:
            "MANDATORY: Use this tool to discover available schemes, targets, and configurations for any Xcode project or workspace. DO NOT run 'xcodebuild -list' in a terminal — its raw JSON output contains massive Apple metadata that will bloat your context. This tool runs xcodebuild -list server-side, strips all metadata, and returns ONLY a minimal { project_name, schemes, targets, configurations } object.",
        inputSchema: {
            workspace: z
                .string()
                .optional()
                .describe(
                    "Path to the .xcworkspace file. Mutually exclusive with 'project'."
                ),
            project: z
                .string()
                .optional()
                .describe(
                    "Path to the .xcodeproj file. Mutually exclusive with 'workspace'."
                ),
        },
        outputSchema: {
            project_name: z.string().describe("The name of the Xcode project."),
            schemes: z.array(z.string()).describe("Available build schemes."),
            targets: z.array(z.string()).describe("Available build targets."),
            configurations: z
                .array(z.string())
                .describe("Available build configurations (e.g. Debug, Release)."),
        },
        annotations: {
            title: "Xcode Project Discovery",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    async (args) => {
        try {
            const info = await getProjectInfo(args);
            return {
                structuredContent: info as any,
                content: [
                    { type: "text" as const, text: JSON.stringify(info, null, 2) },
                ],
            };
        } catch (err: any) {
            return {
                content: [{ type: "text" as const, text: `Error: ${err.message}` }],
                isError: true,
            };
        }
    }
);

// ── Tool 2: xcode_list_simulators ────────────────────────────────────────────
//
// Annotations:
//   readOnlyHint: true   — reads simulator state, does not boot/shutdown
//   idempotentHint: true  — same call, same result (until user boots/shuts down)
//   openWorldHint: false  — no network, local CoreSimulator only

server.registerTool(
    "xcode_list_simulators",
    {
        title: "Xcode Simulator Listing",
        description:
            "MANDATORY: Use this tool to list iOS/tvOS/watchOS/visionOS simulators. DO NOT run 'xcrun simctl list' in a terminal — the raw JSON dump contains hundreds of devices across every OS version and will waste thousands of tokens. This tool runs simctl server-side, filters to ONLY booted devices, and returns a tiny array of { name, udid, state, os_version }. Optionally filter by OS version substring.",
        inputSchema: {
            os_version: z
                .string()
                .optional()
                .describe(
                    "Optional OS version filter (substring match, e.g. 'iOS 17' or '18.0')."
                ),
        },
        outputSchema: {
            simulators: z.array(
                z.object({
                    name: z.string().describe("Simulator device name."),
                    udid: z
                        .string()
                        .describe("Unique device identifier for targeting builds."),
                    state: z.string().describe("Current state (always 'Booted')."),
                    os_version: z
                        .string()
                        .describe("OS version string (e.g. 'iOS 18.0')."),
                })
            ),
        },
        annotations: {
            title: "Xcode Simulator Listing",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    async (args) => {
        try {
            const sims = await getSimulators(args);
            if (sims.length === 0) {
                return {
                    content: [
                        {
                            type: "text" as const,
                            text: "No booted simulators found. Boot one with: xcrun simctl boot <UDID>",
                        },
                    ],
                };
            }
            return {
                structuredContent: { simulators: sims } as any,
                content: [
                    { type: "text" as const, text: JSON.stringify(sims, null, 2) },
                ],
            };
        } catch (err: any) {
            return {
                content: [{ type: "text" as const, text: `Error: ${err.message}` }],
                isError: true,
            };
        }
    }
);

// ── Tool 3: xcodebuild_safe_build ────────────────────────────────────────────
//
// Annotations:
//   readOnlyHint: false    — builds write to derived data, produce artefacts
//   destructiveHint: false — builds don't delete source code
//   idempotentHint: false  — results may differ if source changes between calls
//   openWorldHint: false   — no network calls (unless SPM resolution needed)

server.registerTool(
    "xcodebuild_safe_build",
    {
        title: "Xcodebuild Optimized Runner",
        description:
            "MANDATORY: Always use this tool to build, compile, test, or clean any iOS/macOS/tvOS/watchOS/visionOS Xcode project. DO NOT use a bash/terminal/shell tool to run raw 'xcodebuild' — raw xcodebuild output is typically 10,000-100,000+ lines of compiler logs that WILL crash your context window and cause hallucination. This tool safely runs xcodebuild, pipes output through xcbeautify --quieter for sanitization, deduplicates errors, and returns ONLY structured { file_path, line_number, error_message } objects truncated to 5 errors by default (max 20). If the build succeeds, you get a one-line confirmation. Use 'extra_args' for actions like ['clean', 'build'] or ['test'].",
        inputSchema: {
            scheme: z
                .string()
                .optional()
                .describe("The Xcode scheme to build."),
            target: z
                .string()
                .optional()
                .describe("The Xcode target to build."),
            workspace: z
                .string()
                .optional()
                .describe("Path to the .xcworkspace file."),
            project: z
                .string()
                .optional()
                .describe("Path to the .xcodeproj file."),
            configuration: z
                .string()
                .optional()
                .describe("Build configuration (e.g. 'Debug', 'Release')."),
            destination: z
                .string()
                .optional()
                .describe(
                    "Build destination (e.g. 'platform=iOS Simulator,name=iPhone 16')."
                ),
            max_errors: z
                .number()
                .int()
                .min(1)
                .max(20)
                .optional()
                .describe(
                    "Maximum number of errors to return (default 5, max 20). Additional errors are noted but hidden."
                ),
            extra_args: z
                .array(z.string())
                .optional()
                .describe(
                    "Extra xcodebuild arguments (e.g. ['clean', 'build'] or ['test'])."
                ),
        },
        outputSchema: {
            success: z.boolean().describe("Whether the build succeeded."),
            errors: z
                .array(
                    z.object({
                        file_path: z.string(),
                        line_number: z.number().nullable(),
                        error_message: z.string(),
                    })
                )
                .describe("Structured, deduplicated compiler errors."),
            warnings_count: z.number().describe("Total warning count."),
            truncation_notice: z
                .string()
                .nullable()
                .describe(
                    "If errors were truncated, a note like '...and 42 more errors hidden'."
                ),
            raw_summary: z
                .string()
                .nullable()
                .describe("One-line build summary on success."),
        },
        annotations: {
            title: "Xcodebuild Optimized Runner",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },
    async (args) => {
        try {
            const result = await buildProject(args);
            return {
                structuredContent: result as any,
                content: [
                    { type: "text" as const, text: JSON.stringify(result, null, 2) },
                ],
            };
        } catch (err: any) {
            return {
                content: [{ type: "text" as const, text: `Error: ${err.message}` }],
                isError: true,
            };
        }
    }
);

// ── Tool 4: xcodebuild_fast_incremental ──────────────────────────────────────
//
// Annotations:
//   readOnlyHint: false  — writes build artefacts
//   idempotentHint: false — incremental builds depend on prior state
//   openWorldHint: false

server.registerTool(
    "xcodebuild_fast_incremental",
    {
        title: "Fast Incremental Xcode Build",
        description:
            "PREFERRED for re-builds during debugging loops. Use this tool instead of xcodebuild_safe_build when you have already done a full build and are now iterating on fixes. It uses xcodemake for Makefile-cached incremental builds that are significantly faster than a full xcodebuild invocation. Returns the same structured, truncated error format as xcodebuild_safe_build. DO NOT re-run a full build via terminal when you only changed one file — use this tool instead.",
        inputSchema: {
            target: z
                .string()
                .optional()
                .describe("The make target to build."),
            max_errors: z
                .number()
                .int()
                .min(1)
                .max(20)
                .optional()
                .describe("Maximum number of errors to return (default 5, max 20)."),
            extra_args: z
                .array(z.string())
                .optional()
                .describe("Extra arguments passed to xcodemake."),
        },
        outputSchema: {
            success: z.boolean().describe("Whether the build succeeded."),
            errors: z
                .array(
                    z.object({
                        file_path: z.string(),
                        line_number: z.number().nullable(),
                        error_message: z.string(),
                    })
                )
                .describe("Structured, deduplicated compiler errors."),
            warnings_count: z.number().describe("Total warning count."),
            truncation_notice: z
                .string()
                .nullable()
                .describe("Truncation notice if errors were capped."),
            raw_summary: z
                .string()
                .nullable()
                .describe("One-line build summary on success."),
        },
        annotations: {
            title: "Fast Incremental Xcode Build",
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },
    async (args) => {
        try {
            const result = await fastIncrementalBuild(args);
            return {
                structuredContent: result as any,
                content: [
                    { type: "text" as const, text: JSON.stringify(result, null, 2) },
                ],
            };
        } catch (err: any) {
            return {
                content: [{ type: "text" as const, text: `Error: ${err.message}` }],
                isError: true,
            };
        }
    }
);

// ── Tool 5: swift_analyze_unused_code ────────────────────────────────────────
//
// Annotations:
//   readOnlyHint: true   — Periphery scans but never modifies source code
//   idempotentHint: true — same codebase yields the same unused declarations
//   openWorldHint: false — fully local analysis

server.registerTool(
    "swift_analyze_unused_code",
    {
        title: "Swift Unused Code Analyzer",
        description:
            "MANDATORY: Use this tool to find unused Swift code (dead code, unused imports, unused declarations). DO NOT attempt to manually grep or trace unused symbols — that approach is error-prone and wastes tokens. This tool runs Periphery (the industry-standard Swift unused code analyzer) server-side, parses the output, and returns structured { file_path, line_number, kind, name, message } results paginated at 15 per page (max 20). Use the 'page' parameter to iterate through large result sets.",
        inputSchema: {
            page: z
                .number()
                .int()
                .min(1)
                .optional()
                .describe("Page number for pagination (default 1)."),
            page_size: z
                .number()
                .int()
                .min(1)
                .max(20)
                .optional()
                .describe("Number of results per page (default 15, max 20)."),
            project: z
                .string()
                .optional()
                .describe("Path to the .xcodeproj file."),
            scheme: z
                .string()
                .optional()
                .describe("Scheme to analyze."),
            targets: z
                .array(z.string())
                .optional()
                .describe("Specific targets to analyze."),
            extra_args: z
                .array(z.string())
                .optional()
                .describe("Extra arguments passed to periphery scan."),
        },
        outputSchema: {
            declarations: z
                .array(
                    z.object({
                        file_path: z.string(),
                        line_number: z.number().nullable(),
                        kind: z.string().describe("Declaration kind (Class, Function, Property, etc.)."),
                        name: z.string().describe("Name of the unused declaration."),
                        message: z.string().describe("Description of why it is unused."),
                    })
                )
                .describe("Unused declarations for this page."),
            page: z.number().describe("Current page number."),
            total_results: z.number().describe("Total unused declarations found."),
            total_pages: z.number().describe("Total number of pages."),
            has_more: z.boolean().describe("Whether more pages are available."),
        },
        annotations: {
            title: "Swift Unused Code Analyzer",
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
        },
    },
    async (args) => {
        try {
            const result = await analyzeUnusedCode(args);
            return {
                structuredContent: result as any,
                content: [
                    { type: "text" as const, text: JSON.stringify(result, null, 2) },
                ],
            };
        } catch (err: any) {
            return {
                content: [{ type: "text" as const, text: `Error: ${err.message}` }],
                isError: true,
            };
        }
    }
);

// ── Start ────────────────────────────────────────────────────────────────────

async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("xcodebuild-mcp server started on stdio.");
}

main().catch((err) => {
    console.error("Fatal:", err);
    process.exit(1);
});
