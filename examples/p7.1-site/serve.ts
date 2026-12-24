import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * P7.1 local acceptance fixture site.
 *
 * Local-only, non-production test target bound to 127.0.0.1 with an ephemeral
 * port. It serves static test pages plus an in-memory fixture data store.
 * It intentionally contains a controlled set of preset defects so the
 * real-Ego end-to-end acceptance can verify defect detection.
 */

export const PAGES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../examples/p7.1-site/pages"
);

const TEST_PREFIX = "autoqa_";

export interface P71FixtureTask {
  id: string;
  name: string;
  status: "open" | "done";
}

export interface P71FixtureResetResult {
  tasks: number;
  ephemeralCleared: number;
}

export interface P71FixtureSnapshot {
  tasks: P71FixtureTask[];
  ephemeralCount: number;
}

export interface P71SiteServer {
  baseUrl: string;
  reset(): P71FixtureResetResult;
  snapshot(): P71FixtureSnapshot;
  close(): Promise<void>;
}

export interface P71PresetDefect {
  id: string;
  title: string;
  description: string;
  detection: string;
}

/** Controlled defects built into this local fixture (never production). */
export const P71_PRESET_DEFECTS: P71PresetDefect[] = [
  {
    id: "DEFECT-PERSISTENCE",
    title: "新增任务保存后未持久化（重新进入页面列表丢失）",
    description: "POST /api/tasks 返回成功且当前页面追加显示，但数据只写入临时缓冲、GET /api/tasks 不返回，重新加载后任务消失",
    detection: "由 A3 自动生成的 P-CYCLE（写入后重新读取）用例的 text 再读断言捕获，A5 按 data_consistency 维度分类为 DATA 缺陷"
  },
  {
    id: "DEFECT-VALIDATION",
    title: "超长输入被静默截断为 100 字符后仍提交成功",
    description: "前端在任务名称超过 100 字符时未提示、未拒绝，而是截断为 100 字符并写回输入框后提交",
    detection: "由 A3 自动生成的边界（256 字符超长输入）用例的 form-value 断言捕获，A5 分类为 FUNC 缺陷"
  },
  {
    id: "DEFECT-PERMISSION",
    title: "普通用户可执行管理员操作（接口未校验管理员角色）",
    description: "普通用户会话可直接调用 POST /api/admin/reindex，且可删除任务；接口仅校验是否登录、未校验管理员角色",
    detection: "DSL v0.4 不支持多账号/角色上下文自动用例，由验收脚本使用本地 fixture 账号做接口级无害探测确认，A5 披露 CAP-ACCOUNT-CONTEXT 能力缺口"
  },
  {
    id: "DEFECT-CONTENT",
    title: "搜索结果列表未转义 HTML（无害标记被当作标签渲染）",
    description: "search.html 使用 innerHTML 渲染任务名称，包含无害 <b>HTML</b> 的本地 fixture 任务被解析为 HTML 元素而非文本",
    detection: "DSL v0.4 不支持内容安全转义断言自动用例，由验收脚本使用真实 Ego 页面检查 DOM 确认，A5 披露 CAP-CONTENT-SECURITY-ASSERTION 能力缺口"
  }
];

export const P71_FIXTURE_ACCOUNTS = {
  admin: { username: "qa_admin", password: "qa-admin-local", role: "admin" },
  user: { username: "qa_user", password: "qa-user-local", role: "user" }
} as const;

function seedTasks(): P71FixtureTask[] {
  return [
    { id: "seed-1", name: "autoqa_seed_待办任务", status: "open" },
    { id: "seed-2", name: "autoqa_seed_已完成任务", status: "done" },
    { id: "seed-3", name: "autoqa_seed_<b>HTML</b>", status: "open" }
  ];
}

function currentRole(request: http.IncomingMessage): string | undefined {
  const header = request.headers.cookie ?? "";
  for (const part of header.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName === "p71_role") {
      const value = rest.join("=").trim();
      return value.length > 0 ? value : undefined;
    }
  }
  return undefined;
}

async function readJsonBody(request: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Invalid JSON falls through to an explicit 400 below.
  }
  throw new Error("INVALID_JSON");
}

function sendJson(
  response: http.ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {}
): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers
  });
  response.end(JSON.stringify(payload));
}

