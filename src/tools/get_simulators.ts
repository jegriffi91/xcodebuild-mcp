/**
 * get_simulators.ts — Environment tool.
 *
 * Runs `xcrun simctl list devices --json` and returns ONLY booted simulators,
 * optionally filtered by OS version. Returns minimal { name, udid, state } objects.
 */

import { exec } from "../utils/exec.js";

export interface SimulatorInfo {
    name: string;
    udid: string;
    state: string;
    os_version: string;
}

export async function getSimulators(args: {
    os_version?: string;
}): Promise<SimulatorInfo[]> {
    const result = await exec("xcrun", ["simctl", "list", "devices", "--json"]);

    if (result.exitCode === 127) {
        throw new Error(result.stderr);
    }

    if (result.exitCode !== 0) {
        throw new Error(
            `simctl list failed (exit ${result.exitCode}): ${result.stderr.slice(0, 300)}`
        );
    }

    const raw = JSON.parse(result.stdout);
    const devices: Record<string, any[]> = raw.devices ?? {};
    const results: SimulatorInfo[] = [];

    for (const [runtime, sims] of Object.entries(devices)) {
        // runtime looks like "com.apple.CoreSimulator.SimRuntime.iOS-17-5"
        // Extract a human-readable OS version string.
        const osMatch = runtime.match(
            /SimRuntime\.(iOS|tvOS|watchOS|visionOS|macOS)-(.+)$/
        );
        const osVersion = osMatch
            ? `${osMatch[1]} ${osMatch[2].replace(/-/g, ".")}`
            : runtime;

        // Optional: filter by os_version substring match.
        if (
            args.os_version &&
            !osVersion.toLowerCase().includes(args.os_version.toLowerCase())
        ) {
            continue;
        }

        for (const sim of sims) {
            if (sim.state === "Booted") {
                results.push({
                    name: sim.name,
                    udid: sim.udid,
                    state: sim.state,
                    os_version: osVersion,
                });
            }
        }
    }

    return results;
}
