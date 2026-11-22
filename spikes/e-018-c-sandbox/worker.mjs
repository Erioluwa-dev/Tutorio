// Throwaway spike (E-018): the child-process half. Reads one JSON job on stdin, compiles each C program with
// clang (WebAssembly build) to wasm32-wasip1, runs it under a pure-JS WASI shim with an in-memory file system,
// and prints a JSON array of results. The parent (run.mjs) owns the timeout and the permission flags.
import { pathToFileURL } from "node:url";

// @yowasp/clang logs download progress with console.log, which would corrupt our stdout protocol.
console.log = console.info = console.warn = () => {};
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const job = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const { runClang } = await import(pathToFileURL(job.clangEntry).href);
const { WASI, File, OpenFile, PreopenDirectory, Fd } = await import(pathToFileURL(job.shimEntry).href);
process.stdout.write("READY\n");

const enc = new TextEncoder();
const dec = new TextDecoder();
class CappedOut extends Fd {
  constructor(sink) { super(); this.sink = sink; }
  fd_write(data) {
    this.sink.text += dec.decode(data, { stream: true });
    if (this.sink.text.length > job.outputCap) throw new Error("output cap");
    return { ret: 0, nwritten: data.byteLength };
  }
  fd_fdstat_get() {
    return { ret: 0, fdstat: { write_bytes(v) { v.setUint8(0, 4); v.setUint16(2, 0, true); v.setBigUint64(8, 0n, true); v.setBigUint64(16, 0n, true); } } };
  }
}

const results = [];
for (const p of job.programs) {
  const diagnostics = [];
  let wasm;
  try {
    const out = await runClang(
      ["clang", "--target=wasm32-wasip1", "-O0", "-Wall", "-Wno-unused", "-Wl,--max-memory=67108864", "-Wl,-z,stack-size=1048576", "main.c", "-o", "main.wasm"],
      { "main.c": p.source },
      { decodeASCII: false, stderr: (b) => { if (b) diagnostics.push(dec.decode(b)); }, stdout: () => {} },
    );
    wasm = out["main.wasm"];
  } catch {
    results.push({ ok: false, kind: "compile_error", diagnostics: diagnostics.join("").slice(0, 2000) });
    continue;
  }
  const out = { text: "" };
  const files = new Map(Object.entries(p.files ?? {}).map(([k, v]) => [k, new File(enc.encode(v))]));
  const root = new PreopenDirectory("/", files);
  const stdin = new OpenFile(new File(enc.encode(p.stdin ?? "")));
  const wasi = new WASI(["main"], [], [stdin, new CappedOut(out), new CappedOut({ text: "" }), root], { debug: false });
  let exitCode = null;
  let trap = null;
  try {
    const inst = await WebAssembly.instantiate(await WebAssembly.compile(wasm), { wasi_snapshot_preview1: wasi.wasiImport });
    exitCode = wasi.start(inst);
  } catch (e) {
    trap = String(e).split("\n")[0].slice(0, 120);
  }
  const written = {};
  for (const [name, f] of root.dir.contents) if (f instanceof File) written[name] = dec.decode(f.data);
  results.push({ ok: trap === null, kind: trap === null ? "ran" : "trap", exitCode, stdout: out.text, trap, files: written, diagnostics: diagnostics.join("").slice(0, 400) });
}
process.stdout.write(JSON.stringify(results));
