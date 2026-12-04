import './local-shim'

import { chainRowActions, listEntries, runAction } from '../src/api/local-service'
import { listRows, resetRows, saveRows } from '../src/data/local-store'
import { listAllReceipts, listReceipts, resetReceipts } from '../src/data/receipt-store'
import type { EntryRow } from '../src/data/types'
import { parseInstant } from '../src/domain/handoff-receipt'

interface Check {
  name: string
  ok: boolean
  detail: string
}

const checks: Check[] = []
function check(name: string, ok: boolean, detail = '') {
  checks.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` —— ${detail}` : ''}`)
}
function fail(name: string, detail: string) {
  check(name, false, detail)
}

function chainRow(id: number): EntryRow {
  const row = listRows('chain').find((item) => Number(item.id) === id)
  if (!row) throw new Error(`chain#${id} 不存在`)
  return row
}
function envRow(id: number): EntryRow {
  const row = listRows('env_cond').find((item) => Number(item.id) === id)
  if (!row) throw new Error(`env_cond#${id} 不存在`)
  return row
}
function updateRow(module: string, id: number, patch: Partial<EntryRow>): void {
  const rows = listRows(module)
  const index = rows.findIndex((item) => Number(item.id) === id)
  rows[index] = { ...rows[index], ...patch }
  saveRows(module, rows)
}

// 用全新种子开始，清掉历史回执。
for (const key of ['chain', 'env_cond', 'preserve', 'specimen']) resetRows(key)
resetReceipts()

const c8 = chainRow(1)
check('种子：C8 交接计划 10:00 且现场可暂存', c8.交接时间 === '2026-12-04 10:00' && c8.现场暂存条件 === '可暂存')
const late = envRow(1)
check('种子：09:59 读数迟到（10:03 录入）且未复核', late.记录时间.endsWith('09:59') && late.录入时间.endsWith('10:03') && late.status === '待确认')
check('种子：09:59 读数 9.5℃ 超旧范围上限 8℃', String(late.温度读数) === '9.5℃')

// 场景 1：切换时刻 10:00 整的读数只匹配新范围，同一时刻只有一个有效范围。
{
  const r2 = envRow(2)
  check('种子：10:00 读数已复核且为 5.0℃/62%', r2.status === '已确认' && String(r2.温度读数) === '5.0℃')
  const receiptBefore = runAction('chain', 1, '温湿核验')
  if (!receiptBefore.ok) fail('C8 首次温湿核验签出回执', receiptBefore.message)
  const receipts = listReceipts('CHAI-C8')
  check('C8 首次核验生成 1 张回执', receiptBefore.ok && receipts.length === 1)
  const first = receipts[receipts.length - 1]
  check('切换时刻的回执只列一个适用条件（新范围 PRES-C8-NEW）', first.适用条件?.条件编号 === 'PRES-C8-NEW', `实际：${first.适用条件?.条件编号 ?? '无'}`)
  check('10:00 读数适用新范围', first.读数判定.find((j) => j.测量时刻.endsWith('10:00:00'))?.适用条件编号 === 'PRES-C8-NEW')
  check('09:59 读数适用旧范围 PRES-C8-OLD', first.读数判定.find((j) => j.测量时刻.endsWith('09:59:00'))?.适用条件编号 === 'PRES-C8-OLD')
  const judgedLate = first.读数判定.find((j) => j.测量时刻.endsWith('09:59:00'))
  check('09:59 的 9.5℃ 按旧范围判为超界', judgedLate?.温度.判定 === '超界', judgedLate?.温度.说明 ?? '')
  check('10:00 的 5.0℃ 按新范围判为合规', first.读数判定.find((j) => j.测量时刻.endsWith('10:00:00'))?.温度.判定 === '合规')
  check('迟到读数标记为迟到且未复核', judgedLate?.迟到 === true && judgedLate?.已复核 === false)
  check('整体结论为超界（超界事实优先）', first.核验结论 === '超界')
  check('超界未核定时不允许最终接收', first.最终接收 === '不允许')
  check('现场可暂存，回执说明可临时收货进待检区', first.临时收货 === '是' && first.处置去向 === '待检区')
  check('流转待办同步回执编号与结论', chainRow(1).回执编号 === first.回执编号 && chainRow(1).核验结论 === '超界')
}

