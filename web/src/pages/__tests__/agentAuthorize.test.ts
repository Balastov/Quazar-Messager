import { describe, expect, it } from "vitest";
import { readConnectorRequest } from "../AgentAuthorizePage";
import { mcpServerUrl } from "../../components/settings/agentPrompt";

const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const base = `response_type=code&client_id=c1&redirect_uri=${encodeURIComponent("https://chatgpt.com/cb")}` +
  `&code_challenge=${challenge}&code_challenge_method=S256`;

describe("страница «Разрешить» для ИИ-коннектора", () => {
  it("берёт из адреса приложение, адрес возврата, state и PKCE", () => {
    expect(readConnectorRequest(`?${base}&state=xyz&scope=rooms`)).toEqual({
      client_id: "c1", redirect_uri: "https://chatgpt.com/cb", state: "xyz", code_challenge: challenge,
      code_challenge_method: "S256",
    });
  });

  it("state необязателен", () => {
    expect(readConnectorRequest(`?${base}`)?.state).toBeNull();
  });

  it("без PKCE S256 или response_type=code запрос не принимается", () => {
    expect(readConnectorRequest(`?${base.replace("S256", "plain")}`)).toBeNull();
    expect(readConnectorRequest(`?${base.replace("response_type=code", "response_type=token")}`)).toBeNull();
    expect(readConnectorRequest(`?${base.replace(challenge, "short")}`)).toBeNull();
    expect(readConnectorRequest(`?${base.replace("client_id=c1", "client_id=")}`)).toBeNull();
  });

  it("адрес MCP-сервера — /api/mcp сайта", () => {
    expect(mcpServerUrl("https://quazar-msg.ru/")).toBe("https://quazar-msg.ru/api/mcp");
  });
});
