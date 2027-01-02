/**
 * Everything a CLI needs to keep one process running in the background: start
 * and stop it, run it at sign-in, and read how it is doing. ACP Router's own
 * commands and other products' CLIs share it; each passes its own state folder
 * and service names.
 */
export {
  configFilePath,
  type HeartbeatInfo,
  logFilePath,
  pidFilePath,
} from "../config";
export {
  type BackgroundContext,
  type BackgroundProcessOptions,
  type BackgroundWork,
  runBackgroundProcess,
} from "./background-process";
export {
  type BridgeLaunch,
  type BridgeStatus,
  type LocalDaemonState,
  resolveBridgeStatus,
  resolveLocalDaemonState,
  type StopResult,
  startDetached,
  stopDaemon,
  tailLog,
} from "./local-daemon";
export {
  installPersistentService,
  type PersistentServiceSpec,
  type PersistentServiceStatus,
  readPersistentServiceStatus,
  restartPersistentService,
  type ServiceIdentity,
  type ServiceManagerDependencies,
  startPersistentService,
  stopPersistentService,
  uninstallPersistentService,
} from "./service-manager";
