import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const functionsDirectory = fileURLToPath(new URL("../supabase/functions/", import.meta.url));

async function findTypeScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return findTypeScriptFiles(path);
    return entry.isFile() && path.endsWith(".ts") ? [path] : [];
  }));
  return nested.flat();
}

for (const file of await findTypeScriptFiles(functionsDirectory)) {
  await transform(await readFile(file, "utf8"), {
    loader: "ts",
    format: "esm",
    sourcefile: file
  });
  console.log(`Parsed ${file}`);
}
