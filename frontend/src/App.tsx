import React, { useState, useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { 
  Play, ShieldAlert, Cpu, CheckCircle2, AlertTriangle, Clock, RefreshCw, 
  Terminal, Code2, Layers, Check, X, BookOpen, Trash2, Zap
} from 'lucide-react';

// Define Interfaces matching backend
interface ErrorContext {
  source: 'compiler' | 'linter' | 'runtime' | 'test_suite';
  errorMessage: string;
  stackTrace: string | null;
}

interface FilterContext {
  jobId: string;
  language: string;
  framework: string | null;
  sourceCode: string;
  errorContext: ErrorContext;
  testSuiteCode?: string;
  llmStrategy: string;
  sandboxMock: boolean;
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

interface FeedbackIteration {
  iteration: number;
  failedPatch: string;
  errorMsg: string;
}

interface Job {
  jobId: string;
  status: 'queued' | 'started' | 'completed' | 'failed';
  currentStep: string; // INGEST, SANITIZE, AST_PARSE, LLM_PATCH, SANDBOX_VALIDATE, SHIP
  context: FilterContext;
  error?: string;
  feedbackIterations: FeedbackIteration[];
  updatedAt: string;
}

// Preset Templates
const PRESETS = [
  {
    name: "Python Logic Error (Self-Correction)",
    language: "python",
    sourceCode: `def add_numbers(a, b):
    # This function should add two numbers together
    return a - b
`,
    testSuiteCode: `def test_add_numbers():
    assert add_numbers(2, 3) == 5, "Should add positive numbers"
    assert add_numbers(-1, 1) == 0, "Should add negative/positive"
`,
    errorContext: {
      source: "test_suite",
      errorMessage: "AssertionError: assert add_numbers(2, 3) == 5. Got: -1.",
      stackTrace: "File \"test_math.py\", line 2, in test_add_numbers\n    assert add_numbers(2, 3) == 5"
    },
    llmStrategy: "mock",
    description: "Demonstrates a logical error. The pipeline fails its first sandbox test run (returns wrong multiplication/subtraction output), triggers the self-correction feedback loop, and automatically fixes the operator to '+' on the second run."
  },
  {
    name: "TypeScript JSON Parser (API Sig Customization)",
    language: "typescript",
    sourceCode: `export function parseJSON(str: string) {
  return JSON.parse(str);
}
`,
    testSuiteCode: `// Tests expects parseJSON to take a default fallback parameter
// and return it if parsing fails.
const result1 = parseJSON('{"ok": true}');
const result2 = parseJSON('invalid', { fallback: true });
if (typeof result1 !== 'object') throw new Error("Should parse valid JSON");
if (result2.fallback !== true) throw new Error("Should return fallback for invalid JSON");
`,
    errorContext: {
      source: "compiler",
      errorMessage: "Expected 2 arguments, but got 1. Specifying undefined JSON should return default fallback.",
      stackTrace: "src/parser.test.ts:3:25 - error TS2554: Expected 2 arguments, but got 1."
    },
    llmStrategy: "mock",
    description: "Demonstrates signature updates. First LLM fix wraps JSON.parse in try/catch returning null. The sandbox tests fail because they require returning a default fallback parameter. The LLM corrects the signature and passes the second run."
  },
  {
    name: "Forced AST Parse Failure (Early Exit/Cost Saving)",
    language: "typescript",
    sourceCode: `export function calculateTotal(price: number, tax: number) {
  const total = price + tax;
  // Syntax error: missing parenthesis in if statement
  if (total > 100 {
    return total * 0.9;
  }
  return total;
}
`,
    testSuiteCode: `// Test syntax
`,
    errorContext: {
      source: "compiler",
      errorMessage: "SyntaxError: Unexpected token {",
      stackTrace: "  if (total > 100 {\n                  ^"
    },
    llmStrategy: "mock",
    description: "Triggers early termination at the AST Parse Filter. By verifying syntactic layout validity before dispatching calls to remote LLMs, the platform prevents costly API token waste on uncompilable code."
  }
];

export default function App() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  
  // Input fields
  const [language, setLanguage] = useState('python');
  const [sourceCode, setSourceCode] = useState(PRESETS[0].sourceCode);
  const [testSuiteCode, setTestSuiteCode] = useState(PRESETS[0].testSuiteCode);
  const [errorSource, setErrorSource] = useState<'compiler' | 'linter' | 'runtime' | 'test_suite'>('test_suite');
  const [errorMessage, setErrorMessage] = useState(PRESETS[0].errorContext.errorMessage);
  const [stackTrace, setStackTrace] = useState(PRESETS[0].errorContext.stackTrace);
  const [llmStrategy, setLlmStrategy] = useState('mock');
  const [sandboxMock, setSandboxMock] = useState(true);
  
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [config, setConfig] = useState<{ hasGeminiApiKey: boolean; availableLlmStrategies: string[] } | null>(null);
  const socketRef = useRef<Socket | null>(null);

  // Stats derivation
  const totalJobs = jobs.length;
  const completedJobs = jobs.filter(j => j.status === 'completed').length;
  const failedJobs = jobs.filter(j => j.status === 'failed').length;
  const successRate = totalJobs > 0 ? Math.round((completedJobs / (completedJobs + failedJobs || 1)) * 100) : 0;
  
  // Calculate tokens/cost saved. Let's assume an LLM call costs $0.015, and early exits save 100% of LLM calls.
  // Also count successful retries as "self-healing saves".
  const astTerminatedCount = jobs.filter(j => j.currentStep === 'AST_PARSE' && j.status === 'failed').length;
  const estimatedSavings = (astTerminatedCount * 0.015) + (jobs.filter(j => j.status === 'completed' && j.feedbackIterations.length > 0).length * 0.01);

  // Initialize Socket Connection & Config fetch
  useEffect(() => {
    // Fetch system configurations
    fetch('http://localhost:4000/api/config')
      .then(res => res.json())
      .then(data => setConfig(data))
      .catch(err => console.error("Error fetching system configuration:", err));

    // Connect WebSockets
    const socket = io('http://localhost:4000');
    socketRef.current = socket;

    socket.on('init_jobs', (loadedJobs: Job[]) => {
      setJobs(loadedJobs);
      if (loadedJobs.length > 0 && !selectedJobId) {
        setSelectedJobId(loadedJobs[0].jobId);
      }
    });

    socket.on('job_created', (newJob: Job) => {
      setJobs(prev => [newJob, ...prev]);
      setSelectedJobId(newJob.jobId);
    });

    socket.on('job_changed', (updatedJob: Job) => {
      setJobs(prev => prev.map(job => job.jobId === updatedJob.jobId ? updatedJob : job));
    });

    socket.on('jobs_cleared', () => {
      setJobs([]);
      setSelectedJobId(null);
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  // Sync details if preset chosen
  const applyPreset = (presetIndex: number) => {
    const preset = PRESETS[presetIndex];
    setLanguage(preset.language);
    setSourceCode(preset.sourceCode);
    setTestSuiteCode(preset.testSuiteCode);
    setErrorSource(preset.errorContext.source as any);
    setErrorMessage(preset.errorContext.errorMessage);
    setStackTrace(preset.errorContext.stackTrace);
    setLlmStrategy(preset.llmStrategy);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      const response = await fetch('http://localhost:4000/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language,
          sourceCode,
          testSuiteCode,
          errorContext: {
            source: errorSource,
            errorMessage,
            stackTrace
          },
          llmStrategy,
          sandboxMock
        })
      });

      const data = await response.json();
      if (!response.ok) {
        alert(data.error || 'Submission failed');
      } else {
        setSelectedJobId(data.jobId);
      }
    } catch (err) {
      console.error(err);
      alert('Failed to connect to backend server. Make sure backend is running.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClearAll = async () => {
    if (confirm('Are you sure you want to clear all jobs history?')) {
      await fetch('http://localhost:4000/api/jobs/clear', { method: 'POST' });
    }
  };

  // Find active job details
  const activeJob = jobs.find(j => j.jobId === selectedJobId);

  // Helper to render steps stepper
  const stepsList: { key: string; label: string; desc: string }[] = [
    { key: 'INGEST', label: 'Ingest Layer', desc: 'Webhooks parse event payloads' },
    { key: 'SANITIZE', label: 'Sanitize Filter', desc: 'Scrape malicious code injection' },
    { key: 'AST_PARSE', label: 'AST Validate', desc: 'Syntax verification validation' },
    { key: 'LLM_PATCH', label: 'LLM Pipeline', desc: 'Deterministic model patching' },
    { key: 'SANDBOX_VALIDATE', label: 'Sandbox run', desc: 'Secure compilation/assertion' },
    { key: 'SHIP', label: 'Ship Code', desc: 'Finalize branch and deploy' }
  ];

  const getStepStatus = (job: Job, stepKey: string) => {
    const stepOrder = ['INGEST', 'SANITIZE', 'AST_PARSE', 'LLM_PATCH', 'SANDBOX_VALIDATE', 'SHIP'];
    const jobStepIdx = stepOrder.indexOf(job.currentStep);
    const stepIdx = stepOrder.indexOf(stepKey);

    if (job.status === 'failed' && job.currentStep === stepKey) {
      return 'failed';
    }
    if (job.status === 'completed') {
      return 'completed';
    }
    if (jobStepIdx === stepIdx) {
      return job.status === 'started' ? 'running' : 'pending';
    }
    if (jobStepIdx > stepIdx) {
      return 'completed';
    }
    return 'pending';
  };

  // Unified git diff custom component
  const renderDiff = (diffText?: string) => {
    if (!diffText) return <p className="text-gray-400 text-xs italic">No diff generated.</p>;
    const lines = diffText.split('\n');

    return (
      <div className="bg-slate-950 font-mono text-xs rounded-lg border border-slate-800/80 overflow-hidden shadow-inner">
        <div className="bg-slate-900 border-b border-slate-800/80 px-4 py-2 flex items-center justify-between text-slate-400">
          <span>Unified Git Diff Patch</span>
          <span className="text-[10px] text-indigo-400 bg-indigo-950/40 border border-indigo-900/40 px-2 py-0.5 rounded-full font-sans uppercase">Git Format</span>
        </div>
        <div className="overflow-x-auto p-4 space-y-1">
          {lines.map((line, idx) => {
            let lineClass = 'text-slate-300';
            if (line.startsWith('+') && !line.startsWith('+++')) {
              lineClass = 'diff-line-added px-1.5 py-0.5 rounded-sm block w-full';
            } else if (line.startsWith('-') && !line.startsWith('---')) {
              lineClass = 'diff-line-removed px-1.5 py-0.5 rounded-sm block w-full';
            } else if (line.startsWith('@@')) {
              lineClass = 'text-indigo-400/80 italic block w-full border-b border-slate-900 py-1 font-semibold';
            }
            return (
              <div key={idx} className={`${lineClass} whitespace-pre`}>
                {line}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#070b13] relative overflow-hidden flex flex-col">
      {/* Background decoration elements */}
      <div className="absolute top-[-20%] left-[-10%] w-[50%] h-[50%] rounded-full ambient-glow-1 pointer-events-none filter blur-[80px]" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[50%] h-[50%] rounded-full ambient-glow-2 pointer-events-none filter blur-[80px]" />
      
      {/* Header bar */}
      <header className="border-b border-slate-800/80 bg-slate-950/60 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-indigo-600 to-pink-600 flex items-center justify-center glow-indigo">
              <ShieldAlert className="w-6 h-6 text-white" />
            </div>
            <div>
              <span className="font-extrabold text-xl tracking-tight bg-gradient-to-r from-white via-slate-200 to-slate-400 bg-clip-text text-transparent">
                BUGSHIELD
              </span>
              <span className="ml-1.5 text-[10px] text-indigo-400 bg-indigo-950/60 border border-indigo-900/40 px-2 py-0.5 rounded-full uppercase tracking-wider font-semibold font-sans">
                Enterprise v1.0
              </span>
            </div>
          </div>
          
          <div className="flex items-center space-x-4">
            <div className="text-right text-xs">
              <span className="text-slate-400">Engine API: </span>
              <span className="text-emerald-400 font-mono">http://localhost:4000</span>
            </div>
            {config?.hasGeminiApiKey ? (
              <span className="text-xs bg-emerald-950/50 border border-emerald-900/50 text-emerald-400 px-3 py-1 rounded-full flex items-center space-x-1.5 font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                <span>Gemini API Connected</span>
              </span>
            ) : (
              <span className="text-xs bg-amber-950/50 border border-amber-900/50 text-amber-400 px-3 py-1 rounded-full flex items-center space-x-1.5 font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                <span>Mock Mode Active</span>
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Main Body container */}
      <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full grid grid-cols-1 lg:grid-cols-12 gap-8 z-10">
        
        {/* Row 0: Platform Analytics Overview */}
        <section className="lg:col-span-12 grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="glass-panel p-5 rounded-2xl flex items-center justify-between border border-slate-800/80 shadow-md">
            <div>
              <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Total Ingested Jobs</p>
              <h3 className="text-3xl font-bold font-sans text-white mt-1">{totalJobs}</h3>
            </div>
            <div className="w-10 h-10 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-center text-indigo-400">
              <Layers className="w-5 h-5" />
            </div>
          </div>

          <div className="glass-panel p-5 rounded-2xl flex items-center justify-between border border-slate-800/80 shadow-md">
            <div>
              <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Fix Success Rate</p>
              <h3 className="text-3xl font-bold font-sans text-white mt-1">{successRate}%</h3>
            </div>
            <div className="w-10 h-10 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-center text-emerald-400">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>

          <div className="glass-panel p-5 rounded-2xl flex items-center justify-between border border-slate-800/80 shadow-md">
            <div>
              <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Estimated Cost Saved</p>
              <h3 className="text-3xl font-bold font-sans text-white mt-1">${estimatedSavings.toFixed(3)}</h3>
            </div>
            <div className="w-10 h-10 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-center text-indigo-400">
              <Zap className="w-5 h-5" />
            </div>
          </div>

          <div className="glass-panel p-5 rounded-2xl flex items-center justify-between border border-slate-800/80 shadow-md">
            <div>
              <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Feedback Loop Resolves</p>
              <h3 className="text-3xl font-bold font-sans text-white mt-1">
                {jobs.filter(j => j.status === 'completed' && j.feedbackIterations.length > 0).length}
              </h3>
            </div>
            <div className="w-10 h-10 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-center text-pink-400">
              <RefreshCw className="w-5 h-5" />
            </div>
          </div>
        </section>

        {/* Row 1: Left Pane (Inputs & Presets) - 5 Cols */}
        <section className="lg:col-span-5 space-y-8 flex flex-col h-full">
          {/* Preset Buttons Panel */}
          <div className="glass-panel p-6 rounded-2xl border border-slate-800/80 shadow-lg space-y-4">
            <h3 className="text-md font-bold text-slate-200 flex items-center space-x-2">
              <BookOpen className="w-4 h-4 text-indigo-400" />
              <span>Diagnostic Presets</span>
            </h3>
            <div className="space-y-3">
              {PRESETS.map((p, idx) => (
                <button
                  key={idx}
                  onClick={() => applyPreset(idx)}
                  className="w-full text-left p-3.5 rounded-xl border border-slate-800/60 bg-slate-900/40 hover:bg-slate-900/80 hover:border-slate-700/80 transition-all text-xs flex flex-col space-y-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-bold text-indigo-300">{p.name}</span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400 uppercase font-mono">{p.language}</span>
                  </div>
                  <p className="text-slate-400 text-[11px] leading-relaxed line-clamp-2">{p.description}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Core Submission Form */}
          <form onSubmit={handleSubmit} className="glass-panel p-6 rounded-2xl border border-slate-800/80 shadow-lg space-y-5 flex-1 flex flex-col">
            <h3 className="text-md font-bold text-slate-200 flex items-center space-x-2">
              <Code2 className="w-4 h-4 text-indigo-400" />
              <span>Orchestrator Playground</span>
            </h3>

            {/* Selects */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Target Language</label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full text-xs bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="python">Python</option>
                  <option value="typescript">TypeScript</option>
                  <option value="javascript">JavaScript</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">LLM Strategy</label>
                <select
                  value={llmStrategy}
                  onChange={(e) => setLlmStrategy(e.target.value)}
                  className="w-full text-xs bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="mock">Local Simulator (Mock)</option>
                  <option value="gemini">Gemini 2.5 Flash</option>
                  <option value="openai">OpenAI GPT-4o (Simulated)</option>
                  <option value="llama">Llama 3.3 (Simulated)</option>
                </select>
              </div>
            </div>

            {/* Source Code */}
            <div className="flex-1 flex flex-col min-h-[160px]">
              <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Buggy Source Code</label>
              <textarea
                value={sourceCode}
                onChange={(e) => setSourceCode(e.target.value)}
                className="w-full flex-1 font-mono text-[11px] bg-slate-950 border border-slate-800 rounded-lg p-3 text-emerald-400 focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none min-h-[120px]"
                placeholder="def add(a, b): ..."
              />
            </div>

            {/* Test Suite Code */}
            <div className="flex-1 flex flex-col min-h-[120px]">
              <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Validation Test Suite</label>
              <textarea
                value={testSuiteCode}
                onChange={(e) => setTestSuiteCode(e.target.value)}
                className="w-full flex-1 font-mono text-[11px] bg-slate-950 border border-slate-800 rounded-lg p-3 text-indigo-300 focus:outline-none focus:ring-1 focus:ring-indigo-500 resize-none min-h-[80px]"
                placeholder="def test_add(): ..."
              />
            </div>

            {/* Error contexts */}
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-1">
                <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Error Source</label>
                <select
                  value={errorSource}
                  onChange={(e) => setErrorSource(e.target.value as any)}
                  className="w-full text-xs bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="compiler">Compiler</option>
                  <option value="linter">Linter</option>
                  <option value="runtime">Runtime</option>
                  <option value="test_suite">Test Suite</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Error Message</label>
                <input
                  type="text"
                  value={errorMessage}
                  onChange={(e) => setErrorMessage(e.target.value)}
                  className="w-full text-xs bg-slate-900 border border-slate-800 rounded-lg p-2.5 text-white focus:outline-none focus:border-indigo-500"
                  placeholder="AssertionError: ..."
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Stack Trace</label>
              <textarea
                value={stackTrace}
                onChange={(e) => setStackTrace(e.target.value)}
                className="w-full font-mono text-[10px] bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-red-300 focus:outline-none focus:ring-1 focus:ring-indigo-500 h-16 resize-none"
                placeholder="Traceback (most recent call last): ..."
              />
            </div>

            {/* Config Sandbox Option */}
            <div className="flex items-center justify-between border-t border-slate-800/80 pt-4">
              <div className="flex items-center space-x-2">
                <input
                  id="sandboxMock"
                  type="checkbox"
                  checked={sandboxMock}
                  onChange={(e) => setSandboxMock(e.target.checked)}
                  className="w-4 h-4 rounded text-indigo-600 bg-slate-900 border-slate-800 focus:ring-indigo-500"
                />
                <label htmlFor="sandboxMock" className="text-xs text-slate-300 font-medium">Use Isolated Sandbox Simulation</label>
              </div>
              
              <button
                type="submit"
                disabled={isSubmitting || isSubmitting}
                className="bg-gradient-to-r from-indigo-600 to-pink-600 text-white font-bold text-xs py-2.5 px-5 rounded-xl hover:opacity-90 hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center space-x-2 shadow-lg disabled:opacity-50"
              >
                {isSubmitting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                <span>Ingest Code</span>
              </button>
            </div>
          </form>
        </section>

        {/* Row 1: Right Pane (Jobs queue and details) - 7 Cols */}
        <section className="lg:col-span-7 flex flex-col space-y-8 h-full">
          
          {/* Top Panel: Job Queue and Active status */}
          <div className="glass-panel p-6 rounded-2xl border border-slate-800/80 shadow-lg space-y-4 flex-1 flex flex-col min-h-[300px]">
            <div className="flex items-center justify-between">
              <h3 className="text-md font-bold text-slate-200 flex items-center space-x-2">
                <Layers className="w-4 h-4 text-indigo-400" />
                <span>Distributed Pipeline Jobs ({jobs.length})</span>
              </h3>
              {jobs.length > 0 && (
                <button
                  onClick={handleClearAll}
                  className="text-xs text-slate-400 hover:text-red-400 flex items-center space-x-1 border border-slate-800/60 bg-slate-900/20 hover:bg-slate-900/60 hover:border-red-900/40 px-2.5 py-1.5 rounded-lg transition-all"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear All</span>
                </button>
              )}
            </div>

            {/* Queue List */}
            <div className="flex-1 overflow-y-auto max-h-[220px] space-y-2 border border-slate-900 p-2.5 rounded-xl bg-slate-950/40">
              {jobs.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-8 space-y-2 text-slate-500">
                  <Terminal className="w-8 h-8 text-slate-700 animate-pulse" />
                  <p className="text-xs">No active pipeline jobs in execution queue.</p>
                  <p className="text-[10px] text-slate-600">Apply a preset and press Ingest Code to start.</p>
                </div>
              ) : (
                jobs.map(job => {
                  const isActive = job.jobId === selectedJobId;
                  const feedbackLoopsCount = job.feedbackIterations.length;
                  
                  return (
                    <button
                      key={job.jobId}
                      onClick={() => setSelectedJobId(job.jobId)}
                      className={`w-full text-left p-3.5 rounded-xl border flex items-center justify-between transition-all ${
                        isActive 
                          ? 'bg-slate-900/80 border-indigo-500/50 shadow-md ring-1 ring-indigo-500/10' 
                          : 'bg-slate-950/60 border-slate-800/80 hover:bg-slate-900/40 hover:border-slate-800'
                      }`}
                    >
                      <div className="flex items-center space-x-3">
                        {/* Status Icon */}
                        {job.status === 'completed' && <CheckCircle2 className="w-4.5 h-4.5 text-emerald-400" />}
                        {job.status === 'failed' && <AlertTriangle className="w-4.5 h-4.5 text-red-400" />}
                        {job.status === 'started' && <RefreshCw className="w-4.5 h-4.5 text-indigo-400 animate-spin" />}
                        {job.status === 'queued' && <Clock className="w-4.5 h-4.5 text-slate-400" />}
                        
                        <div>
                          <div className="flex items-center space-x-2">
                            <span className="font-bold text-xs text-white font-mono">{job.jobId}</span>
                            <span className="text-[10px] bg-slate-800 border border-slate-700/60 px-1.5 py-0.5 rounded text-slate-300 font-mono capitalize">
                              {job.context.language}
                            </span>
                          </div>
                          <p className="text-[10px] text-slate-400 mt-1 truncate max-w-[200px] md:max-w-[280px]">
                            Msg: {job.context.errorContext.errorMessage}
                          </p>
                        </div>
                      </div>

                      <div className="text-right flex items-center space-x-3.5">
                        {feedbackLoopsCount > 0 && (
                          <span className="text-[10px] bg-pink-950/40 border border-pink-900/40 text-pink-400 px-2 py-0.5 rounded-full flex items-center space-x-1 font-semibold">
                            <RefreshCw className="w-2.5 h-2.5" />
                            <span>Retries: {feedbackLoopsCount}</span>
                          </span>
                        )}
                        <span className={`text-[10px] font-sans px-2.5 py-1 rounded-full uppercase tracking-wider font-bold ${
                          job.status === 'completed' ? 'bg-emerald-950/50 border border-emerald-900/50 text-emerald-400' :
                          job.status === 'failed' ? 'bg-red-950/50 border border-red-900/50 text-red-400' :
                          job.status === 'started' ? 'bg-indigo-950/50 border border-indigo-900/50 text-indigo-400 animate-pulse' :
                          'bg-slate-900/50 border border-slate-800 text-slate-400'
                        }`}>
                          {job.status}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Bottom Panel: Selected Job Inspection */}
          {activeJob ? (
            <div className="glass-panel p-6 rounded-2xl border border-slate-800/80 shadow-lg space-y-6 flex-1 flex flex-col">
              
              {/* Stepper Details */}
              <div className="space-y-4">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest">Pipeline Lifecyle Execution Stage</h3>
                <div className="grid grid-cols-3 md:grid-cols-6 gap-2">
                  {stepsList.map(step => {
                    const status = getStepStatus(activeJob, step.key);
                    
                    return (
                      <div 
                        key={step.key} 
                        className={`p-2.5 rounded-xl border flex flex-col justify-between text-left space-y-1.5 transition-all ${
                          status === 'completed' ? 'bg-emerald-950/20 border-emerald-900/40 text-emerald-300' :
                          status === 'failed' ? 'bg-red-950/30 border-red-900/40 text-red-300 glow-red' :
                          status === 'running' ? 'bg-indigo-950/40 border-indigo-500/50 text-indigo-300 glow-indigo' :
                          'bg-slate-950/30 border-slate-850/60 text-slate-500'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold tracking-tight uppercase">{step.label}</span>
                          {status === 'completed' && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                          {status === 'failed' && <X className="w-3.5 h-3.5 text-red-400" />}
                          {status === 'running' && <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin" />}
                        </div>
                        <p className="text-[9px] leading-tight text-slate-400 line-clamp-2">{step.desc}</p>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Error messages if pipeline failed */}
              {activeJob.status === 'failed' && activeJob.error && (
                <div className="bg-red-950/20 border border-red-900/40 rounded-xl p-4 flex items-start space-x-3 text-red-300">
                  <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="font-bold text-xs">Pipeline Aborted Early</h4>
                    <p className="text-[11px] mt-1 leading-relaxed">{activeJob.error}</p>
                  </div>
                </div>
              )}

              {/* Self-Correction Loop Iterations timeline (Visual Loop feedback) */}
              {activeJob.feedbackIterations && activeJob.feedbackIterations.length > 0 && (
                <div className="space-y-3">
                  <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest flex items-center space-x-1">
                    <RefreshCw className="w-3.5 h-3.5 text-pink-400 animate-spin" />
                    <span className="text-pink-300">Self-Correction Feedback Loop Iterations</span>
                  </h4>
                  <div className="space-y-3.5 max-h-[180px] overflow-y-auto pr-1 bg-slate-950/30 border border-slate-900 rounded-xl p-4">
                    {activeJob.feedbackIterations.map((it, idx) => (
                      <div key={idx} className="relative pl-6 border-l border-pink-900/60 space-y-1">
                        {/* Bullet point */}
                        <div className="absolute left-[-5px] top-1 w-2.5 h-2.5 rounded-full bg-pink-500 shadow-glow" />
                        <span className="text-[10px] font-bold text-pink-400 font-mono">Iteration #{it.iteration} - Verification Failure</span>
                        <div className="bg-slate-950 rounded-lg p-3 border border-pink-900/30 space-y-2 mt-1">
                          <div>
                            <span className="text-[9px] uppercase tracking-wider font-semibold text-slate-400">Sandbox Test Error:</span>
                            <pre className="text-[10px] text-red-300 whitespace-pre-wrap mt-0.5 bg-slate-900/60 p-2 rounded border border-slate-900">{it.errorMsg}</pre>
                          </div>
                          <div>
                            <span className="text-[9px] uppercase tracking-wider font-semibold text-slate-400">Failed Patch Attempt:</span>
                            <pre className="text-[9px] font-mono text-slate-500 overflow-x-auto mt-0.5 bg-slate-900/60 p-2 rounded max-h-16 border border-slate-900">{it.failedPatch}</pre>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Step Detail: Analysis and diff patches */}
              {activeJob.context.patch ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1">
                  
                  {/* Analysis Left Column */}
                  <div className="space-y-4">
                    <div>
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest">Root Cause Diagnostics</h4>
                      <div className="mt-2 bg-slate-950 rounded-xl p-4 border border-slate-900 space-y-3 shadow-inner">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-slate-400">Threat Severity:</span>
                          <span className={`text-[10px] font-sans px-2.5 py-0.5 rounded-full font-bold uppercase ${
                            activeJob.context.analysis?.severity === 'CRITICAL' ? 'bg-red-950/60 border border-red-900/60 text-red-400' :
                            activeJob.context.analysis?.severity === 'HIGH' ? 'bg-amber-950/60 border border-amber-900/60 text-amber-400' :
                            activeJob.context.analysis?.severity === 'MEDIUM' ? 'bg-indigo-950/60 border border-indigo-900/60 text-indigo-400' :
                            'bg-slate-900/60 border border-slate-800 text-slate-400'
                          }`}>
                            {activeJob.context.analysis?.severity}
                          </span>
                        </div>
                        <p className="text-xs text-slate-300 leading-relaxed">
                          {activeJob.context.analysis?.rootCause}
                        </p>
                      </div>
                    </div>

                    {activeJob.context.sandboxResult && (
                      <div>
                        <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest">Sandbox Execution Logs</h4>
                        <div className="mt-2 bg-slate-950 rounded-xl p-3 border border-slate-900 font-mono text-[10px] text-slate-300 space-y-1.5 shadow-inner">
                          <div className="flex items-center space-x-1.5 text-slate-400 border-b border-slate-900 pb-1">
                            <Terminal className="w-3.5 h-3.5" />
                            <span>stdout / stderr</span>
                          </div>
                          <pre className="whitespace-pre-wrap max-h-32 overflow-y-auto leading-relaxed pt-1">
                            {activeJob.context.sandboxResult.rawLogs}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Patch Right Column */}
                  <div className="flex flex-col h-full min-h-[200px]">
                    <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">Automated Code Patch</h4>
                    <div className="flex-1 flex flex-col">
                      {renderDiff(activeJob.context.patch?.diff)}
                    </div>
                  </div>

                </div>
              ) : (
                activeJob.status === 'started' && (
                  <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-3">
                    <RefreshCw className="w-8 h-8 text-indigo-500 animate-spin" />
                    <div>
                      <h4 className="font-bold text-xs text-slate-300">Processing Job through Pipeline...</h4>
                      <p className="text-[10px] text-slate-500 mt-1">Selecting LLM Strategy, parsing AST, and preparing runtime validation sandbox.</p>
                    </div>
                  </div>
                )
              )}
            </div>
          ) : (
            <div className="glass-panel p-8 rounded-2xl border border-slate-800/80 shadow-lg flex-1 flex flex-col items-center justify-center text-center text-slate-500">
              <Cpu className="w-10 h-10 text-slate-700 animate-pulse" />
              <h4 className="font-bold text-xs text-slate-400 mt-3">No Pipeline Job Selected</h4>
              <p className="text-[10px] text-slate-500 mt-1">Select an active job from the queue list to inspect execution trace details, log outputs, and self-correction iterations.</p>
            </div>
          )}

        </section>
      </main>

      {/* Footer copyright */}
      <footer className="border-t border-slate-900 bg-slate-950/40 py-4 mt-auto text-center">
        <p className="text-[10px] text-slate-600">
          BugShield Remediation Hub © 2026. Made for production-grade event-driven developer platforms.
        </p>
      </footer>
    </div>
  );
}
