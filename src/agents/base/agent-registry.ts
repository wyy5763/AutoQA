import type { AgentType } from "./types.js";

export interface RegisteredAgent {
  agentType: AgentType;
  description: string;
  run(input: unknown, context: unknown): Promise<unknown>;
}

/**
 * Simple registry mapping the six fixed business agent types to instances.
 * Re-registering an existing type is rejected to keep the architecture fixed.
 */
export class AgentRegistry {
  private readonly agents = new Map<AgentType, RegisteredAgent>();

  register(agent: RegisteredAgent): void {
    if (this.agents.has(agent.agentType)) {
      throw new Error(`Agent type "${agent.agentType}" is already registered`);
    }
    this.agents.set(agent.agentType, agent);
  }

  get(agentType: AgentType): RegisteredAgent {
    const agent = this.agents.get(agentType);
    if (!agent) throw new Error(`Agent "${agentType}" is not registered`);
    return agent;
  }

  has(agentType: AgentType): boolean {
    return this.agents.has(agentType);
  }

  list(): AgentType[] {
    return Array.from(this.agents.keys());
  }
}
