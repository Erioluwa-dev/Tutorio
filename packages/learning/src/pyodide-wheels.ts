// These pinned wheels are not in the npm `pyodide` package (Pyodide fetches them from its CDN), and the sandbox has no
// network, so they are fetched at install time (scripts/fetch-pyodide-wheels.ts) into vendor/pyodide/, which git
// ignores. The hashes are those in the pinned release's pyodide-lock.json; the sandbox checks them again before
// loading. Changing the pinned `pyodide` version means updating this list from that release's lock file. T-011.

/** The Pyodide release these wheels belong to. Must equal the installed `pyodide` package version. */
export const PYODIDE_VERSION = "0.29.4";

export const WHEELS = [
  { file: "sqlite3-1.0.0-cp313-cp313-pyemscripten_2025_0_wasm32.whl", sha256: "3d64fee45743c2d9662110709086b342a226389253b0ea7f531a92845b008fea" },
  { file: "mpmath-1.3.0-py3-none-any.whl", sha256: "a6a52e89fcce4f80c3ef7c55dcca5d8c0a5b51a16e4541086b93892877040af6" },
  { file: "sympy-1.13.3-py3-none-any.whl", sha256: "87a5b10d3ce6001fe5db3634e73ecfdf1475478bc0dbc114ce5b8c6e7959485f" },
] as const;
export const SQLITE_WHEELS = WHEELS.filter((w) => w.file.startsWith("sqlite3-"));
export const MATH_WHEELS = WHEELS.filter((w) => !w.file.startsWith("sqlite3-"));

export const wheelUrl = (file: string, version: string = PYODIDE_VERSION): string =>
  `https://cdn.jsdelivr.net/pyodide/v${version}/full/${file}`;
