/** In-process quotas shared by the main Pi loop and its delegated steps. */
export class RunLoopBudget {
  private turns = 0;
  private toolCalls = 0;

  constructor(
    private readonly maxTurns: number,
    private readonly maxToolCalls: number,
  ) {}

  remaining() {
    return {
      turns: this.maxTurns - this.turns,
      toolCalls: this.maxToolCalls - this.toolCalls,
    };
  }

  hasTurn(): boolean {
    return this.turns < this.maxTurns;
  }

  takeTurn(): boolean {
    if (!this.hasTurn()) return false;
    this.turns += 1;
    return true;
  }

  takeToolCall(): boolean {
    if (this.toolCalls >= this.maxToolCalls) return false;
    this.toolCalls += 1;
    return true;
  }
}
