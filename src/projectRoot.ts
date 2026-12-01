import * as fs from "fs";
import * as path from "path";

// What one `aiken lsp` process serves. The server takes its working directory
// as the project root and reads `aiken.toml` from there, so each project gets
// its own server, started in the project's directory.
export interface ServerScope {
  /** Directory the server runs in. */
  cwd: string;
  /**
   * True when `cwd` holds an `aiken.toml` and the server serves every module
   * under it. False for files outside any project: the server then serves only
   * the files directly in `cwd`.
   */
  project: boolean;
}

export function serverScopeFor(
  filePath: string,
  exists: (file: string) => boolean = fs.existsSync,
): ServerScope {
  const dir = path.dirname(filePath);
  const root = aikenProjectRoot(dir, exists);
  return root ? { cwd: root, project: true } : { cwd: dir, project: false };
}

// The nearest directory at or above `startDir` that holds an `aiken.toml`,
// skipping dependencies.
export function aikenProjectRoot(
  startDir: string,
  exists: (file: string) => boolean = fs.existsSync,
): string | undefined {
  let dir = startDir;
  for (;;) {
    if (!isDependency(dir) && exists(path.join(dir, "aiken.toml"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

// `aiken` fetches dependencies into `build/packages/<name>`, each with its own
// `aiken.toml`, but compiles them as part of the project that depends on them.
function isDependency(dir: string): boolean {
  const parent = path.dirname(dir);
  return (
    path.basename(parent) === "packages" &&
    path.basename(path.dirname(parent)) === "build"
  );
}

// Glob for the documents a server serves, matched against their file path.
export function documentPattern(scope: ServerScope): string {
  const base = scope.cwd.split(path.sep).join("/");
  return scope.project ? `${base}/**/*.ak` : `${base}/*.ak`;
}
