import { describe, expect, it } from "vitest";
import {
  ACCEPTANCE_FIXTURES,
  acceptanceFixtureRequest,
  acceptanceLiveRequest,
  acceptanceWriteBlocker,
} from "./acceptanceClient";

describe("验收请求", () => {
  it("样例请求只有来源和夹具", () => {
    for (const item of ACCEPTANCE_FIXTURES) {
      const body = acceptanceFixtureRequest(item.id);
      expect(body).toEqual({ source: "fixture", fixture: item.id });
      expect(Object.keys(body)).toEqual(["source", "fixture"]);
    }
  });

  it("本机只读不带 Bot、分组或命令", () => {
    const body = acceptanceLiveRequest({ mode: "read" });
    expect(body).toEqual({ source: "live", mode: "read" });
    expect(Object.keys(body)).toEqual(["source", "mode"]);
  });

  it("合成写入只带测试 Bot 和独立分组", () => {
    const body = acceptanceLiveRequest({ mode: "write", targetBotId: "accept-bot", groupId: "accept-codync" });
    expect(body).toEqual({
      source: "live",
      mode: "write",
      targetBotId: "accept-bot",
      groupId: "accept-codync",
    });
    expect(JSON.stringify(body)).not.toContain("token");
    expect(JSON.stringify(body)).not.toContain("command");
  });

  it("未确认、没选 Bot 或分组为 main 时不能写入", () => {
    expect(acceptanceWriteBlocker({ botId: "accept-bot", groupId: "accept-codync", confirmed: false })).toContain("确认");
    expect(acceptanceWriteBlocker({ botId: "", groupId: "accept-codync", confirmed: true })).toContain("测试 Bot");
    expect(acceptanceWriteBlocker({ botId: "accept-bot", groupId: "main", confirmed: true })).toContain("main");
    expect(acceptanceWriteBlocker({ botId: "accept-bot", groupId: "accept-codync", confirmed: true })).toBeNull();
  });
});
