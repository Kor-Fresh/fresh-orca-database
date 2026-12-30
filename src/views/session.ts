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