// 场景 2：依据不齐全时最终接收被拒。
{
  const reject = runAction('chain', 1, '最终接收')
  check('超界+未复核时最终接收被拒', !reject.ok && reject.message.includes('不允许最终接收'), reject.message)
  const still = chainRow(1)
  check('被拒后流转仍是待确认待办', still.status === '待确认' && still.pending === true)
}

// 场景 3：补录复核不能洗白超界事实。
{
  updateRow('env_cond', 1, { status: '已确认', pending: false, 附注: '迟到读数补做复核' })
  const beforeCount = listReceipts('CHAI-C8').length
  const again = runAction('chain', 1, '温湿核验')
  const receipts = listReceipts('CHAI-C8')
  check('复核后再次核验生成新版本回执（历史保留）', again.ok && receipts.length === beforeCount + 1)
  const second = receipts[receipts.length - 1]
  const judgedLate = second.读数判定.find((j) => j.测量时刻.endsWith('09:59:00'))
  check('复核后 09:59 仍是超界，补录不能改为合规', judgedLate?.温度.判定 === '超界', judgedLate?.温度.说明 ?? '')
  check('结论仍为超界且最终接收仍不允许', second.核验结论 === '超界' && second.最终接收 === '不允许')
  const first = receipts[0]
  check('已处理的超界回执（V1）仍可回查核对', first.版本 === 1 && first.核验结论 === '超界')
}

// 场景 4：可办动作区分待检区与交接人保管；暂缓改变处置去向。
{
  const actions = chainRowActions(chainRow(1))
  check('可暂存时可办动作含临时收货、温湿核验、撤回', actions.includes('临时收货') && actions.includes('温湿核验') && actions.includes('撤回记录'), actions.join('、'))
  const hold = runAction('chain', 1, '暂缓交接')
  const afterHold = listReceipts('CHAI-C8').at(-1)!
  check('选择暂缓交接写明仍由交接人保管并生成新版本', hold.ok && afterHold.处置去向 === '交接人保管' && afterHold.临时收货 === '否' && afterHold.版本 >= 3, hold.message)
  const temp = runAction('chain', 1, '临时收货')
  const afterTemp = listReceipts('CHAI-C8').at(-1)!
  check('再选临时收货可移去待检区', temp.ok && afterTemp.处置去向 === '待检区' && afterTemp.临时收货 === '是', temp.message)
}

// 场景 5：并发提交——接收与迟到读数并发，只允许签出成套依据。
{
  // 模拟接收动作进行期间又有一条 10:01 读数并发录入（未复核）。
  const envRows = listRows('env_cond')
  const nextId = Math.max(...envRows.map((r) => Number(r.id))) + 1
  const concurrent: EntryRow = {
    id: nextId,
    status: '待确认',
    pending: true,
    abnormal: false,
    记录时间: '2026-12-04 10:01',
    录入时间: '2026-12-04 10:05',
    关联样品: 'C8',
    温度读数: '6.0℃',
    湿度读数: '61%',
    风速等级: '2级',
    负责人: '采样员甲',
    附注: '并发补录的读数',
  }
  // 直接用引擎验证：旧回执依据指纹与新数据不一致。
  const before = listReceipts('CHAI-C8').at(-1)!
  saveRows('env_cond', [...envRows, concurrent])
  const liveResult = runAction('chain', 1, '最终接收')
  check('并发出现新读数时最终接收被拒并要求成套重签', !liveResult.ok && (liveResult.message.includes('成套依据') || liveResult.message.includes('不允许最终接收')), liveResult.message)
  const reIssue = runAction('chain', 1, '温湿核验')
  const refreshed = listReceipts('CHAI-C8').at(-1)!
  check('重新核验覆盖新读数且依据指纹变化', reIssue.ok && refreshed.依据指纹 !== before.依据指纹)
  check('新读数未复核，仍阻断最终接收', refreshed.读数判定.some((j) => j.读数记录 === `env_cond#${nextId}` && j.阻断最终接收))
  // 同样输入再签一次：指纹命中复用，不新增版本。
  const countBefore = listReceipts('CHAI-C8').length
  runAction('chain', 1, '温湿核验')
  check('相同输入重复签出复用回执（并发幂等）', listReceipts('CHAI-C8').length === countBefore)
}

