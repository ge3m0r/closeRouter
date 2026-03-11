import { type ProviderHealth } from '@modelbank/core'
import type { ProviderHealthStatus, ProviderHealthMonitor } from '@modelbank/router'

export interface ProviderHealthTrackerOptions {
  failureThreshold?: number
  cooldownMs?: number
  now?: () => number
}

interface ProviderRuntimeState {
  provider: string
  circuitState: ProviderHealthStatus['circuitState']
  consecutiveFailures: number
  consecutiveSuccesses: number
  lastFailureAt?: string
  lastSuccessAt?: string
  nextAttemptAt?: string
  checkedAt: string
  ok: boolean
  latencyMs?: number
  detail?: string
}

export class GatewayProviderHealthTracker implements ProviderHealthMonitor {
  private readonly failureThreshold: number
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly states = new Map<string, ProviderRuntimeState>()

  constructor(options: ProviderHealthTrackerOptions = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 2)
    this.cooldownMs = Math.max(1, options.cooldownMs ?? 30_000)
    this.now = options.now ?? (() => Date.now())
  }

  shouldAllow(provider: string): boolean {
    const state = this.states.get(provider)
    if (!state) {
      return true
    }

    const now = this.now()
    if (state.circuitState !== 'open') {
      return true
    }

    const nextAttemptAt = state.nextAttemptAt ? Date.parse(state.nextAttemptAt) : Number.POSITIVE_INFINITY
    if (Number.isFinite(nextAttemptAt) && now >= nextAttemptAt) {
      state.circuitState = 'half-open'
      state.checkedAt = new Date(now).toISOString()
      state.detail = 'Cooldown elapsed; allowing a trial request.'
      this.states.set(provider, state)
      return true
    }

    return false
  }

  recordSuccess(provider: string, health?: ProviderHealth): void {
    const now = this.now()
    const current = this.states.get(provider)
    this.states.set(provider, {
      provider,
      circuitState: 'closed',
      consecutiveFailures: 0,
      consecutiveSuccesses: (current?.consecutiveSuccesses ?? 0) + 1,
      lastFailureAt: current?.lastFailureAt,
      lastSuccessAt: new Date(now).toISOString(),
      nextAttemptAt: undefined,
      checkedAt: health?.checkedAt ?? new Date(now).toISOString(),
      ok: health?.ok ?? true,
      latencyMs: health?.latencyMs,
      detail: health?.detail,
    })
  }

  recordFailure(provider: string, error: unknown, retryable: boolean): void {
    const now = this.now()
    const current = this.states.get(provider)
    const currentFailures = current?.consecutiveFailures ?? 0
    const consecutiveFailures = retryable
      ? current?.circuitState === 'half-open'
        ? this.failureThreshold
        : currentFailures + 1
      : currentFailures
    const shouldOpen = retryable && consecutiveFailures >= this.failureThreshold

    this.states.set(provider, {
      provider,
      circuitState: shouldOpen ? 'open' : 'closed',
      consecutiveFailures,
      consecutiveSuccesses: 0,
      lastFailureAt: new Date(now).toISOString(),
      lastSuccessAt: current?.lastSuccessAt,
      nextAttemptAt: shouldOpen ? new Date(now + this.cooldownMs).toISOString() : current?.nextAttemptAt,
      checkedAt: new Date(now).toISOString(),
      ok: false,
      latencyMs: undefined,
      detail: getErrorMessage(error),
    })
  }

  getSnapshot(provider: string, available: boolean): ProviderHealthStatus {
    const state = this.states.get(provider)
    return {
      provider,
      available,
      circuitState: state?.circuitState ?? 'closed',
      consecutiveFailures: state?.consecutiveFailures ?? 0,
      consecutiveSuccesses: state?.consecutiveSuccesses ?? 0,
      lastFailureAt: state?.lastFailureAt,
      lastSuccessAt: state?.lastSuccessAt,
      nextAttemptAt: state?.nextAttemptAt,
      checkedAt: state?.checkedAt ?? new Date(this.now()).toISOString(),
      latencyMs: state?.latencyMs,
      detail: state?.detail,
      ok: available && (state?.circuitState ?? 'closed') !== 'open',
    }
  }

  listSnapshots(providers: Iterable<string>, availableProviders: Iterable<string> = []): ProviderHealthStatus[] {
    const availableSet = new Set(availableProviders)
    return [...providers].map((provider) => this.getSnapshot(provider, availableSet.has(provider)))
  }

  reset(): void {
    this.states.clear()
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return 'Provider request failed'
}
