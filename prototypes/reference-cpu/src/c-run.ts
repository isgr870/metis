import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const STRICT = ["-std=c11", "-O2", "-fno-fast-math", "-ffp-contract=off", "-fno-associative-math"];

export const FAST_MATH = ["-std=c11", "-O2", "-ffast-math"];

export type CResult = {
  outputs: Float32Array[];
  ms: number;
};

/** Compile a translation unit that defines metis_run and metis_ok, then run it. */
export function runC(unit: string, inputs: Float32Array[], reps: number, cflags: string[] = STRICT): CResult {
  const dir = mkdtempSync(join(tmpdir(), "metis-c-"));
  const src = join(dir, "unit.c");
  const bin = join(dir, "unit");
  try {
    writeFileSync(src, `#define _POSIX_C_SOURCE 199309L\n${unit}\n${driver(inputs.map((a) => a.length), reps)}`);
    const compiled = spawnSync("gcc", [...cflags, "-o", bin, src, "-lm"], { encoding: "utf8" });
    if (compiled.status !== 0) {
      throw new Error(`gcc failed\n${compiled.stderr}\n${compiled.stdout}`);
    }
    const stdin = Buffer.concat(inputs.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)));
    const ran = spawnSync(bin, { input: stdin, maxBuffer: 64 << 20 });
    if (ran.status !== 0) {
      throw new Error(`c backend exited ${ran.status}\n${ran.stderr.toString()}`);
    }
    const stderr = ran.stderr.toString();
    const matched = stderr.match(/ms ([0-9.eE+-]+)/);
    if (!matched) throw new Error(`c backend did not report time\n${stderr}`);
    const outputs: Float32Array[] = [];
    let offset = 0;
    const bytes = ran.stdout;
    for (const input of inputs) {
      const byteLength = input.length * 4;
      const slice = bytes.subarray(offset, offset + byteLength);
      if (slice.length !== byteLength) throw new Error("short c backend output");
      const copy = new Float32Array(input.length);
      copy.set(new Float32Array(slice.buffer, slice.byteOffset, input.length));
      outputs.push(copy);
      offset += byteLength;
    }
    return { outputs, ms: Number(matched[1]) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function driver(lengths: number[], reps: number): string {
  const args = lengths.map((_, i) => `r${i}`).join(", ");
  const alloc = lengths
    .map(
      (n, i) =>
        `float *r${i} = calloc(${n}, sizeof(float)); float *s${i} = calloc(${n}, sizeof(float)); if (fread(s${i}, sizeof(float), ${n}, stdin) != ${n}) return 2;`,
    )
    .join("\n  ");
  const restore = lengths.map((_, i) => `memcpy(r${i}, s${i}, ${lengths[i]} * sizeof(float));`).join("\n    ");
  const write = lengths.map((n, i) => `fwrite(r${i}, sizeof(float), ${n}, stdout);`).join("\n  ");
  return `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
int main(void) {
  ${alloc}
  struct timespec t0, t1;
  double sec = 0;
  for (int rep = 0; rep < ${reps}; rep++) {
    ${restore}
    clock_gettime(CLOCK_MONOTONIC, &t0);
    metis_run(${args});
    clock_gettime(CLOCK_MONOTONIC, &t1);
    sec += (double)(t1.tv_sec - t0.tv_sec) + (double)(t1.tv_nsec - t0.tv_nsec) * 1e-9;
  }
  ${write}
  fprintf(stderr, "ms %.9f\\n", sec * 1e3);
  return metis_ok ? 0 : 1;
}
`;
}