// 场景 6：把所有读数补齐为合规且复核 → 最终接收放行，待办收口。
{
  // 09:59 的超界事实不能改，因此用独立样品 C10 的全程合规交接来验证放行路径。
  const preserveRows = listRows('preserve')
  saveRows('preserve', [
    ...preserveRows,
    {
      id: Math.max(...preserveRows.map((r) => Number(r.id))) + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      条件编号: 'PRES-C10',
      温度范围: '2~10℃',
      湿度范围: '40%~75%',
      适用样品: 'C10',
      生效时间: '2026-12-04 08:00',
      失效时间: '',
      负责人: '质控员丙',
      附注: 'C10 合规交接用范围',
    },
  ])
  const envRows = listRows('env_cond')
  saveRows('env_cond', [
    ...envRows,
    {
      id: Math.max(...envRows.map((r) => Number(r.id))) + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      记录时间: '2026-12-04 10:05',
      录入时间: '2026-12-04 10:05',
      关联样品: 'C10',
      温度读数: '6.0℃',
      湿度读数: '60%',
      风速等级: '1级',
      负责人: '采样员甲',
      附注: 'C10 合规已复核读数',
    },
  ])
  const chainRows = listRows('chain')
  const newId = Math.max(...chainRows.map((r) => Number(r.id))) + 1
  saveRows('chain', [
    ...chainRows,
    {
      id: newId,
      status: '草稿',
      pending: true,
      abnormal: false,
      流转编号: 'CHAI-C10-OK',
      样品编号: 'C10',
      交接人员: '交接员甲',
      交接时间: '2026-12-04 10:10',
      现场暂存条件: '可暂存',
      回执编号: '',
      核验结论: '',
      临时收货: '',
      处置去向: '',
      缺证说明: '',
      负责人: '接收人乙',
      附注: '读数全部合规且已复核的交接',
    },
  ])
  const issue = runAction('chain', newId, '温湿核验')
  const receipt = listReceipts('CHAI-C10-OK').at(-1)!
  check('合规交接核验结论为合规、允许最终接收', issue.ok && receipt.核验结论 === '合规' && receipt.最终接收 === '允许', issue.message)
  const okActions = chainRowActions(chainRow(newId))
  check('合规申请可办动作含最终接收', okActions.includes('最终接收'), okActions.join('、'))
  const done = runAction('chain', newId, '最终接收')
  check('最终接收成功', done.ok && chainRow(newId).status === '已确认', done.message)
  check('接收后不再是待办', chainRow(newId).pending === false)
  const repeat = runAction('chain', newId, '最终接收')
  check('已接收申请不能重复办理', !repeat.ok)
}

