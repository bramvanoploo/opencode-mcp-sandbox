import { createMcpSandboxPlugin } from "./plugin.js";

export { createMcpSandboxPlugin } from "./plugin.js";
export type { McpSandboxPluginDeps } from "./plugin.js";
export {
  PRESETS,
  cloneProfile,
  createDefaultTemplate,
  getConfigPaths,
  getMandatoryProtectedWritePaths,
  getPresetById,
  isSafeObjectKey,
  loadMcpSandboxConfig,
  loadMcpSandboxConfigDetailed,
  normalizeProfile,
  profilesEqual,
  sanitizeDomainPattern,
  saveMcpSandboxConfig,
  toSrtSettingsJson,
  writePrivateFileAtomic,
} from "./config.js";
export type {
  ConfigPaths,
  LoadedMcpSandboxConfig,
  McpSandboxConfigFile,
  McpServerSandboxEntry,
  PresetDefinition,
  PresetId,
  SrtFilesystemConfig,
  SrtNetworkConfig,
  SrtProfileConfig,
  SrtSettingsJson,
} from "./config.js";

export default createMcpSandboxPlugin();
