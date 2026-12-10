const { copyFileSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

function addStorageImagePattern(config, value = process.env.STORAGE_PUBLIC_BASE_URL) {
  if (!value?.trim()) return;

  const url = URL.parse(value.trim());
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    !/^[a-z\d.-]+$/.test(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    console.warn("Ignoring invalid STORAGE_PUBLIC_BASE_URL for Next.js image optimization.");
    return;
  }

  // Next.js interprets pathname as a glob. Only the appended suffix is a wildcard.
  const prefix = url.pathname.replace(/\/+$/, "").replace(/[\\*?[\]{}()+!|]/g, "\\$&");
  config.images.remotePatterns ??= [];
  config.images.remotePatterns.push({
    protocol: url.protocol.slice(0, -1),
    hostname: url.hostname,
    port: url.port,
    pathname: `${prefix}/**`,
    search: "",
  });
}

module.exports = addStorageImagePattern;

if (require.main === module) {
  const serverPath = process.argv[2];
  const source = readFileSync(serverPath, "utf8");
  const marker = "process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(nextConfig)";
  if (source.split(marker).length !== 2) {
    throw new Error(
      "Unsupported Next.js standalone entry point. Review the runtime image configuration.",
    );
  }

  // Install next to the generated server so every image entry point uses the same policy.
  const helper = "configure-standalone-images.cjs";
  copyFileSync(__filename, join(dirname(serverPath), helper));
  writeFileSync(
    serverPath,
    source.replace(marker, () => `require('./${helper}')(nextConfig)\n${marker}`),
  );
}
