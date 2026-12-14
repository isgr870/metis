export type ClauseKind = "must" | "may" | "must-not" | "unspecified";

export type Clause = { kind: ClauseKind; text: string };

export type Equivalence = "f32-association" | "reassociated";

/** What a logical computation owes. A backend does not get to edit this. */
export type Contract = {
  id: "reference-cpu";
  computation: string;
  equivalence: "f32-association";
  clauses: Clause[];
};

export const REFERENCE_CONTRACT: Contract = {
  id: "reference-cpu",
  computation: "staged-gemm",
  equivalence: "f32-association",
  clauses: [
    { kind: "must", text: "Exact f32 result, in the reference association order." },
    { kind: "must", text: "Preserve declared effects. Do not repeat an irreversible one." },
    { kind: "must", text: "Keep the baseline ordering and visibility rules." },
    { kind: "may", text: "Run on another resource, or another schedule, if this contract still holds." },
    { kind: "must-not", text: "Approximate, return a partial result, or weaken visibility." },
    { kind: "unspecified", text: "Deadline, energy, memory, and communication cost. Absence is not permission to relax the rest." },
  ],
};

export type Resource = {
  id: string;
  name: string;
  /** A claim. It is not a proof. */
  equivalence: Equivalence;
  /** An earlier attempt issued an irreversible effect and never confirmed it. */
  unconfirmedEffect: boolean;
};

export const SCALAR: Resource = {
  id: "scalar",
  name: "Scalar schedule",
  equivalence: "f32-association",
  unconfirmedEffect: false,
};

export const RELAXED: Resource = {
  id: "relaxed",
  name: "Reassociating float",
  equivalence: "reassociated",
  unconfirmedEffect: false,
};

export const SERIAL_C: Resource = {
  id: "serial-c",
  name: "Serial C, same association",
  equivalence: "f32-association",
  unconfirmedEffect: false,
};

export const REORDERED: Resource = {
  id: "reordered",
  name: "Reversed accumulation",
  equivalence: "f32-association",
  unconfirmedEffect: false,
};
export const LOST_ACK: Resource = {
  id: "lost-ack",
  name: "Lost acknowledgement",
  equivalence: "f32-association",
  unconfirmedEffect: true,
};

export type DecisionKind = "fulfilled" | "refused" | "failed" | "indeterminate";

export type Placement = {
  resource: string;
  kind: DecisionKind;
  reason: string;
  /** True only if the kernel was actually started. */
  ran: boolean;
  maxAbs: number | null;
  effectsIssued: number;
  effectsConfirmed: number;
  steps: string[];
};

export function admit(resource: Resource): { ok: true } | { ok: false; kind: "refused" | "indeterminate"; reason: string } {
  if (resource.unconfirmedEffect) {
    return {
      ok: false,
      kind: "indeterminate",
      reason:
        "A pulse was issued and not confirmed. A retry could fire it twice, so this attempt stops. The outcome is unknown, not a failure and not a success.",
    };
  }
  if (resource.equivalence !== REFERENCE_CONTRACT.equivalence) {
    return {
      ok: false,
      kind: "refused",
      reason:
        "This resource reassociates floating-point operations. The contract requires the reference association order, so the kernel is not started.",
    };
  }
  return { ok: true };
}

export function place(resource: Resource, run: () => { maxAbs: number | null }): Placement {
  const effectsIssued = resource.unconfirmedEffect ? 1 : 0;
  const gate = admit(resource);
  if (!gate.ok) {
    const steps =
      gate.kind === "indeterminate"
        ? [
            "Issued one irreversible pulse.",
            "The acknowledgement did not return.",
            "Did not issue a second pulse.",
          ]
        : [
            `Claimed ${resource.equivalence}, not ${REFERENCE_CONTRACT.equivalence}.`,
            "Refused before the kernel started.",
          ];
    return {
      resource: resource.name,
      kind: gate.kind,
      reason: gate.reason,
      ran: false,
      maxAbs: null,
      effectsIssued,
      effectsConfirmed: 0,
      steps,
    };
  }

  const evidence = run();
  const diff = evidence.maxAbs;
  if (diff === 0) {
    return {
      resource: resource.name,
      kind: "fulfilled",
      reason: "Admitted, then checked. The witness matches the interpreter under the f32 association order.",
      ran: true,
      maxAbs: 0,
      effectsIssued: 0,
      effectsConfirmed: 0,
      steps: ["Admitted: the claim matches f32 association order.", "Ran the witness.", "Maximum absolute difference is 0."],
    };
  }
  const shown = diff === null || Number.isNaN(diff) ? "not a finite zero" : String(diff);
  return {
    resource: resource.name,
    kind: "failed",
    reason: `Admitted, then the witness missed the contract (${shown}). That is a failed attempt, not a weaker success.`,
    ran: true,
    maxAbs: diff,
    effectsIssued: 0,
    effectsConfirmed: 0,
    steps: ["Admitted: the claim matches f32 association order.", "Ran the witness.", `Maximum absolute difference is ${shown}.`],
  };
}
