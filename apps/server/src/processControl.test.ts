import { describe, expect, it, vi } from "vitest";
import { ProcessControl, type Spawned } from "./processControl.js";

function fakeChild(pid: number): Spawned & { exit: () => void } {
  let onExit: (() => void) | null = null;
  return {
    pid,
    killed: false,
    kill() {
      this.killed = true;
      return true;
    },
    once(_event, listener) {
      onExit = listener;
    },
    exit() {
      onExit?.();
    },
  };
}

describe("进程守卫", () => {
  it("停止后在进程退出前不会再 spawn", () => {
    const child = fakeChild(42);
    const spawn = vi.fn(() => child);
    const processes = new ProcessControl(spawn);
    expect(processes.start(["/usr/bin/false"], false)).toBe(42);
    processes.stop();
    expect(child.killed).toBe(true);
    expect(processes.ownedPid()).toBe(42);
    expect(() => processes.start(["/usr/bin/false"], false)).toThrow(/等它退出/);
    expect(spawn).toHaveBeenCalledTimes(1);
    child.exit();
    expect(processes.ownedPid()).toBeNull();
  });

  it("没有自己的子进程时不会 kill", () => {
    const processes = new ProcessControl(vi.fn());
    expect(() => processes.stop()).toThrow(/不是由本控制台启动/);
  });
});
