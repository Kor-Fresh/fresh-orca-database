import { defaultReadSeconds, validReadSeconds, type ReadRequest, type ReadReply } from '../protocol.ts';

const key = 'database.readTimeoutSeconds.v1';
export function readPreference(storage: { get(key: string): Promise<unknown>; set(key:string,value:number): Promise<unknown> }) {
  let seconds = defaultReadSeconds;
  const ready = storage.get(key).then(value => {
    if (validReadSeconds(value)) seconds = value;
  });
  return {
    ready,
    get seconds() { return seconds; },
    async save(value: number) {
      if (!validReadSeconds(value)) throw Error('조회 제한 시간이 올바르지 않습니다.');
      await ready;
      await storage.set(key,value);
      if (await storage.get(key) !== value) throw Error('설정을 확인하지 못했습니다.');
      seconds = value;
    }
  };
}

export async function readSql(input: Extract<ReadRequest,{sql:string}>, seconds: number, current: () => boolean,
  request: (input: ReadRequest, options: {timeoutMs:number}) => Promise<ReadReply>) {
  let next: ReadRequest = { ...input, timeoutSeconds:seconds };
  while (current()) {
    const reply = await request(next,{timeoutMs:45000});
    if (!current()) break;
    if ('timedOut' in reply) throw Error('조회 제한 시간 ' + seconds + '초를 초과했습니다.');
    if (!('readId' in reply)) return reply;
    next = { connectionId:input.connectionId, readId:reply.readId };
  }
  throw Error('조회가 취소되었습니다.');
}
