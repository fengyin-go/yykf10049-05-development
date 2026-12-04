import type { HandoffReceipt } from '@/domain/handoff-receipt'

/**
 * 温湿核验回执的本地持久化。
 * 回执按流转编号归集、按版本追加，历史回执不可改写：
 * 已处理的超界回执在后续补录后仍可逐条回查核对。
 */
const STORAGE_KEY = 'field-sampler:handoff-receipts'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

let cache: Record<string, HandoffReceipt[]> | null = null

function readStorage(): Record<string, HandoffReceipt[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, HandoffReceipt[]>
  } catch {
    return {}
  }
}

function allReceipts(): Record<string, HandoffReceipt[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

function persist(next: Record<string, HandoffReceipt[]>): void {
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export function listReceipts(handoffNo: string): HandoffReceipt[] {
  return clone(allReceipts()[handoffNo] ?? [])
}

export function listAllReceipts(): HandoffReceipt[] {
  return Object.values(allReceipts())
    .flat()
    .sort((a, b) => b.版本 - a.版本)
    .map(clone)
}

export function latestReceipt(handoffNo: string): HandoffReceipt | null {
  const receipts = allReceipts()[handoffNo] ?? []
  return receipts.length ? clone(receipts[receipts.length - 1]) : null
}

export function appendReceipt(receipt: HandoffReceipt): HandoffReceipt {
  const current = allReceipts()
  const history = current[receipt.流转编号] ?? []
  persist({ ...current, [receipt.流转编号]: [...history, clone(receipt)] })
  return clone(receipt)
}

/** 同一输入指纹的回执已存在时直接复用，避免并发重复签出成套依据。 */
export function findByFingerprint(handoffNo: string, print: string): HandoffReceipt | null {
  const hit = (allReceipts()[handoffNo] ?? []).find((item) => item.输入指纹 === print)
  return hit ? clone(hit) : null
}

export function resetReceipts(): void {
  persist({})
}

export function receiptStorageKey(): string {
  return STORAGE_KEY
}
