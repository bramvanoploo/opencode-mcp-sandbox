import { createMcpSandboxPlugin } from "./plugin.js";

export { createMcpSandboxPlugin } from "./plugin.js";
export type { McpSandboxPluginDeps } from "./plugin.js";
export {
  PRESETS,
  cloneProfile,
  createDefaultTemplate,
  getConfigPaths,
  getPresetById,
  loadMcpSandboxConfig,
  normalizeProfile,
  profilesEqual,
  saveMcpSandboxConfig,
  toSrtSettingsJson,
} from "./config.js";
export type {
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
