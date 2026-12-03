// Let Windows PowerShell rebuild its Desktop module defaults. A Node child can
// otherwise inherit PowerShell Core's incompatible Microsoft.PowerShell.Utility.
export const windowsPowerShellEnvironment = () => Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath"),
);
