import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  type ConfigPaths,
  isRecord,
  isSafeObjectKey,
  parseJsonc,
  writeFileAtomic,
} from "./config.js";

/**
 * Collect candidate OpenCode config file paths in precedence order:
 * optional `OPENCODE_CONFIG`, project-local configs, and global configs.
 */
export function getOpenCodeConfigCandidates(
  globalConfigDir: string,
  projectDirs: string | readonly string[],
  env?: NodeJS.ProcessEnv,
): string[] {
  const dirs = typeof projectDirs === "string" ? [projectDirs] : projectDirs;
  const candidates: string[] = [];

  if (env && typeof env.OPENCODE_CONFIG === "string" && env.OPENCODE_CONFIG.trim().length > 0) {
    candidates.push(resolve(env.OPENCODE_CONFIG.trim()));
  }

  for (const dir of dirs) {
    if (!dir) continue;
    candidates.push(
      resolve(dir, "opencode.json"),
      resolve(dir, "opencode.jsonc"),
      resolve(dir, ".opencode", "opencode.json"),
      resolve(dir, ".opencode", "opencode.jsonc"),
    );
  }

  candidates.push(
    resolve(globalConfigDir, "opencode.json"),
    resolve(globalConfigDir, "opencode.jsonc"),
  );

  return [...new Set(candidates)];
}

function skipWsAndComments(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

function skipJsonString(text: string, start: number): { value: string; end: number } | undefined {
  if (text[start] !== '"') return undefined;
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      try {
        return { value: JSON.parse(text.slice(start, i + 1)) as string, end: i + 1 };
      } catch {
        return undefined;
      }
    }
    i++;
  }
  return undefined;
}

function skipJsonValue(text: string, start: number): number {
  const i = skipWsAndComments(text, start);
  const ch = text[i];
  if (ch === '"') {
    return skipJsonString(text, i)?.end ?? text.length;
  }
  if (ch === "{" || ch === "[") {
    const close = ch === "{" ? "}" : "]";
    let depth = 1;
    let pos = i + 1;
    while (pos < text.length && depth > 0) {
      pos = skipWsAndComments(text, pos);
      const cur = text[pos];
      if (!cur) break;
      if (cur === '"') {
        pos = skipJsonString(text, pos)?.end ?? text.length;
        continue;
      }
      if (cur === ch) depth++;
      else if (cur === close) depth--;
      pos++;
    }
    return pos;
  }
  let pos = i;
  while (pos < text.length && !/[\s,}\]]/.test(text[pos]!)) pos++;
  return pos;
}

/**
 * Remove a single property from the top-level `"mcp"` object in a JSON/JSONC string
 * while preserving comments and surrounding formatting.
 */
export function removeJsoncMcpEntry(raw: string, serverName: string): string | undefined {
  let pos = skipWsAndComments(raw, 0);
  if (raw[pos] !== "{") return undefined;
  pos++;

  let mcpObjStart = -1;
  while (pos < raw.length) {
    pos = skipWsAndComments(raw, pos);
    if (raw[pos] === "}") break;
    if (raw[pos] === ",") {
      pos++;
      continue;
    }
    const key = skipJsonString(raw, pos);
    if (!key) return undefined;
    pos = skipWsAndComments(raw, key.end);
    if (raw[pos] !== ":") return undefined;
    pos = skipWsAndComments(raw, pos + 1);
    if (key.value === "mcp" && raw[pos] === "{") {
      mcpObjStart = pos;
      break;
    }
    pos = skipJsonValue(raw, pos);
  }

  if (mcpObjStart === -1) return undefined;

  let cur = mcpObjStart + 1;
  let prevCommaPos = -1;
  while (cur < raw.length) {
    cur = skipWsAndComments(raw, cur);
    if (raw[cur] === "}") break;
    if (raw[cur] === ",") {
      prevCommaPos = cur;
      cur++;
      continue;
    }
    const propStart = cur;
    const key = skipJsonString(raw, cur);
    if (!key) return undefined;
    cur = skipWsAndComments(raw, key.end);
    if (raw[cur] !== ":") return undefined;
    const valEnd = skipJsonValue(raw, cur + 1);

    if (key.value === serverName) {
      const afterVal = skipWsAndComments(raw, valEnd);
      const hasTrailingComma = raw[afterVal] === ",";
      let removeStart = propStart;
      let removeEnd = hasTrailingComma ? afterVal + 1 : valEnd;

      // Expand to whole line if only whitespace remains around the removed entry.
      const lineStart = raw.lastIndexOf("\n", removeStart - 1) + 1;
      if (/^[ \t]*$/.test(raw.slice(lineStart, removeStart))) {
        removeStart = lineStart;
      }
      const nextNewline = raw.indexOf("\n", removeEnd);
      if (nextNewline !== -1 && /^[ \t]*\r?$/.test(raw.slice(removeEnd, nextNewline))) {
        removeEnd = nextNewline + 1;
      }

      let updated: string;
      if (!hasTrailingComma && prevCommaPos !== -1) {
        updated = raw.slice(0, prevCommaPos) + raw.slice(prevCommaPos + 1, removeStart) + raw.slice(removeEnd);
      } else {
        updated = raw.slice(0, removeStart) + raw.slice(removeEnd);
      }

      try {
        const check = parseJsonc(updated);
        if (isRecord(check) && isRecord(check.mcp) && !Object.prototype.hasOwnProperty.call(check.mcp, serverName)) {
          return updated;
        }
      } catch {
        return undefined;
      }
      return undefined;
    }

    prevCommaPos = -1;
    cur = valEnd;
  }

  return undefined;
}

