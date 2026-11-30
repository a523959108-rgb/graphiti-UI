export class LoopbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoopbackError";
  }
}

export class ToolDeniedError extends Error {
  readonly tool: string;

  constructor(tool: string) {
    super(`本控制台不会调用工具 ${tool}`);
    this.name = "ToolDeniedError";
    this.tool = tool;
  }
}

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsError";
  }
}

export class McpCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpCallError";
  }
}
