/**
 * Target strings in the AutoQA DSL are passed to Ego locators. Ego is not
 * Playwright: only the locator forms documented by the installed ego-lite
 * guide are supported. This module normalizes a few AutoQA shorthand prefixes
 * to native Ego forms without inventing unsupported selector engines.
 */

export interface RoleTarget {
  role: string;
  name?: string;
  nameMode: "exact" | "contains";
}

export function normalizeTarget(target: string): string {
  const value = target.trim();
  if (!value) throw new Error("Target selector must not be empty");

  if (value.startsWith("role:")) {
    const rest = value.slice("role:".length).trim();
    if (!rest) throw new Error(`Invalid role target: ${target}`);
    return `loc=role:${rest}`;
  }
  if (value.startsWith("css:")) {
    const rest = value.slice("css:".length).trim();
    if (!rest) throw new Error(`Invalid css target: ${target}`);
    return `loc=css:${rest}`;
  }
  if (value.startsWith("text:")) {
    const rest = value.slice("text:".length);
    if (!rest) throw new Error(`Invalid text target: ${target}`);
    return `text=${rest}`;
  }
  if (value.startsWith("xpath:")) {
    const rest = value.slice("xpath:".length).trim();
    if (!rest) throw new Error(`Invalid xpath target: ${target}`);
    return `xpath=${rest}`;
  }
  if (value.startsWith("ref:")) {
    const rest = value.slice("ref:".length).trim();
    if (!rest) throw new Error(`Invalid ref target: ${target}`);
    return `ref=${rest}`;
  }
  if (value.startsWith("label:")) {
    throw new Error(
      `Unsupported target prefix "label:" in "${target}". Ego locators support role:, css:, text:, xpath:, ref:, loc=..., @ref or raw CSS.`
    );
  }
  return value;
}

export function parseRoleTarget(normalizedTarget: string): RoleTarget | undefined {
  const body = normalizedTarget.startsWith("loc=role:")
    ? normalizedTarget.slice("loc=role:".length)
    : normalizedTarget.startsWith("role:")
      ? normalizedTarget.slice("role:".length)
      : undefined;
  if (body === undefined) return undefined;

  const match = /^([A-Za-z][\w-]*)(?:\[name(\*?)=(?:"([^"]*)"|'([^']*)'|([^\]]*))\])?$/.exec(body.trim());
  if (!match) {
    throw new Error(`Unsupported role locator syntax: ${normalizedTarget}`);
  }
  const role = match[1];
  if (!role) throw new Error(`Invalid role locator: ${normalizedTarget}`);
  const rawName = match[3] ?? match[4] ?? match[5];
  if (rawName === undefined) return { role, nameMode: "exact" };
  return {
    role,
    name: rawName,
    nameMode: match[2] === "*" ? "contains" : "exact"
  };
}

export interface TextTarget {
  text: string;
  exact: boolean;
  caseSensitive: boolean;
}

export function parseTextTarget(value: string): TextTarget {
  const first = value[0];
  const last = value[value.length - 1];
  if (value.length >= 2 && (first === '"' || first === "'") && last === first) {
    return { text: value.slice(1, -1), exact: true, caseSensitive: true };
  }
  return { text: value, exact: false, caseSensitive: false };
}

export type CountSelector =
  | ({ kind: "role" } & RoleTarget)
  | { kind: "css"; selector: string }
  | { kind: "xpath"; expression: string }
  | ({ kind: "text" } & TextTarget);

/**
 * Converts a normalized Ego target into a selector that the adapter can count
 * deterministically. Refs are short-lived snapshot handles, so they are not
 * accepted for counts; use a stable CSS/role/text/xpath locator instead.
 */
export function parseCountTarget(normalizedTarget: string): CountSelector {
  const role = parseRoleTarget(normalizedTarget);
  if (role) return { kind: "role", ...role };

  if (normalizedTarget.startsWith("@") || normalizedTarget.startsWith("ref=")) {
    throw new Error(
      `Count assertions do not support snapshot refs (${normalizedTarget}); use a stable locator.`
    );
  }
  if (normalizedTarget.startsWith("loc=css:")) {
    return { kind: "css", selector: normalizedTarget.slice("loc=css:".length) };
  }
  if (normalizedTarget.startsWith("css=")) {
    return { kind: "css", selector: normalizedTarget.slice("css=".length) };
  }
  if (normalizedTarget.startsWith("xpath=")) {
    return { kind: "xpath", expression: normalizedTarget.slice("xpath=".length) };
  }
  if (normalizedTarget.startsWith("text=")) {
    return { kind: "text", ...parseTextTarget(normalizedTarget.slice("text=".length)) };
  }
  if (normalizedTarget.startsWith("loc=")) {
    throw new Error(
      `Count assertions do not support "${normalizedTarget}". Supported count targets: css, role, xpath, text.`
    );
  }
  return { kind: "css", selector: normalizedTarget };
}
