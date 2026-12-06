import type { OrchestrationAgentDefinition } from "../../../shared/agent-orchestration"

export type WorkflowAgentMaterializationRequest = {
  workflowRunId: string
  taskId: string
  stepId: string
  attemptCount: number
  agentDefinition: OrchestrationAgentDefinition
}

export type WorkflowAgentMaterializationResult = {
  agentDefinition: OrchestrationAgentDefinition
  profileSnapshotId?: string
  bindingVersion?: number
}

export interface WorkflowAgentMaterializerPort {
  materialize(
    request: WorkflowAgentMaterializationRequest,
  ): Promise<WorkflowAgentMaterializationResult>
}

export const identityWorkflowAgentMaterializer: WorkflowAgentMaterializerPort = {
  async materialize({ agentDefinition }) {
    return { agentDefinition }
  },
}
