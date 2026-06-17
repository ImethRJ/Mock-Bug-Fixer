import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import * as dotenv from 'dotenv';
import { QueueManager } from './infrastructure/queue/bullmq.queue';
import { eventBus } from './infrastructure/events/event-bus';
import { FilterContext } from './core/pipeline/pipes-and-filters';

// Load environment variables
dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 4000;

// Track jobs in memory for real-time dashboard state persistence
const jobsDatabase = new Map<string, {
  jobId: string;
  status: 'queued' | 'started' | 'completed' | 'failed';
  currentStep: string;
  context: FilterContext;
  error?: string;
  feedbackIterations: { iteration: number; failedPatch: string; errorMsg: string }[];
  updatedAt: string;
}>();

// Helper to update and broadcast job state
function updateJobState(jobId: string, update: Partial<typeof jobsDatabase extends Map<any, infer T> ? T : any>) {
  const existing = jobsDatabase.get(jobId);
  if (!existing) return;

  const updated = {
    ...existing,
    ...update,
    updatedAt: new Date().toISOString()
  };
  jobsDatabase.set(jobId, updated);
  io.emit('job_changed', updated);
}

// Subscribe to system events
eventBus.subscribe('job_update', (data: {
  jobId: string;
  step: string;
  status: 'queued' | 'started' | 'completed' | 'failed';
  context: FilterContext;
  error?: string;
}) => {
  const existing = jobsDatabase.get(data.jobId);
  if (!existing) {
    // Initial insert (queued status)
    const newJob = {
      jobId: data.jobId,
      status: data.status,
      currentStep: data.step,
      context: data.context,
      error: data.error,
      feedbackIterations: [],
      updatedAt: new Date().toISOString()
    };
    jobsDatabase.set(data.jobId, newJob);
    io.emit('job_created', newJob);
  } else {
    // Pipeline stage updates
    updateJobState(data.jobId, {
      status: data.status,
      currentStep: data.step,
      context: data.context,
      error: data.error
    });
  }
});

eventBus.subscribe('job_feedback_iteration', (data: {
  jobId: string;
  iteration: number;
  failedPatch: string;
  errorMsg: string;
}) => {
  const existing = jobsDatabase.get(data.jobId);
  if (existing) {
    const updatedIterations = [...existing.feedbackIterations, {
      iteration: data.iteration,
      failedPatch: data.failedPatch,
      errorMsg: data.errorMsg
    }];
    updateJobState(data.jobId, {
      feedbackIterations: updatedIterations
    });
  }
});

// API Routes
app.post('/api/jobs', async (req, res) => {
  const {
    language,
    framework,
    sourceCode,
    errorContext,
    testSuiteCode,
    llmStrategy,
    sandboxMock = true
  } = req.body;

  if (!language || !sourceCode || !errorContext || !errorContext.errorMessage) {
    return res.status(400).json({
      error: 'Missing required parameters (language, sourceCode, and errorContext with errorMessage are required).'
    });
  }

  const jobId = `job_${Math.random().toString(36).substring(2, 11)}`;

  const context: FilterContext = {
    jobId,
    language,
    framework: framework || null,
    sourceCode,
    errorContext: {
      source: errorContext.source || 'runtime',
      errorMessage: errorContext.errorMessage,
      stackTrace: errorContext.stackTrace || null
    },
    testSuiteCode: testSuiteCode || '',
    llmStrategy: llmStrategy || 'mock',
    sandboxMock: sandboxMock !== false, // Default to true unless explicitly false
    feedbackLoopCount: 0
  };

  try {
    await QueueManager.addJob(jobId, context);
    return res.status(202).json({
      success: true,
      message: 'Job submitted successfully.',
      jobId
    });
  } catch (error: any) {
    return res.status(500).json({
      error: `Failed to add job to queue: ${error.message}`
    });
  }
});

app.get('/api/jobs', (req, res) => {
  const jobs = Array.from(jobsDatabase.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
  return res.json(jobs);
});

app.post('/api/jobs/clear', (req, res) => {
  jobsDatabase.clear();
  io.emit('jobs_cleared');
  return res.json({ success: true, message: 'All jobs cleared.' });
});

app.get('/api/config', (req, res) => {
  return res.json({
    hasGeminiApiKey: !!process.env.GEMINI_API_KEY,
    availableLlmStrategies: ['Gemini 2.5 Flash', 'OpenAI GPT-4o', 'Llama 3.3 (Offline)', 'Mock LLM (Local Demo)'],
    availableLanguages: ['Python', 'TypeScript', 'JavaScript']
  });
});

// Socket.io Connection
io.on('connection', (socket) => {
  console.log(`[Socket] Client connected: ${socket.id}`);
  
  // Send existing jobs status to newly connected client
  const jobs = Array.from(jobsDatabase.values());
  socket.emit('init_jobs', jobs);

  socket.on('disconnect', () => {
    console.log(`[Socket] Client disconnected: ${socket.id}`);
  });
});

// Server bootstrap
async function bootstrap() {
  await QueueManager.initialize();
  server.listen(PORT, () => {
    console.log(`[Server] Core running at http://localhost:${PORT}`);
  });
}

bootstrap();
