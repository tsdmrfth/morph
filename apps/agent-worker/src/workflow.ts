import { validateSources, type Source } from "@morph/validation";
import { Workspace } from "./workspace.ts";
import { sealSnapshot, verifyParent, type ParentSnapshot } from "./snapshot.ts";
import { trace, traceSpan } from "../../build-worker/src/trace.ts";
import { failureKindOf, type FailureKind } from "./failures.ts";

export interface Attempt {
  attempt: number;
  model: string;
  /** Stable outcome string, kept as-is for stored snapshot metadata. */
  outcome: string;
  stage: "static" | "runner" | "complete";
  /** Set when the attempt failed and was retried. */
  failure?: FailureKind;
}

export interface AgentTask {
  parent: ParentSnapshot;
  request: string;
  contract: Buffer;
  outputRoot: string;
  edit(
    workspace: Workspace,
    model: string,
    prompt: string,
    report?: (code: string) => Promise<void>,
  ): Promise<void>;
  report?(code: string): Promise<void>;
  validate(files: Source[]): Promise<Record<string, unknown>>;
}

/** Three total attempts: Sonnet twice, Opus once after consecutive failures. */
export async function generateSnapshot(task: AgentTask) {
  verifyParent(task.parent);

  if (!task.request.trim() || task.request.length > 4000) {
    throw new Error("invalid_request");
  }

  const workspace = await Workspace.create(task.parent.files, task.contract);
  const attempts: Attempt[] = [];
  let feedback = "";

  try {
    for (let index = 0; index < 3; index++) {
      const model = index < 2 ? "sonnet" : "opus";
      trace("agent_attempt_started", { model, attempt: index + 1 });

      // Fresh SDK session each time. Validation feedback is bounded data.
      const prompt = JSON.stringify({
        request: task.request,
        attempt: index + 1,
        validationFeedback: feedback,
      });

      await task.report?.(`agent_${model}`);

      try {
        await traceSpan("agent_edit", { model, attempt: index + 1 }, () =>
          task.edit(workspace, model, prompt, task.report),
        );
      } catch (error) {
        // PR 1 only classifies; edit failures still end the job.
        trace("agent_edit_failed", { model, attempt: index + 1, failure: failureKindOf(error) });
        throw error;
      }

      const files = await workspace.collect(); // New detached bytes; SDK is closed before validation.
      await task.report?.("static_check");
      const issues = validateSources(files, task.parent.files);

      trace("static_validation_result", {
        files: files.length,
        issues: issues.length,
        outcome: issues.length ? "failed" : "passed",
      });

      for (const issue of issues.slice(0, 30)) {
        trace("static_validation_issue", { code: issue.code, path: `user-app/${issue.path}` });
      }

      if (issues.length) {
        await task.report?.("repair_static");
        feedback = JSON.stringify(issues.slice(0, 30)).slice(0, 8000);

        attempts.push({
          attempt: index + 1,
          model,
          outcome: "static_validation_failed",
          stage: "static",
          failure: "policy",
        });

        continue;
      }

      let validation;

      try {
        await task.report?.("runner_validation");
        validation = await traceSpan("validation", {}, () => task.validate(files));
      } catch (error) {
        // The validator reports only controlled codes/isolated compiler diagnostics.
        if (!(error instanceof RepairableValidationError)) {
          throw error;
        }

        await task.report?.("repair_compiler");
        feedback = error.message.slice(0, 8000);

        attempts.push({
          attempt: index + 1,
          model,
          outcome: "runner_validation_failed",
          stage: "runner",
          failure: "compile",
        });

        continue;
      }

      attempts.push({ attempt: index + 1, model, outcome: "passed", stage: "complete" });

      const sealed = await traceSpan("seal_snapshot", {}, () =>
        sealSnapshot(task.outputRoot, task.parent, files, task.request, {
          ...validation,
          attempts,
        }),
      );

      trace("agent_attempt_completed", {
        model,
        attempt: index + 1,
        snapshotId: sealed.manifest.snapshotId,
      });

      return { ...sealed, attempts, validation };
    }

    throw new Error("agent_repair_exhausted");
  } finally {
    await workspace.dispose();
  }
}

export class RepairableValidationError extends Error {}
