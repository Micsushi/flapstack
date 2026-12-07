const packageJson = require("./package.json")

module.exports = {
  ...packageJson.build,
  appId: "dev.flapstack.app.preview",
  productName: "Flapstack Preview",
  // Why: Cross-packaging on Apple Silicon otherwise ships arm64 native modules in an x64 Preview.
  npmRebuild: true,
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
}
