<template>
  <section class="page" data-module="handoff-receipts">
    <header class="page-head">
      <div>
        <h2>温湿核验回执</h2>
        <p class="page-desc">
          回执按交接申请归集、按版本追加且不可改写；同一时刻只列一个适用保存条件，已处理的超界回执仍可逐条核对。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn" data-testid="refresh-receipts" type="button" @click="reload">刷新回执</button>
      </div>
    </header>

    <form class="filter-bar" @submit.prevent="reload">
      <label class="filter-item">
        <span>流转编号 / 样品编号</span>
        <input v-model="keyword" data-testid="filter-receipt" placeholder="按流转编号或样品编号检索" />
      </label>
      <button class="btn" data-testid="query-receipt" type="submit">查询</button>
    </form>

    <div v-if="!filtered.length" class="table-scroll">
      <table class="data-table">
        <tbody>
          <tr><td class="empty-state">暂无温湿核验回执，请先在流转链条对交接申请执行「温湿核验」</td></tr>
        </tbody>
      </table>
    </div>

    <article v-for="receipt in filtered" :key="`${receipt.流转编号}-${receipt.版本}`" class="receipt-card" :data-testid="`receipt-${receipt.流转编号}-v${receipt.版本}`">
      <header class="receipt-head">
        <div>
          <strong>{{ receipt.回执编号 }}</strong>
          <span class="receipt-tag" :class="`verdict-${receipt.核验结论}`">{{ receipt.核验结论 }}</span>
        </div>
        <span class="receipt-meta">流转 {{ receipt.流转编号 }} ｜ 样品 {{ receipt.样品编号 }} ｜ 交接 {{ receipt.交接时间 }}</span>
      </header>

      <dl class="receipt-grid">
        <dt>适用保存条件</dt>
        <dd>
          <template v-if="receipt.适用条件">
            {{ receipt.适用条件.条件编号 }}（窗口 {{ receipt.适用条件.生效时间 }} 至 {{ receipt.适用条件.失效时间 || '长期有效' }}；
            温度 {{ receipt.适用条件.温度.min }}~{{ receipt.适用条件.温度.max }}{{ receipt.适用条件.温度.unit }}，
            湿度 {{ receipt.适用条件.湿度.min }}~{{ receipt.适用条件.湿度.max }}{{ receipt.适用条件.湿度.unit }}）
          </template>
          <span v-else class="error-text">无适用范围</span>
        </dd>
        <dt>最终接收</dt>
        <dd :class="receipt.最终接收 === '允许' ? 'verdict-合规' : 'error-text'">{{ receipt.最终接收 }}</dd>
        <dt>临时收货</dt>
        <dd>{{ receipt.临时收货 }}</dd>
        <dt>处置去向</dt>
        <dd>{{ receipt.处置去向 || '—' }}</dd>
        <dt>缺证说明</dt>
        <dd>
          <template v-if="receipt.缺证.length">
            <p v-for="item in receipt.缺证" :key="item.适用时刻" class="error-text">{{ item.缺失说明 }}</p>
          </template>
          <span v-else>—</span>
        </dd>
      </dl>

      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>读数记录</th><th>测量时刻</th><th>录入时刻</th><th>迟到</th><th>复核</th>
              <th>适用条件</th><th>温度判定</th><th>湿度判定</th><th>阻断最终接收</th><th>说明</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in receipt.读数判定" :key="item.读数记录">
              <td>{{ item.读数记录 }}</td>
              <td>{{ item.测量时刻 }}</td>
              <td>{{ item.录入时刻 }}</td>
              <td>{{ item.迟到 ? '是' : '否' }}</td>
              <td>{{ item.已复核 ? '已复核' : '未复核' }}</td>
              <td>{{ item.适用条件编号 || '无' }}</td>
              <td :class="item.温度.判定 === '超界' ? 'error-text' : ''">{{ item.温度.判定 }}（{{ item.温度.说明 }}）</td>
              <td :class="item.湿度.判定 === '超界' ? 'error-text' : ''">{{ item.湿度.判定 }}（{{ item.湿度.说明 }}）</td>
              <td>{{ item.阻断最终接收 ? '是' : '否' }}</td>
              <td>{{ item.说明 }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <footer class="receipt-foot">
        <span>原记录回查：{{ receipt.原记录回查.map((ref) => `${ref.模块}:${ref.编号}`).join('，') }}</span>
        <span>依据指纹 {{ receipt.依据指纹 }} ｜ 签发 {{ receipt.签发时间 }}</span>
      </footer>
      <ul class="receipt-notes">
        <li v-for="note in receipt.说明" :key="note">{{ note }}</li>
      </ul>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { listAllReceipts } from '@/data/receipt-store'
import type { HandoffReceipt } from '@/domain/handoff-receipt'

const receipts = ref<HandoffReceipt[]>([])
const keyword = ref('')

const filtered = computed(() => {
  const word = keyword.value.trim()
  if (!word) return receipts.value
  return receipts.value.filter(
    (item) => item.流转编号.includes(word) || item.样品编号.includes(word),
  )
})

function reload() {
  receipts.value = listAllReceipts()
}

onMounted(reload)
</script>

<style scoped>
.receipt-card {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 16px;
}
.receipt-head {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}
.receipt-tag {
  margin-left: 8px;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
}
.receipt-tag.verdict-合规 { background: #dce9cc; color: #175849; }
.receipt-tag.verdict-待核定 { background: #fef3c7; color: #92400e; }
.receipt-tag.verdict-超界 { background: #fee2e2; color: #b42318; }
.receipt-tag.verdict-缺证 { background: #e2e8f0; color: #334155; }
.receipt-meta { color: var(--muted); font-size: 12px; }
.receipt-grid {
  display: grid;
  grid-template-columns: 110px 1fr 90px 1fr;
  gap: 6px 12px;
  margin: 0 0 12px;
  font-size: 13px;
}
.receipt-grid dt { color: var(--muted); font-size: 12px; }
.receipt-grid dd { margin: 0; }
.receipt-foot {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
  color: var(--muted);
  font-size: 12px;
}
.receipt-notes { margin: 8px 0 0; padding-left: 18px; font-size: 12px; color: var(--muted); }
</style>
