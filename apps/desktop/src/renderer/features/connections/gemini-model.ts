import type { DesktopGeminiConnectionConfigurationInput, DesktopGeminiConnectionStatus, DesktopProtectedValueUpdate } from "../../../shared.js";
import { parseGeminiConfiguration, type GeminiPublicConfiguration } from "../../gemini-configuration-import.js";
export type ProtectedField = "ownerSubject" | "introspectionAuthorization";
export type ProtectedDraft = Readonly<Record<ProtectedField, DesktopProtectedValueUpdate>>;
export type GeminiPublicDraft = { readonly publicMcpUrl: string; readonly oauthDiscoveryUrl: string; readonly introspectionUrl: string; readonly clientId: string; readonly loopbackPort: string };
export const keepProtected = (): ProtectedDraft => ({ ownerSubject: { action: "keep" }, introspectionAuthorization: { action: "keep" } });
export const cloneProtected = (value: ProtectedDraft): ProtectedDraft => ({ ownerSubject: { ...value.ownerSubject }, introspectionAuthorization: { ...value.introspectionAuthorization } });
export function publicDraft(value: GeminiPublicConfiguration | null): GeminiPublicDraft {
  return { publicMcpUrl: value?.publicMcpUrl ?? "", oauthDiscoveryUrl: value?.oauthDiscoveryUrl ?? "", introspectionUrl: value?.introspectionUrl ?? "",
    clientId: value?.clientId ?? "", loopbackPort: String(value?.loopbackPort ?? 0) };
}
export function validProtected(value: ProtectedDraft): boolean {
  return Object.values(value).every(field => field.action !== "replace" || field.value.trim().length > 0);
}
export function geminiInput(value: GeminiPublicDraft, protectedValues: ProtectedDraft): DesktopGeminiConnectionConfigurationInput {
  if (!validProtected(protectedValues)) throw new Error("A replacement protected value is required.");
  if (value.loopbackPort.trim().length === 0) throw new Error("A listener port is required.");
  const ordinary = parseGeminiConfiguration(JSON.stringify({ ...value, loopbackPort: Number(value.loopbackPort) }));
  return { ...ordinary, ...cloneProtected(protectedValues) };
}
export function savedGeminiMatches(input: DesktopGeminiConnectionConfigurationInput, actual: DesktopGeminiConnectionStatus): boolean {
  const value = actual.configuration;
  if (value === null || (["publicMcpUrl", "oauthDiscoveryUrl", "introspectionUrl", "clientId", "loopbackPort"] as const).some(key => value[key] !== input[key])) return false;
  return (["ownerSubject", "introspectionAuthorization"] as const).every(field => {
    const update = input[field]; const present = field === "ownerSubject" ? actual.hasOwnerSubject : actual.hasIntrospectionAuthorization;
    return update.action === "keep" || (update.action === "replace" ? present : !present);
  });
}
