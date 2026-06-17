import { Sandbox, SandboxExecutionResult } from '../../../core/domain/ports/sandbox.interface';
import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);

export class PythonSandbox implements Sandbox {
  language = 'python';

  async execute(sourceCode: string, testSuiteCode?: string): Promise<SandboxExecutionResult> {
    const tempDir = path.join(__dirname, '../../../../temp_sandbox');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const scriptPath = path.join(tempDir, `sandbox_${Date.now()}.py`);
    
    // Combine code and tests
    const executableCode = testSuiteCode 
      ? `${sourceCode}\n\n# --- TEST SUITE ---\n${testSuiteCode}`
      : sourceCode;

    try {
      fs.writeFileSync(scriptPath, executableCode, 'utf8');

      // Execute python script with a 3-second timeout
      const { stdout, stderr } = await execPromise(`python "${scriptPath}"`, { timeout: 3000 });
      
      return {
        success: true,
        rawLogs: stdout + (stderr ? `\nStderr: ${stderr}` : '')
      };
    } catch (error: any) {
      const logs = error.stdout + '\n' + error.stderr;
      return {
        success: false,
        testFailures: error.stderr || error.message,
        rawLogs: logs || error.message
      };
    } finally {
      // Clean up files
      try {
        if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
      } catch (e) {}
    }
  }
}

export class NodeSandbox implements Sandbox {
  language = 'typescript';

  async execute(sourceCode: string, testSuiteCode?: string): Promise<SandboxExecutionResult> {
    const tempDir = path.join(__dirname, '../../../../temp_sandbox');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const scriptPath = path.join(tempDir, `sandbox_${Date.now()}.ts`);
    const executableCode = testSuiteCode 
      ? `${sourceCode}\n\n// --- TEST SUITE ---\n${testSuiteCode}`
      : sourceCode;

    try {
      fs.writeFileSync(scriptPath, executableCode, 'utf8');

      // Execute ts-node script with a 4-second timeout
      const { stdout, stderr } = await execPromise(`npx ts-node "${scriptPath}"`, { timeout: 4000 });
      
      return {
        success: true,
        rawLogs: stdout + (stderr ? `\nStderr: ${stderr}` : '')
      };
    } catch (error: any) {
      const logs = error.stdout + '\n' + error.stderr;
      return {
        success: false,
        testFailures: error.stderr || error.message,
        rawLogs: logs || error.message
      };
    } finally {
      // Clean up files
      try {
        if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
      } catch (e) {}
    }
  }
}

export class MockSandbox implements Sandbox {
  language = 'mock';

  constructor(public targetLanguage: string) {}

  async execute(sourceCode: string, testSuiteCode?: string): Promise<SandboxExecutionResult> {
    await new Promise((resolve) => setTimeout(resolve, 1500)); // Simulate run latency
    const normalizedCode = sourceCode.replace(/\s+/g, ' ');

    // Handle Python bug scenario (a + b)
    if (this.targetLanguage.toLowerCase() === 'python') {
      if (normalizedCode.includes('return a * b')) {
        return {
          success: false,
          testFailures: "AssertionError: assert add_numbers(2, 3) == 5. Got: 6.",
          rawLogs: "Running Pytest suite...\nFAILED test_math.py::test_add_numbers - AssertionError: assert add_numbers(2, 3) == 5. Got: 6."
        };
      }
      if (normalizedCode.includes('return a + b')) {
        return {
          success: true,
          rawLogs: "Running Pytest suite...\nPASSED test_math.py::test_add_numbers\nSuccess: 1 test passed."
        };
      }
    }

    // Handle TypeScript parseJSON fallback bug scenario
    if (this.targetLanguage.toLowerCase() === 'typescript') {
      if (normalizedCode.includes('return null') || normalizedCode.includes('catch (e) { return null; }')) {
        return {
          success: false,
          testFailures: "AssertionError: Expected parseJSON('invalid') to return default fallback {}, got null.",
          rawLogs: "Running Jest suite...\nFAIL src/parser.test.ts\n  ● parseJSON fallback test\n    AssertionError: Expected parseJSON('invalid') to return default fallback {}, got null."
        };
      }
      if (normalizedCode.includes('return fallback') || normalizedCode.includes('catch (e) { return fallback; }')) {
        return {
          success: true,
          rawLogs: "Running Jest suite...\nPASS src/parser.test.ts\nSuccess: 3 tests passed."
        };
      }
    }

    // Default mock response: check if code has syntax errors
    if (normalizedCode.includes('syntax_error_placeholder') || normalizedCode.includes('ERROR_TRIGGER')) {
      return {
        success: false,
        compilationError: "SyntaxError: Unexpected identifier",
        rawLogs: "Compiler Error: SyntaxError: Unexpected identifier on line 4."
      };
    }

    return {
      success: true,
      rawLogs: "Executing tests...\nAll checks passed successfully."
    };
  }
}

export class SandboxFactory {
  static createSandbox(language: string, useMock: boolean = true): Sandbox {
    if (useMock) {
      return new MockSandbox(language);
    }
    
    switch (language.toLowerCase()) {
      case 'python':
        return new PythonSandbox();
      case 'typescript':
      case 'javascript':
        return new NodeSandbox();
      default:
        return new MockSandbox(language);
    }
  }
}
