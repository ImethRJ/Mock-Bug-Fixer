export interface SandboxExecutionResult {
  success: boolean;
  compilationError?: string;
  testFailures?: string;
  rawLogs: string;
}

export interface Sandbox {
  language: string;
  execute(sourceCode: string, testSuiteCode?: string): Promise<SandboxExecutionResult>;
}
