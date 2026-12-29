export interface CircuitOptions {
  minimumSamples: number;
  errorPercent: number;
  windowMs: number;
  resetMs: number;
}

export const defaultCircuitOptions: CircuitOptions = {
  minimumSamples: 5,
  errorPercent: 50,
  windowMs: 30_000,
  resetMs: 15_000,
};