export async function startP71SiteServer(): Promise<P71SiteServer> {
  let tasks: P71FixtureTask[] = seedTasks();
  // Ephemeral buffer: the preset persistence defect stores created tasks here
  // and GET /api/tasks never reads it (simulating an unpersisted write).
  let ephemeral: P71FixtureTask[] = [];
  let sequence = 0;

  const server = http.createServer((request, response) => {
    void handle(request, response);
  });

  async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }
    const relative = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    const filePath = path.resolve(PAGES_DIR, relative);
    if (filePath !== PAGES_DIR && !filePath.startsWith(`${PAGES_DIR}${path.sep}`)) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end("forbidden");
      return;
    }
    try {
      const content = await readFile(filePath);
      response.writeHead(200, {
        "content-type": filePath.endsWith(".html") ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
        "cache-control": "no-store"
      });
      response.end(content);
    } catch {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found");
    }
  }

  async function handleApi(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    url: URL
  ): Promise<void> {
    const method = (request.method ?? "GET").toUpperCase();
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/api/health") {
      sendJson(response, 200, {
        ok: true,
        mode: "local-fixture",
        defects: P71_PRESET_DEFECTS.map((item) => item.id)
      });
      return;
    }

    if (method === "GET" && pathname === "/api/tasks") {
      const keyword = (url.searchParams.get("keyword") ?? "").trim();
      const status = url.searchParams.get("status") ?? "";
      const filtered = tasks.filter(
        (task) =>
          (keyword.length === 0 || task.name.includes(keyword)) &&
          (status.length === 0 || task.status === status)
      );
      sendJson(response, 200, { tasks: filtered, total: tasks.length });
      return;
    }

    if (method === "POST" && pathname === "/api/tasks") {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(request);
      } catch {
        sendJson(response, 400, { error: "请求体不是合法 JSON" });
        return;
      }
      const name = typeof body.name === "string" ? body.name : "";
      if (name.trim().length === 0) {
        sendJson(response, 400, { error: "任务名称不能为空" });
        return;
      }
      if (name.length > 256) {
        sendJson(response, 400, { error: "任务名称长度不能超过 256 字符" });
        return;
      }
      sequence += 1;
      const created: P71FixtureTask = { id: `tmp-${sequence}`, name, status: "open" };
      // Preset persistence defect: the created task is only buffered and never
      // becomes visible through GET /api/tasks after a page reload.
      ephemeral.push(created);
      sendJson(response, 201, { task: created });
      return;
    }

    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
    if (taskMatch && method === "PATCH") {
      const id = decodeURIComponent(taskMatch[1] ?? "");
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(request);
      } catch {
        sendJson(response, 400, { error: "请求体不是合法 JSON" });
        return;
      }
      const name = typeof body.name === "string" ? body.name : "";
      if (name.trim().length === 0) {
        sendJson(response, 400, { error: "任务名称不能为空" });
        return;
      }
      const index = tasks.findIndex((task) => task.id === id);
      if (index < 0) {
        sendJson(response, 404, { error: "任务不存在" });
        return;
      }
      const existing = tasks[index]!;
      if (!existing.name.startsWith(TEST_PREFIX)) {
        sendJson(response, 403, { error: "仅允许修改 autoqa_ 前缀测试数据" });
        return;
      }
      const updated: P71FixtureTask = { ...existing, name: name.slice(0, 256) };
      tasks[index] = updated;
      sendJson(response, 200, { task: updated });
      return;
    }

    if (taskMatch && method === "DELETE") {
      const role = currentRole(request);
      if (!role) {
        sendJson(response, 401, { error: "未登录" });
        return;
      }
      const id = decodeURIComponent(taskMatch[1] ?? "");
      const index = tasks.findIndex((task) => task.id === id);
      if (index < 0) {
        sendJson(response, 404, { error: "任务不存在" });
        return;
      }
      const existing = tasks[index]!;
      if (!existing.name.startsWith(TEST_PREFIX)) {
        sendJson(response, 403, { error: "仅允许删除 autoqa_ 前缀测试数据" });
        return;
      }
      // Preset permission defect: only login is checked, the admin role is not.
      tasks.splice(index, 1);
      sendJson(response, 200, { deleted: true, role });
      return;
    }

    if (method === "POST" && pathname === "/api/admin/reindex") {
      const role = currentRole(request);
      if (!role) {
        sendJson(response, 401, { error: "未登录" });
        return;
      }
      // Preset permission defect: a normal user is allowed to run this admin action.
      sendJson(response, 200, { ok: true, reindexed: tasks.length, role });
      return;
    }

    if (method === "POST" && pathname === "/api/login") {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(request);
      } catch {
        sendJson(response, 400, { error: "请求体不是合法 JSON" });
        return;
      }
      const username = typeof body.username === "string" ? body.username : "";
      const password = typeof body.password === "string" ? body.password : "";
      const account = Object.values(P71_FIXTURE_ACCOUNTS).find(
        (item) => item.username === username && item.password === password
      );
      if (!account) {
        sendJson(response, 401, { error: "用户名或密码错误" });
        return;
      }
      sendJson(
        response,
        200,
        { username: account.username, role: account.role },
        { "set-cookie": `p71_role=${account.role}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600` }
      );
      return;
    }

    if (method === "POST" && pathname === "/api/logout") {
      sendJson(response, 200, { ok: true }, { "set-cookie": "p71_role=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" });
      return;
    }

    if (method === "GET" && pathname === "/api/session") {
      sendJson(response, 200, { role: currentRole(request) ?? null });
      return;
    }

    sendJson(response, 404, { error: "接口不存在" });
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind the P7.1 local acceptance site");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    reset(): P71FixtureResetResult {
      const cleared = ephemeral.length;
      tasks = seedTasks();
      ephemeral = [];
      sequence = 0;
      return { tasks: tasks.length, ephemeralCleared: cleared };
    },
    snapshot(): P71FixtureSnapshot {
      return { tasks: tasks.map((task) => ({ ...task })), ephemeralCount: ephemeral.length };
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}
