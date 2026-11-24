import { readFileSync } from "node:fs";

export type Intent = "check" | "tile-race" | "publish-conflict";

export type Fill = (
  name: string,
  data: Float32Array,
  dims: number[],
  params: Record<string, number>,
) => void;

export type Example = {
  id: string;
  title: string;
  blurb: string;
  source: string;
  primary: string;
  intent: Intent;
  fill?: Fill;
  flops?: (params: Record<string, number>) => number;
  textbook?: (
    inputs: Record<string, Float32Array>,
    dims: Record<string, number[]>,
    params: Record<string, number>,
  ) => Float32Array;
};

function f32(n: number): number {
  return Math.fround(n);
}

function kernel(id: string): string {
  return readFileSync(new URL(`../../../examples/${id}.metis`, import.meta.url), "utf8");
}

function fillGemm(name: string, data: Float32Array, dims: number[]) {
  if (name === "A") {
    const [m, k] = dims;
    for (let i = 0; i < m; i++) {
      for (let kk = 0; kk < k; kk++) data[i * k + kk] = ((i + kk) % 5) - 2;
    }
  } else if (name === "B") {
    const [k, n] = dims;
    for (let kk = 0; kk < k; kk++) {
      for (let j = 0; j < n; j++) data[kk * n + j] = ((kk * 2 + j) % 3) - 1;
    }
  }
}

function fillSaxpy(name: string, data: Float32Array) {
  if (name === "X") {
    for (let i = 0; i < data.length; i++) data[i] = i % 7;
  } else if (name === "Y") {
    for (let i = 0; i < data.length; i++) data[i] = (i % 5) * 0.5;
  }
}

function fillReduce(name: string, data: Float32Array) {
  if (name === "X") {
    for (let i = 0; i < data.length; i++) data[i] = (i % 9) - 4;
  }
}

export const EXAMPLES: Example[] = [
  {
    id: "gemm",
    title: "Staged GEMM",
    blurb: "Tile-shared panels, two barriers, one owner per output.",
    source: kernel("gemm"),
    primary: "C",
    intent: "check",
    fill: (name, data, dims) => fillGemm(name, data, dims),
    flops: (p) => 2 * p.M! * p.N! * p.K!,
    textbook: (inputs, dims) => {
      const [m, k] = dims.A!;
      const n = dims.B![1]!;
      const a = inputs.A!;
      const b = inputs.B!;
      const c = new Float32Array(m * n);
      for (let i = 0; i < m; i++) {
        for (let j = 0; j < n; j++) {
          let acc = 0;
          for (let kk = 0; kk < k; kk++) acc = f32(acc + f32(a[i * k + kk]! * b[kk * n + j]!));
          c[i * n + j] = acc;
        }
      }
      return c;
    },
  },
  {
    id: "saxpy",
    title: "SAXPY",
    blurb: "One element per lane. Inout Y publishes at the kernel edge.",
    source: kernel("saxpy"),
    primary: "Y",
    intent: "check",
    fill: (name, data) => fillSaxpy(name, data),
    flops: (p) => 2 * p.N!,
    textbook: (inputs, dims, params) => {
      const n = dims.X![0]!;
      const alpha = params.alpha!;
      const out = new Float32Array(n);
      const x = inputs.X!;
      const y = inputs.Y!;
      for (let i = 0; i < n; i++) out[i] = f32(f32(alpha * x[i]!) + y[i]!);
      return out;
    },
  },
  {
    id: "reduce",
    title: "Two-kernel sum",
    blurb: "Partials publish, then a second kernel reads them.",
    source: kernel("reduce"),
    primary: "Total",
    intent: "check",
    fill: (name, data) => fillReduce(name, data),
    flops: (p) => p.N!,
    textbook: (inputs) => {
      let s = 0;
      const x = inputs.X!;
      for (let i = 0; i < x.length; i++) s = f32(s + x[i]!);
      const out = new Float32Array(1);
      out[0] = s;
      return out;
    },
  },
  {
    id: "exchange",
    title: "Lane exchange",
    blurb: "A barrier is what makes another lane's write readable.",
    source: kernel("exchange"),
    primary: "Out",
    intent: "check",
    flops: () => 4,
    textbook: () => {
      const out = new Float32Array(4);
      for (let i = 0; i < 4; i++) out[i] = ((i + 3) % 4) + 1;
      return out;
    },
  },
  {
    id: "race",
    title: "Tile race",
    blurb: "Four lanes, one cell, no barrier. This must not pass.",
    source: kernel("race"),
    primary: "C",
    intent: "tile-race",
  },
  {
    id: "clash",
    title: "Publish conflict",
    blurb: "Two tiles claim the same device address.",
    source: kernel("clash"),
    primary: "C",
    intent: "publish-conflict",
  },
];

export function exampleById(id: string): Example {
  const found = EXAMPLES.find((e) => e.id === id);
  if (!found) throw new Error(`Unknown example ${id}`);
  return found;
}