// 场景 7：保存条件缺一天 → 退回补证，写明缺哪次条件；补齐后原申请继续处理。
{
  const c9 = chainRow(2)
  check('种子：C9 处于退回补证态', c9.status === '退回补证' && c9.核验结论 === '缺证')
  const issue = runAction('chain', 2, '温湿核验')
  const receipt = listReceipts('CHAI-C9').at(-1)!
  check('C9 回执结论为缺证', issue.ok && receipt.核验结论 === '缺证')
  check('回执写明缺的是 2026-12-05 09:00 适用 C9 的保存条件', receipt.缺证[0]?.缺失说明.includes('2026-12-05 09:00') && receipt.缺证[0]?.缺失说明.includes('C9'), receipt.缺证[0]?.缺失说明 ?? '')
  check('缺证时不允许最终接收且暂缓由交接人保管', receipt.最终接收 === '不允许' && receipt.处置去向 === '交接人保管')
  check('原记录仍可回查（chain/env_cond/preserve 引用齐全）', receipt.原记录回查.some((r) => r.模块 === 'chain' && r.编号 === 'CHAI-C9'))
  const back = runAction('chain', 2, '退回补证')
  check('退回补证动作成功并提示补齐后原申请可继续', back.ok && back.message.includes('补齐'), back.message)
  const c9Actions = chainRowActions(chainRow(2))
  check('缺证申请可办动作不含最终接收/临时收货', !c9Actions.includes('最终接收') && !c9Actions.includes('临时收货'), c9Actions.join('、'))

  // 补齐缺的那一天保存条件（状态已确认、窗口覆盖交接时刻）。
  const preserveRows = listRows('preserve')
  const presId = Math.max(...preserveRows.map((r) => Number(r.id))) + 1
  saveRows('preserve', [
    ...preserveRows,
    {
      id: presId,
      status: '已确认',
      pending: false,
      abnormal: false,
      条件编号: 'PRES-C9-FILL',
      温度范围: '2~8℃',
      湿度范围: '45%~70%',
      适用样品: 'C9',
      生效时间: '2026-12-05 00:00',
      失效时间: '2026-12-06 00:00',
      负责人: '质控员丙',
      附注: '补证：补齐 12-05 当天条件',
    },
  ])
  // 同时给 C9 一条合规已复核读数。
  const envRows = listRows('env_cond')
  const envId = Math.max(...envRows.map((r) => Number(r.id))) + 1
  saveRows('env_cond', [
    ...envRows,
    {
      id: envId,
      status: '已确认',
      pending: false,
      abnormal: false,
      记录时间: '2026-12-05 08:55',
      录入时间: '2026-12-05 08:55',
      关联样品: 'C9',
      温度读数: '5.0℃',
      湿度读数: '55%',
      风速等级: '1级',
      负责人: '采样员甲',
      附注: '补证读数',
    },
  ])
  const reIssue = runAction('chain', 2, '温湿核验')
  const filled = listReceipts('CHAI-C9').at(-1)!
  check('补齐后同一张申请重新核验变为合规', reIssue.ok && filled.核验结论 === '合规' && filled.适用条件?.条件编号 === 'PRES-C9-FILL', reIssue.message)
  const accept = runAction('chain', 2, '最终接收')
  check('补齐后原申请可继续处理并最终接收', accept.ok && chainRow(2).status === '已确认', accept.message)
  check('C9 缺证历史回执仍保留可回查', listReceipts('CHAI-C9').some((r) => r.核验结论 === '缺证'))
}

// 场景 8：无暂存条件时只能暂缓由交接人保管。
{
  const preserveRows = listRows('preserve')
  saveRows('preserve', [
    ...preserveRows,
    {
      id: Math.max(...preserveRows.map((r) => Number(r.id))) + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      条件编号: 'PRES-C11',
      温度范围: '2~10℃',
      湿度范围: '40%~75%',
      适用样品: 'C11',
      生效时间: '2026-12-04 08:00',
      失效时间: '',
      负责人: '质控员丙',
      附注: 'C11 无暂存场景范围',
    },
  ])
  const envRows0 = listRows('env_cond')
  saveRows('env_cond', [
    ...envRows0,
    {
      id: Math.max(...envRows0.map((r) => Number(r.id))) + 1,
      status: '待确认',
      pending: true,
      abnormal: false,
      记录时间: '2026-12-04 10:15',
      录入时间: '2026-12-04 10:25',
      关联样品: 'C11',
      温度读数: '6.0℃',
      湿度读数: '60%',
      风速等级: '1级',
      负责人: '采样员甲',
      附注: 'C11 迟到未复核读数',
    },
  ])
  const chainRows = listRows('chain')
  const newId = Math.max(...chainRows.map((r) => Number(r.id))) + 1
  saveRows('chain', [
    ...chainRows,
    {
      id: newId,
      status: '草稿',
      pending: true,
      abnormal: false,
      流转编号: 'CHAI-C11-NOSTORE',
      样品编号: 'C11',
      交接人员: '交接员甲',
      交接时间: '2026-12-04 10:20',
      现场暂存条件: '无暂存',
      回执编号: '',
      核验结论: '',
      临时收货: '',
      处置去向: '',
      缺证说明: '',
      负责人: '接收人乙',
      附注: '现场无暂存处',
    },
  ])
  runAction('chain', newId, '温湿核验')
  const receipt = listReceipts('CHAI-C11-NOSTORE').at(-1)!
  check('无暂存条件时回执建议暂缓、交接人保管', receipt.处置去向 === '交接人保管' && receipt.临时收货 === '否')
  const denied = runAction('chain', newId, '临时收货')
  check('无暂存条件时临时收货被拒', !denied.ok && denied.message.includes('暂缓交接'), denied.message)
  const actions = chainRowActions(chainRow(newId))
  check('可办动作含暂缓交接且不含临时收货', actions.includes('暂缓交接') && !actions.includes('临时收货'), actions.join('、'))
}

