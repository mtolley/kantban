import { randomBytes } from "node:crypto";
import { argon2id, argon2Verify } from "hash-wasm";

/** Argon2id with OWASP's recommended minimum: 19 MiB of memory, two passes, one lane. */
export async function hashPassword(password: string): Promise<string> {
  return argon2id({
    password,
    salt: randomBytes(16),
    memorySize: 19 * 1024,
    iterations: 2,
    parallelism: 1,
    hashLength: 32,
    outputType: "encoded",
  });
}

/** A real hash of nothing in particular, so checking an unknown username costs as much as a known one. */
const DECOY = hashPassword("decoy");

export async function verifyPassword(password: string, hash: string | null | undefined): Promise<boolean> {
  const matches = await argon2Verify({ password, hash: hash ?? (await DECOY) });
  return matches && hash != null;
}
