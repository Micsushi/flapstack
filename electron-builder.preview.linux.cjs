const packageJson = require("./package.json")

module.exports = {
  ...packageJson.build,
  appId: "dev.flapstack.app.preview",
  // Why: Electron Builder uses this name under /opt, where spaces prevent Chromium's sandbox from re-executing on some Debian hosts.
  productName: "Flapstack-Preview",
  npmRebuild: true,
  extraMetadata: {
    name: "flapstack-preview",
    desktopName: "flapstack-preview.desktop",
  },
  protocols: [
    {
      name: "Flapstack Preview",
      schemes: ["flapstack-preview"],
    },
  ],
  directories: {
    ...packageJson.build.directories,
    output: "release-preview",
  },
  linux: {
    ...packageJson.build.linux,
    executableName: "flapstack-preview",
  },
  deb: {
    ...packageJson.build.deb,
    afterInstall: "build/linux-after-install-preview.sh",
  },
}
