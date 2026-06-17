import { LLMStrategy, LLMInput, LLMFixResult } from '../../../core/domain/ports/llm.strategy';

export class MockLLMStrategy implements LLMStrategy {
  name = 'Mock LLM (Local Demo)';

  async fix(input: LLMInput): Promise<LLMFixResult> {
    const isFirstAttempt = !input.feedbackLoopHistory || input.feedbackLoopHistory.length === 0;

    // SCENARIO 1: Python addition bug (simulates self-correction loop)
    // Code contains def add_numbers(a, b): return a - b
    if (input.language.toLowerCase() === 'python' && input.sourceCode.includes('a - b')) {
      if (isFirstAttempt) {
        // First attempt: LLM makes an incomplete guess (fixes it to multiply instead of add)
        return {
          analysis: {
            rootCause: "The function 'add_numbers' is using subtraction operator (-) instead of addition operator (+). Our first guess is that it might be multiplication, let's try that.",
            severity: "MEDIUM"
          },
          patch: {
            diff: `--- original.py\n+++ patched.py\n@@ -1,2 +1,2 @@\n def add_numbers(a, b):\n-    return a - b\n+    return a * b`,
            fullFixedCode: input.sourceCode.replace('return a - b', 'return a * b')
          }
        };
      } else {
        // Second attempt: LLM reflects on the sandbox test error and makes the correct fix
        return {
          analysis: {
            rootCause: "The sandbox tests reported that add_numbers(2, 3) returned 6 instead of 5. The correct operator is addition (+).",
            severity: "MEDIUM"
          },
          patch: {
            diff: `--- original.py\n+++ patched.py\n@@ -1,2 +1,2 @@\n def add_numbers(a, b):\n-    return a - b\n+    return a + b`,
            fullFixedCode: input.sourceCode.replace('return a - b', 'return a + b')
          }
        };
      }
    }

    // SCENARIO 2: TypeScript JSON Parser bug
    // export function parseJSON(str: string) { return JSON.parse(str); }
    if (input.language.toLowerCase() === 'typescript' && input.sourceCode.includes('JSON.parse(str)')) {
      if (isFirstAttempt) {
        // First attempt: simple try-catch but returns null
        return {
          analysis: {
            rootCause: "JSON.parse throws an exception when passing invalid JSON strings or undefined. We should wrap it in a try-catch block.",
            severity: "HIGH"
          },
          patch: {
            diff: `--- original.ts\n+++ patched.ts\n@@ -1,3 +1,7 @@\n export function parseJSON(str: string) {\n-  return JSON.parse(str);\n+  try {\n+    return JSON.parse(str);\n+  } catch (e) {\n+    return null;\n+  }\n }`,
            fullFixedCode: input.sourceCode.replace('return JSON.parse(str);', 'try {\n    return JSON.parse(str);\n  } catch (e) {\n    return null;\n  }')
          }
        };
      } else {
        // Second attempt: handle the default fallback value requested by tests
        return {
          analysis: {
            rootCause: "The sandbox tests indicate that parseJSON(str, fallback) should return the fallback value when JSON parsing fails, rather than null.",
            severity: "HIGH"
          },
          patch: {
            diff: `--- original.ts\n+++ patched.ts\n@@ -1,3 +1,7 @@\n-export function parseJSON(str: string) {\n-  return JSON.parse(str);\n+export function parseJSON(str: string, fallback: any = {}) {\n+  try {\n+    return JSON.parse(str);\n+  } catch (e) {\n+    return fallback;\n+  }\n }`,
            fullFixedCode: input.sourceCode.replace(
              /export function parseJSON\(str: string\)\s*\{\s*return JSON\.parse\(str\);\s*\}/g,
              'export function parseJSON(str: string, fallback: any = {}) {\n  try {\n    return JSON.parse(str);\n  } catch (e) {\n    return fallback;\n  }\n}'
            )
          }
        };
      }
    }

    // Default Fallback Scenario (generic bug fixer)
    return {
      analysis: {
        rootCause: "Static analysis detected potential runtime failure. Applying defensive coding pattern and patching return expression.",
        severity: "LOW"
      },
      patch: {
        diff: `--- original.code\n+++ patched.code\n@@ -1,2 +1,3 @@\n // Patched automatically by automated platform\n+if (typeof input !== 'undefined') {\n // original logic here\n+}`,
        fullFixedCode: `// Patched automatically by automated platform\n${input.sourceCode}`
      }
    };
  }
}
export class OpenAIStrategy implements LLMStrategy {
  name = 'OpenAI GPT-4o';
  async fix(input: LLMInput): Promise<LLMFixResult> {
    // Return standard mock behavior for OpenAI Strategy selection
    return new MockLLMStrategy().fix(input);
  }
}
export class LlamaStrategy implements LLMStrategy {
  name = 'Llama 3.3 (Offline)';
  async fix(input: LLMInput): Promise<LLMFixResult> {
    // Return standard mock behavior for Llama Strategy selection
    return new MockLLMStrategy().fix(input);
  }
}
