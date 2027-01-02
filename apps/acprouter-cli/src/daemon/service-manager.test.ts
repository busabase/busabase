import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  installPersistentService,
  LAUNCHD_LABEL,
  type PersistentServiceSpec,
  readPersistentServiceStatus,
  renderServiceDefinition,
  restartPersistentService,
  type ServiceCommandResult,
  type ServiceIdentity,
  type ServiceManagerDependencies,
  SYSTEMD_UNIT_NAME,
  startPersistentService,
  stopPersistentService,
  uninstallPersistentService,
  WINDOWS_TASK_NAME,
} from "./service-manager";

describe("native persistent service manager", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function fixture(): { spec: PersistentServiceSpec; userHome: string } {
    const userHome = mkdtempSync(join(tmpdir(), "acprouter-service-home-"));
    roots.push(userHome);
    const home = join(userHome, ".acprouter");
    return {
      userHome,
      spec: {
        home,
        workingDirectory: join(userHome, "work dir"),
        executable: "/usr/bin/node",
        cliEntry: join(userHome, "bin", "acprouter.mjs"),
        logPath: join(home, "bridge.log"),
      },
    };
  }

  it("renders definitions that keep the same hidden bridge command", () => {
    const { spec } = fixture();
    const systemd = renderServiceDefinition("systemd-user", spec);
    expect(systemd).toContain(`ExecStart="/usr/bin/node" "${spec.cliEntry}" __run-bridge`);
    expect(systemd).toContain("Restart=always");
    expect(systemd).toContain("WantedBy=default.target");

    const launchd = renderServiceDefinition("launchd-user", spec);
    expect(launchd).toContain(`<string>${LAUNCHD_LABEL}</string>`);
    expect(launchd).toContain("<key>RunAtLoad</key>");
    expect(launchd).toContain("<key>KeepAlive</key>");
    expect(launchd).toContain(`<string>${spec.cliEntry}</string>`);

    const task = renderServiceDefinition("scheduled-task", spec);
    expect(task).toContain("/usr/bin/node");
    expect(task).toContain("__run-bridge");
    expect(task).not.toContain("bridgeCredential");
  });

  it("installs, inspects, restarts, stops and uninstalls a systemd user service", () => {
    const { spec, userHome } = fixture();
    const calls: string[] = [];
    const runCommand = (command: string, args: string[]): ServiceCommandResult => {
      calls.push([command, ...args].join(" "));
      if (args[1] === "is-enabled") return { status: 0, stdout: "enabled\n", stderr: "" };
      if (args[1] === "is-active") return { status: 0, stdout: "active\n", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    };
    const deps: ServiceManagerDependencies = {
      platform: "linux",
      // Do not inherit the runner's XDG_CONFIG_HOME. The test must keep its
      // generated unit inside the temporary userHome or it can start a real
      // acprouter.service that races the daemon integration tests.
      env: {},
      userHome,
      runCommand,
    };

    const installed = installPersistentService(spec, deps);
    expect(installed.manager).toBe("systemd-user");
    expect(installed.definitionPath).toBe(
      join(userHome, ".config", "systemd", "user", SYSTEMD_UNIT_NAME),
    );
    expect(existsSync(installed.definitionPath as string)).toBe(true);
    expect(readFileSync(installed.definitionPath as string, "utf8")).toContain(spec.home);

    expect(readPersistentServiceStatus(deps)).toMatchObject({
      manager: "systemd-user",
      installed: true,
      enabled: true,
      running: true,
    });
    expect(startPersistentService(deps).action).toBe("started");
    expect(stopPersistentService(deps).action).toBe("stopped");
    expect(restartPersistentService(deps).action).toBe("restarted");
    expect(uninstallPersistentService(deps).action).toBe("uninstalled");
    expect(existsSync(installed.definitionPath as string)).toBe(false);
    expect(calls.some((call) => call.includes("enable acprouter.service"))).toBe(true);
    expect(calls.some((call) => call.includes("disable --now acprouter.service"))).toBe(true);
  });

  it("leaves nothing installed on a computer without that service manager", () => {
    const { spec, userHome } = fixture();
    for (const platform of ["linux", "darwin"] as const) {
      const missing = Object.assign(new Error("spawnSync ENOENT"), { code: "ENOENT" });
      const deps: ServiceManagerDependencies = {
        platform,
        env: {},
        userHome,
        uid: () => 501,
        runCommand: () => ({ status: null, stdout: "", stderr: "", error: missing }),
      };
      expect(() => installPersistentService(spec, deps)).toThrow();
      expect(readPersistentServiceStatus(deps).installed).toBe(true);
      // What a caller does next: put back what the failed install left.
      expect(() => uninstallPersistentService(deps)).toThrow();
      expect(readPersistentServiceStatus(deps).installed).toBe(false);
      expect(stopPersistentService(deps).action).toBe("stopped");
    }
  });

  it("stops and removes a macOS agent over SSH, where its desktop session is not there", () => {
    const { spec, userHome } = fixture();
    const deps: ServiceManagerDependencies = {
      platform: "darwin",
      env: {},
      userHome,
      uid: () => 501,
      runCommand: (_command, args) =>
        args[0] === "bootout"
          ? { status: 125, stdout: "", stderr: "Domain does not support specified action" }
          : { status: 0, stdout: "", stderr: "" },
    };
    installPersistentService(spec, deps);
    expect(stopPersistentService(deps).action).toBe("stopped");
    expect(uninstallPersistentService(deps).action).toBe("uninstalled");
    expect(readPersistentServiceStatus(deps).installed).toBe(false);
  });

  it("keeps another product's service apart from ACP Router's own", () => {
    const { spec, userHome } = fixture();
    const service: ServiceIdentity = {
      systemdUnit: "example-agents.service",
      launchdLabel: "com.example.agents",
      windowsTask: "Example agents",
      description: "Example local agents",
      args: ["daemon", "run"],
      notInstalled: "Run example daemon start first.",
    };
    const calls: string[] = [];
    const base: ServiceManagerDependencies = {
      platform: "linux",
      env: {},
      userHome,
      runCommand: (command, args) => {
        calls.push([command, ...args].join(" "));
        return { status: 0, stdout: "", stderr: "" };
      },
    };
    const deps = { ...base, service };
    expect(() => startPersistentService(deps)).toThrow("Run example daemon start first.");

    const own = installPersistentService(spec, base);
    const other = installPersistentService(spec, deps);
    expect(other.definitionPath).toBe(
      join(userHome, ".config", "systemd", "user", "example-agents.service"),
    );
    const definition = readFileSync(other.definitionPath as string, "utf8");
    expect(definition).toContain(`"${spec.cliEntry}" daemon run`);
    expect(definition).toContain("Description=Example local agents");
    // This product finds its own state, so it is not handed ACP Router's variable.
    expect(definition).not.toContain("ACPROUTER_HOME");

    calls.length = 0;
    expect(uninstallPersistentService(deps).action).toBe("uninstalled");
    expect(existsSync(other.definitionPath as string)).toBe(false);
    expect(existsSync(own.definitionPath as string)).toBe(true);
    expect(calls.some((call) => call.includes("acprouter"))).toBe(false);

    const launchd = renderServiceDefinition("launchd-user", spec, service);
    expect(launchd).toContain("<string>com.example.agents</string>");
    expect(launchd).not.toContain(LAUNCHD_LABEL);
  });

  it("uses the current-user task identity on Windows", () => {
    const { spec, userHome } = fixture();
    const commands: string[] = [];
    const runCommand = (command: string, args: string[]): ServiceCommandResult => {
      commands.push([command, ...args].join(" "));
      return {
        status: 0,
        stdout: args[0] === "/Query" ? '"ACP Router Bridge","Ready"\n' : "",
        stderr: "",
      };
    };
    const deps: ServiceManagerDependencies = { platform: "win32", userHome, runCommand };
    expect(readPersistentServiceStatus(deps)).toMatchObject({
      manager: "scheduled-task",
      installed: true,
    });
    expect(installPersistentService(spec, deps).manager).toBe("scheduled-task");
    expect(commands.join("\n")).toContain(`/TN ${WINDOWS_TASK_NAME}`);
  });
});
