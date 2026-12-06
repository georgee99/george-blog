import { mkdir, readdir } from "node:fs/promises";
import { join, parse } from "node:path";
import { optimizeCatOracleImage } from "../../src/lib/cat-oracle-image";

const sourceDir = join(process.cwd(), "public", "meow", "blog");
const outputDir = join(process.cwd(), "public", "meow", "oracle");
const filenames = (await readdir(sourceDir)).filter((filename) => /^[MS].*\.png$/i.test(filename));

if (filenames.length === 0) {
  throw new Error("No M or S PNG images found in public/meow/blog.");
}

await mkdir(outputDir, { recursive: true });

for (const filename of filenames) {
  const output = join(outputDir, `${parse(filename).name}.webp`);
  await optimizeCatOracleImage(join(sourceDir, filename))
    .toFile(output);
}

console.log(`Generated ${filenames.length} cat oracle images in public/meow/oracle.`);
