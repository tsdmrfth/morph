import { validateSources, type Source } from "@morph/validation";
import { Workspace } from "./workspace.ts";
import { sealSnapshot, verifyParent, type ParentSnapshot } from "./snapshot.ts";

export interface Attempt { attempt: number; model: string; outcome: string }
export interface AgentTask {
  parent: ParentSnapshot; request: string; contract: Buffer; outputRoot: string;
  edit(workspace: Workspace, model: string, prompt: string, report?: (code: string) => Promise<void>): Promise<void>;
  report?(code: string): Promise<void>;
  validate(files: Source[]): Promise<Record<string, unknown>>;
}

/** Three total attempts: Sonnet twice, Opus once after consecutive failures. */
export async function generateSnapshot(task: AgentTask) {
  verifyParent(task.parent);
  if (!task.request.trim() || task.request.length > 4000) throw new Error("invalid_request");
  const workspace = await Workspace.create(task.parent.files, task.contract);
  const attempts: Attempt[] = [];
  let feedback = "";
  try {
    for (let index = 0; index < 3; index++) {
      const model = index < 2 ? "sonnet" : "opus";
      // Fresh SDK session each time. Validation feedback is bounded data.
      const prompt = JSON.stringify({ request: task.request, attempt: index + 1, validationFeedback: feedback });
      await task.report?.(`agent_${model}`);
      await task.edit(workspace, model, prompt, task.report); // Auth/transport/budget errors fail; no blind costly retry.
      const files = await workspace.collect(); // New detached bytes; SDK is closed before validation.
      await task.report?.("static_check");
      const issues = validateSources(files, task.parent.files);
      if (issues.length) {
        await task.report?.("repair_static");
        feedback = JSON.stringify(issues.slice(0, 30)).slice(0, 8000);
        attempts.push({ attempt: index + 1, model, outcome: "static_validation_failed" });
        continue;
      }
      let validation;
      try { await task.report?.("runner_validation"); validation = await task.validate(files); } catch (error) {
        // The validator reports only controlled codes/isolated compiler diagnostics.
        if (!(error instanceof RepairableValidationError)) throw error;
        await task.report?.("repair_compiler");
        feedback = error.message.slice(0, 8000);
        attempts.push({ attempt: index + 1, model, outcome: "runner_validation_failed" });
        continue;
      }
      attempts.push({ attempt: index + 1, model, outcome: "passed" });
      const sealed = await sealSnapshot(task.outputRoot, task.parent, files, task.request, { ...validation, attempts });
      return { ...sealed, attempts, validation };
    }
    throw new Error("agent_repair_exhausted");
  } finally { await workspace.dispose(); }
}
export class RepairableValidationError extends Error {}
