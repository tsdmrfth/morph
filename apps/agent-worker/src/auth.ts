export type AgentAuth =
  { mode: "subscription"; localOnly: true } | { mode: "api_key"; apiKey: string };

export function agentAuth(env: NodeJS.ProcessEnv, localOnly: boolean): AgentAuth {
  if (env.AGENT_AUTH_MODE === "subscription") {
    if (!localOnly) {
      throw new Error("subscription_local_only");
    }

    return { mode: "subscription", localOnly: true };
  }

  if (env.AGENT_AUTH_MODE === "api_key" && env.ANTHROPIC_API_KEY?.trim()) {
    return { mode: "api_key", apiKey: env.ANTHROPIC_API_KEY };
  }

  throw new Error("agent_auth_config_required");
}

// Replace the SDK subprocess environment. Never inherit server/EAS/cloud keys.
export function agentEnv(auth: AgentAuth, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    PATH: env.PATH,
    HOME: env.HOME,
    USER: env.USER,
    TMPDIR: env.TMPDIR || "/tmp",
    LANG: "en_US.UTF-8",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ENABLE_TOOL_SEARCH: "false",
    // A subscription login would otherwise load the account's claude.ai connectors into the session.
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  };

  if (auth.mode === "api_key") {
    result.ANTHROPIC_API_KEY = auth.apiKey;
  }

  return result;
}
