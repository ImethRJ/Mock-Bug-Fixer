import { Queue, Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { FilterContext, PipesAndFiltersOrchestrator, PipelineObserver, PipelineStep } from '../../core/pipeline/pipes-and-filters';
import { eventBus } from '../events/event-bus';

const REDIS_HOST = process.env.REDIS_HOST || '127.0.0.1';
const REDIS_PORT = Number(process.env.REDIS_PORT) || 6379;

export class QueueManager {
  private static isRedisAvailable = false;
  private static bullQueue: Queue | null = null;
  private static bullWorker: Worker | null = null;

  // In-memory fallback queue properties
  private static inMemoryQueue: { jobId: string; context: FilterContext }[] = [];
  private static isProcessingInMemory = false;

  static async initialize() {
    console.log(`[QueueManager] Checking Redis connection at redis://${REDIS_HOST}:${REDIS_PORT}...`);
    
    try {
      const redisConnection = new Redis({
        host: REDIS_HOST,
        port: REDIS_PORT,
        maxRetriesPerRequest: null, // Required by BullMQ
        connectTimeout: 1500, // Timeout fast
      });

      await new Promise<void>((resolve, reject) => {
        redisConnection.once('connect', () => {
          this.isRedisAvailable = true;
          resolve();
        });
        redisConnection.once('error', (err) => {
          reject(err);
        });
      });

      if (this.isRedisAvailable) {
        console.log('[QueueManager] Redis detected. Initializing production BullMQ Queue.');
        this.bullQueue = new Queue('bug-fix-jobs', { connection: redisConnection as any });
        this.startBullWorker(redisConnection);
      }
    } catch (err) {
      console.warn('[QueueManager] Redis connection failed. Falling back to local In-Memory Queue.');
      this.isRedisAvailable = false;
    }
  }

  static async addJob(jobId: string, context: FilterContext) {
    eventBus.publish('job_update', {
      jobId,
      step: 'INGEST',
      status: 'queued',
      context,
      message: 'Job submitted and placed in queue.'
    });

    if (this.isRedisAvailable && this.bullQueue) {
      await this.bullQueue.add(jobId, context, { jobId });
    } else {
      this.inMemoryQueue.push({ jobId, context });
      // Trigger execution asynchronously
      setImmediate(() => this.processNextInMemoryJob());
    }
  }

  private static startBullWorker(connection: Redis) {
    this.bullWorker = new Worker(
      'bug-fix-jobs',
      async (job: Job) => {
        const context = job.data as FilterContext;
        await this.runPipeline(job.id || 'unknown', context);
      },
      { connection: connection as any }
    );

    this.bullWorker.on('completed', (job) => {
      console.log(`[QueueManager] BullMQ Job ${job.id} completed successfully`);
    });

    this.bullWorker.on('failed', (job, err) => {
      console.error(`[QueueManager] BullMQ Job ${job?.id} failed:`, err);
    });
  }

  private static async processNextInMemoryJob() {
    if (this.isProcessingInMemory || this.inMemoryQueue.length === 0) return;
    this.isProcessingInMemory = true;

    const current = this.inMemoryQueue.shift();
    if (current) {
      console.log(`[QueueManager] Processing in-memory job: ${current.jobId}`);
      try {
        await this.runPipeline(current.jobId, current.context);
      } catch (e) {
        console.error(`[QueueManager] In-memory job ${current.jobId} failed:`, e);
      }
    }

    this.isProcessingInMemory = false;
    // Process next item if any
    setImmediate(() => this.processNextInMemoryJob());
  }

  private static async runPipeline(jobId: string, context: FilterContext): Promise<FilterContext> {
    const observer: PipelineObserver = {
      onStepStart: (step: PipelineStep, ctx: FilterContext) => {
        eventBus.publish('job_update', {
          jobId,
          step,
          status: 'started',
          context: ctx
        });
      },
      onStepComplete: (step: PipelineStep, ctx: FilterContext) => {
        eventBus.publish('job_update', {
          jobId,
          step,
          status: 'completed',
          context: ctx
        });
      },
      onStepFailure: (step: PipelineStep, ctx: FilterContext, error: string) => {
        eventBus.publish('job_update', {
          jobId,
          step,
          status: 'failed',
          context: ctx,
          error
        });
      },
      onFeedbackIteration: (iteration: number, failedPatch: string, errorMsg: string) => {
        eventBus.publish('job_feedback_iteration', {
          jobId,
          iteration,
          failedPatch,
          errorMsg
        });
      }
    };

    const orchestrator = new PipesAndFiltersOrchestrator(observer);
    try {
      const result = await orchestrator.run(context);
      return result;
    } catch (error: any) {
      // Pipeline-level final catch
      eventBus.publish('job_update', {
        jobId,
        step: 'SHIP',
        status: 'failed',
        context,
        error: error.message || 'Unknown pipeline failure.'
      });
      throw error;
    }
  }
}
