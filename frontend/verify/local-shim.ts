// 最小 localStorage 垫片，让 local-store / receipt-store 可以在 Node 下运行。
const memory = new Map()

globalThis.window = {
  localStorage: {
    getItem(key) {
      return memory.has(key) ? memory.get(key) : null
    },
    setItem(key, value) {
      memory.set(key, String(value))
    },
    removeItem(key) {
      memory.delete(key)
    },
    clear() {
      memory.clear()
    },
  },
}

export { memory }