export interface RemoveMcpServerResult {
  removedFrom: string[];
  errors: string[];
}

export function removeMcpServerFromOpenCodeConfigs(
  serverName: string,
  paths: ConfigPaths,
  projectDirs: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): RemoveMcpServerResult {
  if (!isSafeObjectKey(serverName)) {
    return { removedFrom: [], errors: [`Invalid MCP server name "${serverName}".`] };
  }

  const uniqueCandidates = getOpenCodeConfigCandidates(paths.configDir, projectDirs, env);
  const removedFrom: string[] = [];
  const errors: string[] = [];

  for (const filePath of uniqueCandidates) {
    if (!existsSync(filePath)) continue;
    try {
      const raw = readFileSync(filePath, "utf8");
      const parsed = parseJsonc(raw);
      if (
        !isRecord(parsed) ||
        !isRecord(parsed.mcp) ||
        !Object.prototype.hasOwnProperty.call(parsed.mcp, serverName)
      ) {
        continue;
      }

      let updated: string | undefined;
      try {
        const plain = JSON.parse(raw) as unknown;
        if (isRecord(plain) && isRecord(plain.mcp)) {
          delete plain.mcp[serverName];
          updated = `${JSON.stringify(plain, null, 2)}\n`;
        }
      } catch {
        // File has JSONC comments or trailing commas; preserve them if possible.
        updated = removeJsoncMcpEntry(raw, serverName);
        if (!updated) {
          delete parsed.mcp[serverName];
          updated = `${JSON.stringify(parsed, null, 2)}\n`;
        }
      }

      if (updated) {
        const fileMode = statSync(filePath).mode & 0o777;
        writeFileAtomic(filePath, updated, { fileMode });
        removedFrom.push(filePath);
      }
    } catch (error) {
      errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { removedFrom, errors };
}

/**
 * Determine whether each MCP server in `opencode.json(c)` is defined in the
 * global config directory, in a project directory, or both.
 */
export function getMcpServerOpenCodeScopes(
  globalConfigDir: string,
  projectDir: string,
  env?: NodeJS.ProcessEnv,
): Map<string, "global" | "project" | "both"> {
  const scopes = new Map<string, "global" | "project" | "both">();
  const dirs = [projectDir];

  const projectPaths = new Set<string>();
  for (const dir of dirs) {
    if (!dir) continue;
    projectPaths.add(resolve(dir, "opencode.json"));
    projectPaths.add(resolve(dir, "opencode.jsonc"));
    projectPaths.add(resolve(dir, ".opencode", "opencode.json"));
    projectPaths.add(resolve(dir, ".opencode", "opencode.jsonc"));
  }

  for (const filePath of getOpenCodeConfigCandidates(globalConfigDir, dirs, env)) {
    if (!existsSync(filePath)) continue;
    try {
      const parsed = parseJsonc(readFileSync(filePath, "utf8"));
      if (!isRecord(parsed) || !isRecord(parsed.mcp)) continue;
      const fileScope: "global" | "project" = projectPaths.has(resolve(filePath))
        ? "project"
        : "global";
      for (const name of Object.keys(parsed.mcp)) {
        if (!isSafeObjectKey(name)) continue;
        const prev = scopes.get(name);
        if (!prev) {
          scopes.set(name, fileScope);
        } else if (prev !== fileScope) {
          scopes.set(name, "both");
        }
      }
    } catch {
      // Ignore unparseable opencode.json files when computing display badges.
    }
  }

  return scopes;
}
