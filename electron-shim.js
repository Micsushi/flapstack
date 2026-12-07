const Module = require("module")
const originalRequire = Module.prototype.require

Module.prototype.require = function (id) {
  if (id === "electron") {
    if (process.versions && process.versions.electron) {
      const { builtinModules } = require("module")
      if (builtinModules.includes("electron")) {
        return require.cache["electron"] || originalRequire.call(this, "electron")
      }
      try {
        return process.electronBinding
          ? process.electronBinding("electron")
          : originalRequire.call(this, id)
      } catch (e) {}
    }
  }
  return originalRequire.call(this, id)
}
