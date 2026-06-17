import { LLMStrategy, LLMInput, LLMFixResult } from '../../../core/domain/ports/llm.strategy';
import { GoogleGenAI } from '@google/genai';

export class GeminiStrategy implements LLMStrategy {
  name = 'Gemini 2.5 Flash';
  private ai: any;

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      this.ai = new GoogleGenAI({ apiKey });
    }
  }

  async fix(input: LLMInput): Promise<LLMFixResult> {
    if (!this.ai) {
      throw new Error('GEMINI_API_KEY environment variable is not configured.');
    }

    const systemInstruction = `
## OBJECTIVE
You are the core engineering engine of an automated codebase remediation platform. Your job is to ingest an isolated code snippet, analyze its structural failures based on provided compiler/runtime error logs, generate a production-ready patch, and explain the root cause.

## SYSTEM INSTRUCTIONS & CONSTRAINTS
1. Strict Determinism: Do not include conversational filler, introductory remarks, or concluding commentary. 
2. Localized Modifications: Modify the minimum number of lines required to resolve the bug. Do not rewrite stable, unimpacted logic.
3. Performance Constraints: Ensure the patch maintains optimal algorithmic time and space complexity (O(n) or better where feasible).
4. Safety Guardrails: Validate that the generated code does not introduce security anti-patterns (e.g., SQL injection vectors, unsanitized inputs, prototype pollution, or unsafe deserialization).
`;

    // Construct prompt with context & feedback history
    let userPrompt = `
Input Context:
Language: ${input.language}
Framework: ${input.framework || 'None'}
Source Code:
\`\`\`${input.language}
${input.sourceCode}
\`\`\`

Error Context:
Source: ${input.errorContext.source}
ErrorMessage: ${input.errorContext.errorMessage}
StackTrace: ${input.errorContext.stackTrace || 'None'}
`;

    if (input.feedbackLoopHistory && input.feedbackLoopHistory.length > 0) {
      userPrompt += `\n### CRITICAL: Previous attempt(s) failed validation! Here is the failure history. Use this reflection to correct your patch:`;
      input.feedbackLoopHistory.forEach((attempt, index) => {
        userPrompt += `
Attempt #${index + 1}:
Failed Patch (Unified Diff):
\`\`\`diff
${attempt.failedPatch}
\`\`\`
Sandbox Validation Error/Logs:
${attempt.sandboxError}
`;
      });
      userPrompt += `\nPlease correct the code to resolve the sandbox error shown above.`;
    }

    try {
      const response = await this.ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [
          { role: 'user', parts: [{ text: userPrompt }] }
        ],
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              analysis: {
                type: 'OBJECT',
                properties: {
                  rootCause: { type: 'STRING', description: 'Precise technical explanation of why the bug occurred.' },
                  severity: { type: 'STRING', enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] }
                },
                required: ['rootCause', 'severity']
              },
              patch: {
                type: 'OBJECT',
                properties: {
                  diff: { type: 'STRING', description: 'Standard unified git diff format of the patch.' },
                  fullFixedCode: { type: 'STRING', description: 'The complete source file with the patch applied successfully.' }
                },
                required: ['diff', 'fullFixedCode']
              }
            },
            required: ['analysis', 'patch']
          }
        }
      });

      const text = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) {
        throw new Error('Empty response received from Gemini API');
      }

      return JSON.parse(text) as LLMFixResult;
    } catch (error: any) {
      console.error('Gemini API execution failed:', error);
      throw new Error(`Gemini API Error: ${error.message || error}`);
    }
  }
}