// 场景 9：流转链条用同一张申请查询可办动作，状态随办理进程变化。
{
  const row = chainRow(1)
  const actionsNow = chainRowActions(row)
  check('同一张 C8 申请可重复查询可办动作', Array.isArray(actionsNow) && actionsNow.length > 0, actionsNow.join('、'))
  const list = listEntries('chain', { 样品编号: 'C8' })
  check('流转待办列表能按样品 C8 筛出同一张交接申请', list.items.every((r) => r.样品编号 === 'C8') && list.items.some((r) => r.流转编号 === 'CHAI-C8'))
}

// 场景 10：单位不一致 / 数值无法解析时无法判定，不冒充合规。
{
  const preserveRows = listRows('preserve')
  saveRows('preserve', [
    ...preserveRows,
    {
      id: Math.max(...preserveRows.map((r) => Number(r.id))) + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      条件编号: 'PRES-C12',
      温度范围: '2~10℃',
      湿度范围: '40%~75%',
      适用样品: 'C12',
      生效时间: '2026-12-04 08:00',
      失效时间: '',
      负责人: '质控员丙',
      附注: 'C12 单位核验范围',
    },
  ])
  const envRows = listRows('env_cond')
  const envId = Math.max(...envRows.map((r) => Number(r.id))) + 1
  const chainRows = listRows('chain')
  const chainId = Math.max(...chainRows.map((r) => Number(r.id))) + 1
  saveRows('env_cond', [
    ...envRows,
    {
      id: envId,
      status: '已确认',
      pending: false,
      abnormal: false,
      记录时间: '2026-12-04 10:30',
      录入时间: '2026-12-04 10:30',
      关联样品: 'C12',
      温度读数: '77°F',
      湿度读数: '55%',
      风速等级: '1级',
      负责人: '采样员甲',
      附注: '华氏度读数，单位与范围不一致',
    },
  ])
  saveRows('chain', [
    ...chainRows,
    {
      id: chainId,
      status: '草稿',
      pending: true,
      abnormal: false,
      流转编号: 'CHAI-C12-UNIT',
      样品编号: 'C12',
      交接人员: '交接员甲',
      交接时间: '2026-12-04 10:40',
      现场暂存条件: '可暂存',
      回执编号: '',
      核验结论: '',
      临时收货: '',
      处置去向: '',
      缺证说明: '',
      负责人: '接收人乙',
      附注: '单位核验',
    },
  ])
  runAction('chain', chainId, '温湿核验')
  const receipt = listReceipts('CHAI-C12-UNIT').at(-1)!
  const bad = receipt.读数判定.find((j) => j.读数记录 === `env_cond#${envId}`)
  check('华氏度读数按单位规则判为无法判定而非合规', bad?.温度.判定 === '无法判定' && bad.温度.说明.includes('单位'), bad?.温度.说明 ?? '')
  check('无法判定同样阻断最终接收', bad?.阻断最终接收 === true)
}

// 场景 11：回执页数据源汇总所有版本，且为不可变快照。
{
  const all = listAllReceipts()
  const c8Count = listReceipts('CHAI-C8').length
  check('回执汇总包含 C8 全部历史版本', all.filter((r) => r.流转编号 === 'CHAI-C8').length === c8Count && c8Count >= 3)
  const snapshot = all.find((r) => r.流转编号 === 'CHAI-C8' && r.版本 === 1)
  if (snapshot) {
    snapshot.核验结论 = '合规' as typeof snapshot.核验结论
  }
  check('汇总返回的是快照副本，篡改不影响存储', listReceipts('CHAI-C8')[0].核验结论 === '超界')
}

// 场景 12：窗口边界工具——切换时刻左闭右开。
{
  check('10:00 整严格晚于 09:59', parseInstant('2026-12-04 10:00') > parseInstant('2026-12-04 09:59'))
  check('时间解析支持 YYYY-MM-DD', Number.isFinite(parseInstant('2026-12-05')))
}

const failed = checks.filter((c) => !c.ok)
console.log(`\n共 ${checks.length} 项，通过 ${checks.length - failed.length} 项，失败 ${failed.length} 项`)
if (failed.length) {
  for (const item of failed) console.log(`  失败：${item.name} ${item.detail}`)
  process.exit(1)
}
