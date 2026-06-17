export interface LLMInput {
  language: string;
  framework: string | null;
  sourceCode: string;
  errorContext: {
    source: 'compiler' | 'linter' | 'runtime' | 'test_suite';
    errorMessage: string;
    stackTrace: string | null;
  };
  feedbackLoopHistory?: {
    failedPatch: string;
    sandboxError: string;
  }[];
}

export interface LLMFixResult {
  analysis: {
    rootCause: string;
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  };
  patch: {
    diff: string;
    fullFixedCode: string;
  };
}

export interface LLMStrategy {
  name: string;
  fix(input: LLMInput): Promise<LLMFixResult>;
}
