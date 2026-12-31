import type { TemporaryLogin } from '../protocol.ts';
import type { Profile } from './sources.ts';

// 패널 전체 작업의 종료가 확인되기 전에 다음 연결을 보내지 않는다.
export class SessionGate {
  private generation = 0;
  private stopping = false;
  private running = false;
  private uncertain = false;
  get busy() { return this.running || this.stopping; }
  get blocked() { return this.uncertain; }
  async run(action: (current: () => boolean) => Promise<void>) {
    if (this.busy || this.blocked) return;
    const id = ++this.generation;
    this.running = true;
    try { await action(() => id === this.generation); }
    finally { this.running = false; }
  }
  async stop(action: () => Promise<unknown>) {
    if (this.stopping || this.blocked) return;
    ++this.generation;
    this.stopping = true;
    try { await action(); }
    catch (error) { this.uncertain = true; throw error; }
    finally { this.stopping = false; }
  }
}

// 문서 밖으로 내보내지 않는다. 같은 UUID라도 설정 객체가 바뀌면 이전 핸들을 사용할 수 없다.
export class TemporaryLogins {
  private documentId = crypto.randomUUID();
  private generations = new Map<string,number>();
  private entries = new Map<Profile,{handle:string; expires:number}>();
  private timer?: number;
  private pending = new Map<string,Promise<void>>();

  scope(profile: Profile) {
    return {documentId:this.documentId,sourceId:profile.id};
  }

  async ready(profile: Profile) {
    this.prune();
    await this.pending.get(profile.id);
  }

  prepare(profile: Profile, resume: boolean): TemporaryLogin | undefined {
    const handle = resume ? this.entries.get(profile)?.handle : undefined;
    if (resume && !handle) return;
    return {...this.scope(profile),generation:this.generations.get(profile.id) ?? 1,
      confirmed:true,...(handle ? {handle} : {})};
  }

  freshHandle(value: unknown) {
    return typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value) &&
      !Array.from(this.entries.values()).some(entry => entry.handle.toLowerCase() === value.toLowerCase());
  }

  activate(profile?: Profile, handle?: string) {
    const now = Date.now();
    for (const entry of this.entries.values()) {
      if (entry.expires === Infinity) entry.expires = now + 30 * 60_000;
    }
    if (profile) this.entries.delete(profile);
    if (profile && handle) this.entries.set(profile,{handle,expires:Infinity});
    this.prune();
  }

  private prune() {
    window.clearTimeout(this.timer);
    const now = Date.now();
    for (const [profile,entry] of this.entries) {
      if (entry.expires <= now || this.entries.size > 8) this.forget(profile);
      else if (entry.expires !== Infinity) {
        this.timer = window.setTimeout(() => this.prune(),entry.expires - now);
        break;
      }
    }
  }

  discard(profile: Profile) {
    return this.entries.delete(profile);
  }

  forget(profile: Profile, force = false) {
    if (!this.discard(profile) && !force) return this.pending.get(profile.id);
    const sourceId = profile.id;
    if (this.pending.has(sourceId)) return this.pending.get(sourceId);
    this.generations.set(sourceId,(this.generations.get(sourceId) ?? 1) + 1);
    const request = orca.plugin.request('database.forgetTemporary',this.scope(profile))
      .then(result => { if (result !== null) throw Error(); });
    this.pending.set(sourceId,request);
    void request.then(() => {
      if (this.pending.get(sourceId) === request) this.pending.delete(sourceId);
    },() => { /* 폐기 확인 전까지 해당 소스의 재인증을 차단한다. */ });
    return request;
  }

  clear(closing = false) {
    window.clearTimeout(this.timer);
    if (closing) for (const profile of this.entries.keys()) this.forget(profile);
    this.entries.clear();
    if (closing) {
      this.documentId = crypto.randomUUID();
      this.generations.clear();
    }
    this.pending.clear();
  }
}
