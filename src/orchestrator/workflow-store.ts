import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { safeSegment, writeJsonFile } from "../agents/base/io.js";
import { writeFileAtomic } from "../reporting/matrix-lock.js";
import { STAGE_DIRECTORIES } from "./workflow.js";
import type { AgentResult, AgentTask, StageName } from "../agents/base/types.js";
import type { TaskPaths, WorkflowEvent, WorkflowState } from "./types.js";

export function resolveTaskPaths(workspaceRoot: string, projectId: string, taskId: string): TaskPaths {
  const root = path.resolve(workspaceRoot);
  const projectDir = path.join(root, safeSegment(projectId, "project"));
  const taskDir = path.join(projectDir, safeSegment(taskId, "task"));
  return {
    workspaceRoot: root,
    projectDir,
    taskDir,
    stateFile: path.join(taskDir, "workflow-state.json"),
    eventsFile: path.join(taskDir, "events.jsonl"),
    agentTasksDir: path.join(taskDir, "agent-tasks"),
    agentResultsDir: path.join(taskDir, "agent-results"),
    inputsDir: path.join(taskDir, "inputs"),
    roundDir: (round: number) => path.join(taskDir, `round-${round}`),
    stageDir: (round: number, stage: StageName) => path.join(taskDir, `round-${round}`, STAGE_DIRECTORIES[stage]),
    agentTaskFile: (round: number, stage: StageName) =>
      path.join(taskDir, "agent-tasks", `round-${round}-${stage}.json`),
    agentResultFile: (round: number, stage: StageName) =>
      path.join(taskDir, "agent-results", `round-${round}-${stage}.json`)
  };
}

export class WorkflowStore {
  constructor(
    readonly paths: TaskPaths,
    private readonly now: () => Date = () => new Date()
  ) {}

  async exists(): Promise<boolean> {
    try {
      await readFile(this.paths.stateFile, "utf8");
      return true;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw cause;
    }
  }

  async loadState(): Promise<WorkflowState | undefined> {
    try {
      const raw = await readFile(this.paths.stateFile, "utf8");
      return JSON.parse(raw) as WorkflowState;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw cause;
    }
  }

  async saveState(state: WorkflowState): Promise<void> {
    await mkdir(this.paths.taskDir, { recursive: true });
    const serialized = JSON.stringify(state, null, 2);
    try {
      await writeFileAtomic(this.paths.stateFile, `${serialized}\n`);
    } catch {
      // Fallback for environments where the atomic helper cannot replace the file.
      await writeJsonFile(this.paths.stateFile, state);
    }
  }

  async appendEvent(event: WorkflowEvent): Promise<void> {
    await mkdir(this.paths.taskDir, { recursive: true });
    const line = `${JSON.stringify(event)}\n`;
    await appendFile(this.paths.eventsFile, line, "utf8");
  }

  async saveAgentTask(round: number, stage: StageName, task: AgentTask): Promise<string> {
    const file = this.paths.agentTaskFile(round, stage);
    await mkdir(this.paths.agentTasksDir, { recursive: true });
    await writeJsonFile(file, task);
    return toRef(this.paths.taskDir, file);
  }

  async saveAgentResult(round: number, stage: StageName, result: AgentResult): Promise<string> {
    const file = this.paths.agentResultFile(round, stage);
    await mkdir(this.paths.agentResultsDir, { recursive: true });
    await writeJsonFile(file, result);
    return toRef(this.paths.taskDir, file);
  }

  async loadAgentResults(): Promise<Array<{ file: string; result: AgentResult }>> {
    const { readdir } = await import("node:fs/promises");
    let files: string[] = [];
    try {
      files = await readdir(this.paths.agentResultsDir);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw cause;
    }
    const output: Array<{ file: string; result: AgentResult }> = [];
    for (const name of files.filter((item) => item.endsWith(".json")).sort()) {
      try {
        const raw = await readFile(path.join(this.paths.agentResultsDir, name), "utf8");
        const parsed = JSON.parse(raw) as AgentResult;
        if (parsed && Array.isArray(parsed.traceability)) output.push({ file: name, result: parsed });
      } catch {
        // Ignore unreadable historical result files; they are surfaced through report warnings.
      }
    }
    return output;
  }
}

export function toRef(taskDir: string, filePath: string): string {
  return path.relative(path.resolve(taskDir), path.resolve(filePath)).replace(/\\/g, "/");
}

export function fromRef(taskDir: string, ref: string): string {
  return path.resolve(taskDir, ref);
}
