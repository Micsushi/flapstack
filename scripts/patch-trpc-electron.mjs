import { createRequire } from "node:module"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const marker = "/* flapstack: preserve native async iterator disposal */"

function preserveAsyncDisposal(source) {
  if (source.includes(marker)) return source
  const guard =
    /if\s*\(t\[Symbol\.asyncDispose\]\)\s*throw new Error\("Symbol\.asyncDispose already exists"\);/g
  const matches = [...source.matchAll(guard)]
  if (matches.length !== 1)
    throw new Error("Unexpected trpc-electron async disposal implementation")
  return source.replace(guard, `if (t[Symbol.asyncDispose]) return t; ${marker}`)
}

function senderFrameGuard(event) {
  return `const frame = ${event}.sender.isDestroyed() ? null : ${event}.senderFrame;
    if (!frame || frame.isDestroyed()) {
      ipcAbort.abort();
      if (o.get(t) === ipcAbort) o.delete(t);
      return;
    }`
}

const ipcReplacements = {
  "main.cjs": [
    [
      "{},b=u=>{s.sender.isDestroyed()||s.reply(P,Oe(r._def._config,u))};try{const u=new AbortController,",
      `{},ipcAbort=new AbortController,b=u=>{${senderFrameGuard("s")}
    s.reply(P,Oe(r._def._config,u))};try{const u=ipcAbort,`,
    ],
    [
      'u.abort()}),b({id:c,result:{type:"started"}}),o.set(t,u)}catch(u)',
      'u.abort(),o.get(t)===u&&o.delete(t)}),o.set(t,u),b({id:c,result:{type:"started"}})}catch(u)',
    ],
    ['{type:"stopped"}});o.delete(t)', '{type:"stopped"}});o.get(t)===u&&o.delete(t)'],
    [
      '}),e.webContents.on("destroyed",()=>{this.detachWindow(e,t)})};const Ye=',
      '}),e.webContents.on("render-process-gone",()=>{I(this,p,W).call(this,{webContentsId:t})}),e.webContents.on("destroyed",()=>{this.detachWindow(e,t)})};const Ye=',
    ],
  ],
  "main.mjs": [
    [
      `        o.delete(t);
      } catch (ce) {`,
      `        if (o.get(t) === u) o.delete(t);
      } catch (ce) {`,
    ],
    [
      `{}, b = (u) => {
    n.sender.isDestroyed() || n.reply(
      D,
      Ae(r._def._config, u)
    );
  };
  try {
    const u = new AbortController(),`,
      `{}, ipcAbort = new AbortController(), b = (u) => {
    ${senderFrameGuard("n")}
    n.reply(D, Ae(r._def._config, u));
  };
  try {
    const u = ipcAbort,`,
    ],
    [
      `      }), u.abort();
    }), b({
      id: c,
      result: {
        type: "started"
      }
    }), o.set(t, u);`,
      `      }), u.abort();
      if (o.get(t) === u) o.delete(t);
    }), o.set(t, u), b({
      id: c,
      result: {
        type: "started"
      }
    });`,
    ],
    [
      `  }), e.webContents.on("destroyed", () => {
    this.detachWindow(e, t);
  });
};
const Ge =`,
      `  }), e.webContents.on("render-process-gone", () => {
    g(this, p, k).call(this, { webContentsId: t });
  }), e.webContents.on("destroyed", () => {
    this.detachWindow(e, t);
  });
};
const Ge =`,
    ],
  ],
}

function patchTrpcElectron(source, name) {
  return ipcReplacements[name].reduce((current, [before, after]) => {
    const previous = after.replace(
      "!frame || frame.isDestroyed()",
      "!frame || frame.isDestroyed() || frame.detached",
    )
    const preimages = previous === after ? [before] : [before, previous]
    const patched = current.split(after)
    if (patched.length === 2 && preimages.every((preimage) => !patched.join("").includes(preimage)))
      return current
    const present = preimages.filter((preimage) => current.includes(preimage))
    if (patched.length !== 1 || present.length !== 1 || current.split(present[0]).length !== 2)
      throw new Error(`Unexpected trpc-electron IPC implementation in ${name}`)
    return current.replace(present[0], after)
  }, preserveAsyncDisposal(source))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const require = createRequire(import.meta.url)
  const directory = dirname(require.resolve("trpc-electron/main"))
  const { version } = JSON.parse(readFileSync(join(directory, "..", "package.json"), "utf8"))
  if (version !== "0.1.2") throw new Error(`Unexpected trpc-electron version ${version}`)

  const outputs = Object.keys(ipcReplacements).map((name) => {
    const file = join(directory, name)
    const original = readFileSync(file, "utf8")
    return { file, original, source: patchTrpcElectron(original, name) }
  })
  for (const { file, original, source } of outputs) {
    if (source !== original) writeFileSync(file, source)
  }
}
