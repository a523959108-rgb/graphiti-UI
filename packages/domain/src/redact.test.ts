import { describe, expect, it } from "vitest";
import { redact, stripSensitive } from "./redact.js";

describe("redact", () => {
  it("隐藏环境变量赋值和 sk- 令牌", () => {
    expect(redact("OPENAI_API_KEY=sk-test-secret")).toBe("OPENAI_API_KEY=[已隐藏]");
    expect(redact("token: abcdefghijk")).toBe("token: [已隐藏]");
    expect(redact("Authorization: Bearer abcdefghijklmnop")).toBe(
      "Authorization: Bearer [已隐藏]",
    );
    expect(redact("Authorization: Basic dXNlcjpwYXNz")).toBe("Authorization: Basic [已隐藏]");
  });

  it("不误伤普通句子里的等号", () => {
    expect(redact("note=hello")).toBe("note=hello");
    expect(redact('note="hello"')).toBe('note="hello"');
    expect(redact("状态=运行中")).toBe("状态=运行中");
    expect(redact("model=gpt-5.6-luna")).toBe("model=gpt-5.6-luna");
  });

  it("隐藏引号里的赋值，并且不把占位符再包一层", () => {
    expect(redact('OPENAI_API_KEY="super-secret-value"')).toBe('OPENAI_API_KEY="[已隐藏]"');
    expect(redact("token: 'abcdefghijk'")).toBe("token: '[已隐藏]'");
    expect(redact("password='hello world'")).toBe("password='[已隐藏]'");
    expect(redact('OPENAI_API_KEY="[已隐藏]"')).toBe('OPENAI_API_KEY="[已隐藏]"');
    expect(redact("export SECRET=hunter2")).toBe("export SECRET=[已隐藏]");
  });

  it("隐藏 PEM 和 JSON 密钥字段", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----";
    expect(redact(`prefix ${pem} suffix`)).toBe("prefix [已隐藏] suffix");
    expect(redact(`{"api_key":"super-secret","name":"main"}`)).toBe(
      `{"api_key":"[已隐藏]","name":"main"}`,
    );
  });
});

describe("stripSensitive", () => {
  it("丢掉嵌入和密钥字段", () => {
    expect(
      stripSensitive({
        fact: "控制台连接 MCP",
        fact_embedding: [0.1, 0.2],
        attributes: { api_key: "sk-should-go", topic: "记忆" },
      }),
    ).toEqual({
      fact: "控制台连接 MCP",
      attributes: { topic: "记忆" },
    });
  });
});
