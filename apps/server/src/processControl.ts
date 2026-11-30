import { spawn, type ChildProcess } from "node:child_process";

export interface Spawned {
  pid?: number | undefined;
  killed: boolean;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: "exit", listener: () => void): void;
}

export type SpawnFn = (command: string, args: string[]) => Spawned;

export function spawnArgv(command: string, args: string[]): Spawned {
  const child: ChildProcess = spawn(command, args, {
    shell: false,
    detached: false,
    stdio: "ignore",
  });
  return child;
}

export class ProcessControl {
  private child: Spawned | null = null;

  constructor(private readonly spawnImpl: SpawnFn = spawnArgv) {}

  /** pid 保留到进程退出。发出 SIGTERM 后端口可能先放开，数据库锁还在。 */
  ownedPid(): number | null {
    if (!this.child || this.child.pid == null) return null;
    return this.child.pid;
  }

  start(argv: string[], listening: boolean): number {
    if (argv.length === 0) throw new Error("未配置启动命令");
    const command = argv[0];
    if (!command) throw new Error("未配置启动命令");
    if (listening) throw new Error("端口已有服务，已放弃启动，避免第二个写入进程");
    if (this.ownedPid() != null) throw new Error("本控制台已经启动过一个进程，要等它退出");
    const child = this.spawnImpl(command, argv.slice(1));
    this.child = child;
    child.once("exit", () => {
      if (this.child === child) this.child = null;
    });
    if (child.pid == null) {
      this.child = null;
      throw new Error("启动命令没有返回 pid");
    }
    return child.pid;
  }

  stop(): void {
    if (!this.child || this.child.pid == null) {
      throw new Error("服务不是由本控制台启动的");
    }
    this.child.kill("SIGTERM");
  }
}
