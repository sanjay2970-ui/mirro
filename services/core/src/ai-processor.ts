import {
  runBoardCritique,
  runBoardSummary,
  runClusterStickies,
  runTextToDiagram,
  type AIProviderConfig,
} from '@mirro/shared';
import { AI_JOB_QUEUE, type BoardDocManager } from './board-store.js';
import type { MessageBus } from './bus.js';
import type { MirroRepository } from './repositories.js';

export interface QueuedAiJobPayload {
  jobId: string;
  boardId: string;
}

export class AiJobProcessor {
  constructor(
    private repo: MirroRepository,
    private docs: BoardDocManager,
    private bus: MessageBus,
    private aiConfig: AIProviderConfig,
  ) {}

  async enqueue(boardId: string, jobId: string): Promise<void> {
    const payload: QueuedAiJobPayload = { boardId, jobId };
    await this.bus.enqueueJob(AI_JOB_QUEUE, JSON.stringify(payload));
  }

  async startWorker(): Promise<() => void> {
    return this.bus.consumeJobs(AI_JOB_QUEUE, async (raw) => {
      const payload = JSON.parse(raw) as QueuedAiJobPayload;
      await this.processJob(payload.boardId, payload.jobId);
    });
  }

  async processJob(boardId: string, jobId: string): Promise<void> {
    const job = await this.repo.getAiJob(boardId, jobId);
    if (!job) return;
    if (job.status === 'completed') return;

    try {
      await this.repo.updateAiJob(jobId, {
        status: 'running',
        progress: 15,
        statusMessage: 'Reading current CRDT board state...',
      });
      await this.docs.publishEvent(boardId, 'ai_job_updated', {
        jobId,
        status: 'running',
        progress: 15,
        statusMessage: 'Reading current CRDT board state...',
      });

      const objects = await this.docs.getObjects(boardId);

      await this.repo.updateAiJob(jobId, {
        progress: 45,
        statusMessage:
          job.type === 'cluster'
            ? 'Grouping sticky notes into themes...'
            : job.type === 'diagram'
              ? 'Generating structured diagram layout...'
              : job.type === 'summary'
                ? 'Synthesizing key decisions & action items...'
                : 'Reviewing board objects for critique...',
      });
      await this.docs.publishEvent(boardId, 'ai_job_updated', {
        jobId,
        status: 'running',
        progress: 45,
      });

      let result;
      if (job.type === 'cluster') {
        result = await runClusterStickies(objects, job.selectedObjectIds, this.aiConfig);
      } else if (job.type === 'diagram') {
        result = await runTextToDiagram(job.prompt, objects, this.aiConfig);
      } else if (job.type === 'summary') {
        result = await runBoardSummary(objects, this.aiConfig);
      } else {
        result = await runBoardCritique(objects, this.aiConfig);
      }

      await this.repo.updateAiJob(jobId, {
        progress: 80,
        statusMessage: 'Applying changes as CRDT transaction...',
        provider: result.provider,
      });

      // Apply canvas operations as a single atomic CRDT transaction attributed to initiating user
      let inverse = null;
      if (result.operations.length > 0) {
        inverse = await this.docs.applyAiResult(
          boardId,
          jobId,
          result.operations,
          job.initiatingUserId,
        );
      }

      // Bonus: critique posts anchored comment threads
      if (result.critiqueComments && result.critiqueComments.length > 0) {
        for (const c of result.critiqueComments) {
          await this.repo.createComment({
            boardId,
            objectId: c.objectId,
            authorId: job.initiatingUserId,
            authorName: 'Mirro AI Facilitator',
            authorColor: '#7C3AED',
            body: c.body,
            isAi: true,
          });
        }
        await this.docs.publishEvent(boardId, 'comments_updated', { boardId, source: 'ai' });
      }

      await this.repo.updateAiJob(jobId, {
        status: 'completed',
        progress: 100,
        statusMessage: result.summary,
        provider: result.provider,
        resultSummary: result.summary,
        operations: result.operations,
        inverse,
      });

      await this.docs.publishEvent(boardId, 'ai_job_updated', {
        jobId,
        type: job.type,
        status: 'completed',
        progress: 100,
        statusMessage: result.summary,
        provider: result.provider,
        initiatingUserId: job.initiatingUserId,
        inverse,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI job failed';
      await this.repo.updateAiJob(jobId, {
        status: 'failed',
        progress: 100,
        statusMessage: message,
        error: message,
      });
      await this.docs.publishEvent(boardId, 'ai_job_updated', {
        jobId,
        status: 'failed',
        progress: 100,
        error: message,
      });
    }
  }
}
