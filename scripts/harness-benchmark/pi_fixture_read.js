import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    const reason = "This benchmark permits reading the local fixture only.";
    if (event.toolName !== "read" || typeof event.input.path !== "string") {
      return { block: true, reason };
    }
    try {
      const root = await realpath(ctx.cwd);
      const target = await realpath(resolve(root, event.input.path));
      const fromRoot = relative(root, target);
      if (!fromRoot || isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(".." + sep)) {
        return { block: true, reason };
      }
      event.input.path = target;
    } catch {
      return { block: true, reason };
    }
  });
}
