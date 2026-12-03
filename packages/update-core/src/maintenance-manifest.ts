import { isAbsolute, resolve } from "node:path";
import { canonicalReleaseJson, releaseSha256 } from "./manifest.js";

export const MAINTENANCE_MANIFEST_SCHEMA = "scr.maintenance-manifest/v2" as const;
const LEGACY_MANIFEST_SCHEMA = "scr.maintenance-manifest/v1" as const;
const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

export interface MaintenanceReleasePin {
  readonly releaseId: string;
  readonly manifestSha256: string;
}
interface MaintenanceManifestFields {
  readonly transactionId: string;
  readonly ownerId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly candidate: MaintenanceReleasePin;
  readonly rollback: MaintenanceReleasePin;
  readonly executionPolicy: "current-user-fixed-transaction";
}
export type MaintenanceManifest =
  | (MaintenanceManifestFields & { readonly schemaVersion: typeof LEGACY_MANIFEST_SCHEMA })
  | (MaintenanceManifestFields & { readonly schemaVersion: typeof MAINTENANCE_MANIFEST_SCHEMA; readonly original: MaintenanceReleasePin });
/** v1 is retained for reading existing, immutable journals only. */
export function maintenanceOriginalPin(manifest: MaintenanceManifest): MaintenanceReleasePin {
  return manifest.schemaVersion === MAINTENANCE_MANIFEST_SCHEMA ? manifest.original : manifest.rollback;
}
export class MaintenanceError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "MaintenanceError"; }
}
export function maintenanceRecord(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null)) {
    throw new MaintenanceError("INVALID_INPUT", label + " must be an object.");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key)) ||
      Object.keys(record).some(key => !keys.includes(key))) {
    throw new MaintenanceError("INVALID_INPUT", label + " has unexpected or missing fields.");
  }
  return record;
}
export function maintenanceIdentifier(value: unknown, kind: "transaction" | "request"): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new MaintenanceError("INVALID_INPUT", kind + " identity is invalid.");
  return value;
}
export function maintenanceTime(value: unknown): string {
  if (typeof value !== "string" || !TIME.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value) throw new MaintenanceError("INVALID_INPUT", "Maintenance timestamp is invalid.");
  return value;
}
function releasePin(value: unknown): MaintenanceReleasePin {
  const pin = maintenanceRecord(value, ["releaseId", "manifestSha256"], "Release pin");
  if (typeof pin.releaseId !== "string" || !ID.test(pin.releaseId) ||
      typeof pin.manifestSha256 !== "string" || !HASH.test(pin.manifestSha256)) {
    throw new MaintenanceError("INVALID_INPUT", "Maintenance release pin is invalid.");
  }
  return { releaseId: pin.releaseId, manifestSha256: pin.manifestSha256 };
}
export function parseMaintenanceManifest(value: unknown): MaintenanceManifest {
  const schema = value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>).schemaVersion : undefined;
  const fields = ["schemaVersion", "transactionId", "ownerId", "createdAt", "expiresAt", "candidate", "rollback", "executionPolicy"];
  const v = maintenanceRecord(value, schema === MAINTENANCE_MANIFEST_SCHEMA ? [...fields, "original"] : fields, "Maintenance manifest");
  if ((v.schemaVersion !== MAINTENANCE_MANIFEST_SCHEMA && v.schemaVersion !== LEGACY_MANIFEST_SCHEMA) ||
      v.executionPolicy !== "current-user-fixed-transaction" ||
      typeof v.ownerId !== "string" || !/^(?:S-1-(?:\d+-)*\d+|uid:\d+)$/u.test(v.ownerId)) {
    throw new MaintenanceError("INVALID_INPUT", "Maintenance ownership or schema is invalid.");
  }
  const createdAt = maintenanceTime(v.createdAt), expiresAt = maintenanceTime(v.expiresAt);
  const lifetime = Date.parse(expiresAt) - Date.parse(createdAt);
  if (lifetime < 60_000 || lifetime > 24 * 60 * 60_000) throw new MaintenanceError("INVALID_INPUT", "Maintenance authorization must last between one minute and 24 hours.");
  const candidate = releasePin(v.candidate), rollback = releasePin(v.rollback);
  if (candidate.releaseId === rollback.releaseId || candidate.manifestSha256 === rollback.manifestSha256) {
    throw new MaintenanceError("INVALID_INPUT", "Candidate and rollback releases must be distinct.");
  }
  const common = { transactionId: maintenanceIdentifier(v.transactionId, "transaction"), ownerId: v.ownerId,
    createdAt, expiresAt, candidate, rollback, executionPolicy: "current-user-fixed-transaction" as const };
  if (v.schemaVersion === MAINTENANCE_MANIFEST_SCHEMA) {
    const original = releasePin(v.original);
    if (original.releaseId === candidate.releaseId || original.manifestSha256 === candidate.manifestSha256) {
      throw new MaintenanceError("INVALID_INPUT", "The original and candidate releases must be distinct.");
    }
    return { schemaVersion: MAINTENANCE_MANIFEST_SCHEMA, ...common, original };
  }
  return { schemaVersion: LEGACY_MANIFEST_SCHEMA, ...common };
}
export function maintenanceManifestDigest(manifest: MaintenanceManifest): string {
  return releaseSha256(canonicalReleaseJson(parseMaintenanceManifest(manifest)));
}
/** A local startup option, never a remote tool argument. UNC/device roots and drive-relative paths are rejected. */
export function maintenanceLocalPath(value: string): string {
  if (!isAbsolute(value) || value.length > 32_000 || /[\0\r\n]/u.test(value) ||
      value.startsWith("\\\\") || value.startsWith("//")) throw new MaintenanceError("UNSAFE_PATH", "Maintenance storage must use an absolute local path.");
  return resolve(value);
}
