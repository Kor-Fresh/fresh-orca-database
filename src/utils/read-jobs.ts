import { randomUUID } from 'node:crypto';
import { defaultReadSeconds, validReadSeconds, type ReadRequest, type ReadReply, type QueryResult } from '../protocol.ts';
import { ReadTimeoutError, type DatabaseService } from './database.ts';

type Reading = {
  id: string; connectionId: string; controller: AbortController; expiry: NodeJS.Timeout;
  result: Promise<{ value: QueryResult } | { error: unknown }>;
};

// SDK 요청 한도 120초 안에 응답하고 SQL은 최초 요청에서만 실행한다.
export function readJobs(database: DatabaseService) {
  const jobs = new Map<string, Reading>();
  function cancel(panel: string) {
    const job = jobs.get(panel);
    if (!job) return;
    jobs.delete(panel);
    clearTimeout(job.expiry);
    job.controller.abort();
  }
  async function request(panel: string, input: ReadRequest, signal: AbortSignal): Promise<ReadReply> {
    signal.throwIfAborted();
    let job = jobs.get(panel);
    if ('readId' in input) {
      if (!job || !job.id || job.id !== input.readId || job.connectionId !== input.connectionId || 'sql' in input) {
        throw Error('조회 작업이 변경되었습니다.');
      }
      job.id = '';
    } else {
      const { connectionId, sql, timeoutSeconds = defaultReadSeconds } = input;
      if (!validReadSeconds(timeoutSeconds)) throw Error('조회 제한 시간이 올바르지 않습니다.');
      if (job || jobs.size >= 16) throw Error('진행 중인 조회를 완료하거나 취소하세요.');
      const controller = new AbortController();
      const result = database.query(panel,connectionId,sql,controller.signal,timeoutSeconds,input.target)
        .then(value => ({value}), error => ({error}));
      const expiry = setTimeout(() => cancel(panel),timeoutSeconds * 1000 + 60000);
      expiry.unref();
      job = { id:'', connectionId, controller, result, expiry };
      jobs.set(panel,job);
    }
    const abort = () => { if (jobs.get(panel) === job) cancel(panel); };
    signal.addEventListener('abort',abort,{once:true});
    let timer: NodeJS.Timeout | undefined;
    try {
      const reply = await Promise.race([job.result,new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null),15000);
      })]);
      if (jobs.get(panel) !== job) throw Error('조회가 취소되었습니다.');
      if (!reply) {
        job.id = randomUUID();
        return {readId:job.id};
      }
      clearTimeout(job.expiry);
      jobs.delete(panel);
      if ('error' in reply) {
        if (reply.error instanceof ReadTimeoutError) return { timedOut:true };
        throw reply.error;
      }
      if (!database.isCurrent(panel,job.connectionId)) throw Error('연결이 변경되었습니다.');
      return reply.value;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
    }
  }
  return { request, cancel, dispose: () => { for (const panel of jobs.keys()) cancel(panel); } };
}
