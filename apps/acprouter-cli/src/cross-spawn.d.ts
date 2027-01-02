declare module "cross-spawn" {
  import { spawn, spawnSync } from "node:child_process";
  const crossSpawn: typeof spawn & { sync: typeof spawnSync };
  export default crossSpawn;
}
