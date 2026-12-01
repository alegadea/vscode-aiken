import * as assert from "assert";
import { aikenProjectRoot, documentPattern, serverScopeFor } from "./projectRoot";

// `exists` for a file system holding only the given files.
function only(...files: string[]): (file: string) => boolean {
  const present = new Set(files);
  return (file) => present.has(file);
}

describe("aikenProjectRoot", () => {
  it("finds the project in a subdirectory of the workspace", () => {
    const exists = only("/repo/onchain/aiken.toml");
    assert.strictEqual(
      aikenProjectRoot("/repo/onchain/validators/nested", exists),
      "/repo/onchain",
    );
  });

  it("takes the nearest project", () => {
    const exists = only("/repo/aiken.toml", "/repo/examples/demo/aiken.toml");
    assert.strictEqual(
      aikenProjectRoot("/repo/examples/demo/lib", exists),
      "/repo/examples/demo",
    );
    assert.strictEqual(aikenProjectRoot("/repo/lib", exists), "/repo");
  });

  it("serves dependencies with the project that fetched them", () => {
    const exists = only(
      "/repo/onchain/aiken.toml",
      "/repo/onchain/build/packages/aiken-lang-stdlib/aiken.toml",
    );
    assert.strictEqual(
      aikenProjectRoot("/repo/onchain/build/packages/aiken-lang-stdlib/lib/aiken", exists),
      "/repo/onchain",
    );
  });

  it("finds nothing outside a project", () => {
    assert.strictEqual(aikenProjectRoot("/scratch/dir", only()), undefined);
  });
});

describe("serverScopeFor", () => {
  it("runs the server at the project root", () => {
    const exists = only("/repo/onchain/aiken.toml");
    const scope = serverScopeFor("/repo/onchain/lib/foo/bar.ak", exists);
    assert.deepStrictEqual(scope, { cwd: "/repo/onchain", project: true });
    assert.strictEqual(documentPattern(scope), "/repo/onchain/**/*.ak");
  });

  it("runs the server next to a file outside any project", () => {
    const scope = serverScopeFor("/scratch/dir/loose.ak", only());
    assert.deepStrictEqual(scope, { cwd: "/scratch/dir", project: false });
    assert.strictEqual(documentPattern(scope), "/scratch/dir/*.ak");
  });
});
