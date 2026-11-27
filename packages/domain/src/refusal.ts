/** Why the domain said no, as a kind a caller can act on (e.g. an HTTP status) plus a reason for people. */
export type RefusalKind =
  /** The actor lacks the right. */
  | "forbidden"
  /** Something referred to does not exist. */
  | "notFound"
  /** An identity or name is already taken, or the thing is already in that condition. */
  | "conflict"
  /** It would break a rule of the domain. */
  | "invalid";

export type Refusal = { ok: false; reason: string; refusal: RefusalKind };

const refusal = (kind: RefusalKind) => (reason: string): Refusal => ({ ok: false, reason, refusal: kind });
export const forbidden = refusal("forbidden");
export const notFound = refusal("notFound");
export const conflict = refusal("conflict");
export const invalid = refusal("invalid");
