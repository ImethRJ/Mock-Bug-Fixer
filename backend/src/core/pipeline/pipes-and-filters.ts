import { LLMInput, LLMStrategy } from '../domain/ports/llm.strategy';
import { SandboxFactory } from '../../infrastructure/adapters/sandbox/sandbox.factory';
import { GeminiStrategy } from '../../infrastructure/adapters/llm/gemini.strategy';
import { MockLLMStrategy, OpenAIStrategy, LlamaStrategy } from '../../infrastructure/adapters/llm/mock.strategy';

export interface FilterContext {
  jobId: string;
  language: string;
  framework: string | null;
  sourceCode: string;
  errorContext: {
    source: 'compiler' | 'linter' | 'runtime' | 'test_suite';
    errorMessage: string;
    stackTrace: string | null;
  };
  testSuiteCode?: string;
  llmStrategy: string;
  sandboxMock: boolean;
  
  // Populated step outputs
  sanitizedCode?: string;
  astParsed?: boolean;
  analysis?: {
    rootCause: string;
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  };
  patch?: {
    diff: string;
    fullFixedCode: string;
  };
  sandboxResult?: {
    success: boolean;
    compilationError?: string;
    testFailures?: string;
    rawLogs: string;
  };
  feedbackLoopCount: number;
}

export type PipelineStep = 'INGEST' | 'SANITIZE' | 'AST_PARSE' | 'LLM_PATCH' | 'SANDBOX_VALIDATE' | 'SHIP';

export interface PipelineObserver {
  onStepStart(step: PipelineStep, context: FilterContext): void;
  onStepComplete(step: PipelineStep, context: FilterContext): void;
  onStepFailure(step: PipelineStep, context: FilterContext, error: string): void;
  onFeedbackIteration(iteration: number, failedPatch: string, errorMsg: string): void;
}

export class PipesAndFiltersOrchestrator {
  private observer: PipelineObserver;

  constructor(observer: PipelineObserver) {
    this.observer = observer;
  }

  async run(context: FilterContext): Promise<FilterContext> {
    try {
      // 1. Ingest
      this.observer.onStepStart('INGEST', context);
      await new Promise(resolve => setTimeout(resolve, 800)); // simulation latency
      this.observer.onStepComplete('INGEST', context);

      // 2. Sanitize
      this.observer.onStepStart('SANITIZE', context);
      context = await this.sanitize(context);
      this.observer.onStepComplete('SANITIZE', context);

      // 3. AST Parse
      this.observer.onStepStart('AST_PARSE', context);
      context = await this.astParse(context);
      if (!context.astParsed) {
        throw new Error('AST Validation failed: Code is syntactically invalid.');
      }
      this.observer.onStepComplete('AST_PARSE', context);

      // 4. LLM Patch & 5. Sandbox Validate (featuring Self-Correction Feedback Loop)
      let maxRetries = 3;
      let retryCount = 0;
      let passedValidation = false;
      const feedbackLoopHistory: { failedPatch: string; sandboxError: string }[] = [];

      // Resolve LLM Strategy
      const llm = this.resolveLLMStrategy(context.llmStrategy);

      while (retryCount < maxRetries && !passedValidation) {
        context.feedbackLoopCount = retryCount;
        
        // Step 4: LLM Patch
        this.observer.onStepStart('LLM_PATCH', context);
        const input: LLMInput = {
          language: context.language,
          framework: context.framework,
          sourceCode: context.sanitizedCode || context.sourceCode,
          errorContext: context.errorContext,
          feedbackLoopHistory: feedbackLoopHistory
        };

        const fixResult = await llm.fix(input);
        context.analysis = fixResult.analysis;
        context.patch = fixResult.patch;
        this.observer.onStepComplete('LLM_PATCH', context);

        // Step 5: Sandbox Validate
        this.observer.onStepStart('SANDBOX_VALIDATE', context);
        const sandbox = SandboxFactory.createSandbox(context.language, context.sandboxMock);
        
        const validationResult = await sandbox.execute(
          context.patch.fullFixedCode, 
          context.testSuiteCode
        );

        context.sandboxResult = validationResult;

        if (validationResult.success) {
          passedValidation = true;
          this.observer.onStepComplete('SANDBOX_VALIDATE', context);
        } else {
          retryCount++;
          const errorMsg = validationResult.compilationError || validationResult.testFailures || 'Validation failed';
          this.observer.onFeedbackIteration(retryCount, context.patch.diff, errorMsg);
          this.observer.onStepFailure('SANDBOX_VALIDATE', context, `Validation failed: ${errorMsg}`);
          
          feedbackLoopHistory.push({
            failedPatch: context.patch.diff,
            sandboxError: errorMsg
          });

          if (retryCount >= maxRetries) {
            throw new Error(`Sandbox validation failed after ${maxRetries} feedback attempts.`);
          }
        }
      }

      // 6. Ship
      this.observer.onStepStart('SHIP', context);
      await new Promise(resolve => setTimeout(resolve, 800)); // simulation latency
      this.observer.onStepComplete('SHIP', context);

      return context;
    } catch (error: any) {
      console.error(`Pipeline failure: ${error.message}`);
      throw error;
    }
  }

  private async sanitize(context: FilterContext): Promise<FilterContext> {
    await new Promise(resolve => setTimeout(resolve, 600));
    
    // Basic sanitization rule: verify no malicious attempts, e.g. eval/exec on user input or remote command injection shell tags
    const blockedKeywords = ['__import__("os").system', 'child_process.execSync', 'eval('];
    const code = context.sourceCode;
    
    for (const word of blockedKeywords) {
      if (code.includes(word)) {
        throw new Error(`Security Sanitize Error: Blocked keyword '${word}' detected.`);
      }
    }

    context.sanitizedCode = code;
    return context;
  }

  private async astParse(context: FilterContext): Promise<FilterContext> {
    await new Promise(resolve => setTimeout(resolve, 600));
    const code = context.sourceCode;

    // Simulate simple syntax verification
    // If code has open brackets that are unclosed, or triggers a specific mock syntax error:
    if (code.includes('syntax_error_placeholder') || code.includes('FORCED_SYNTAX_ERROR')) {
      context.astParsed = false;
      return context;
    }

    // Basic brace and parenthesis matching as a lightweight AST compiler validation
    const stack: string[] = [];
    const openBraces = ['{', '[', '('];
    const closeBraces = ['}', ']', ')'];
    const matchingMap: Record<string, string> = { '}': '{', ']': '[', ')': '(' };

    for (let i = 0; i < code.length; i++) {
      const char = code[i];
      if (openBraces.includes(char)) {
        stack.push(char);
      } else if (closeBraces.includes(char)) {
        const matching = matchingMap[char];
        if (stack.length === 0 || stack[stack.length - 1] !== matching) {
          // Syntax mismatch!
          context.astParsed = false;
          return context;
        }
        stack.pop();
      }
    }

    context.astParsed = true;
    return context;
  }

  private resolveLLMStrategy(strategyName: string): LLMStrategy {
    switch (strategyName.toLowerCase()) {
      case 'gemini':
      case 'geministrategy':
        return new GeminiStrategy();
      case 'openai':
      case 'openaistrategy':
        return new OpenAIStrategy();
      case 'llama':
      case 'llamastrategy':
        return new LlamaStrategy();
      default:
        return new MockLLMStrategy();
    }
  }
}
