/**
 * 入口适配器：定时调度（robfig/cron、gocron、项目内调度注册封装）
 * 识别以类型/import 来源为准；handler 由统一符号解析器绑定（方法值、job struct、闭包、变量均可）。
 */
const CRON_IMPORT_RE = /robfig\/cron/
const GOCRON_IMPORT_RE = /go-co-op\/gocron/
const SCHEDULE_TEXT_RE = /^(@(every\s+\S+|daily|hourly|weekly|monthly|yearly|reboot)|\S+\s+\S+\s+\S+(\s+\S+){0,3})$/i
const SCHEDULER_FIELD_RE = /^(Add(Task|Job|Func|Cron|Schedule|Timer)|Schedule(Job|Task)?|Register(Job|Task)|CronJob)/i
const SCHEDULER_HINT_RE = /(timer|cron|schedul|job|task)/i

const robfigCron = {
  id: 'robfig-cron',
  kind: 'entry',
  matches(recv) {
    if (!recv) return false
    const imp = recv.importSource || recv.constructorCallee?.importSource || ''
    return CRON_IMPORT_RE.test(imp)
  },

  extract(site, recv, hctx) {
    const step = site.chain?.[0]
    if (!step) return null
    const field = step.field
    if (!['AddFunc', 'AddJob', 'Schedule', 'CronJob'].includes(field)) return null
    const args = step.args || []
    if (!args.length) return null
    let schedule = ''
    let handlerArg = null
    if (args.length >= 2) {
      schedule = hctx.stringValue(args[0]) || ''
      handlerArg = args[args.length - 1]
      if (!schedule) return null
    } else {
      // 单参数形式只在能确认是 spec 字符串时才接受（避免把普通方法调用当 cron）
      const v = hctx.stringValue(args[0])
      if (!v) return null
      return null
    }
    const needsRun = field !== 'AddFunc'
    return [{
      entryType: 'scheduler',
      schedule: schedule || 'cron',
      handlerArg,
      methodHints: needsRun ? ['Run', 'RunE', 'Execute'] : [],
      adapterId: this.id,
      confidence: 0.75,
    }]
  },
}

const gocron = {
  id: 'gocron',
  kind: 'entry',
  matches(recv) {
    if (!recv) return false
    const imp = recv.importSource || recv.constructorCallee?.importSource || ''
    return GOCRON_IMPORT_RE.test(imp)
  },

  extract(site, recv, hctx) {
    const steps = site.chain || []
    const doIdx = steps.findIndex((s) => s.field === 'Do')
    if (doIdx < 0) return null
    const doStep = steps[doIdx]
    const handlerArg = doStep.args?.[0] || null
    if (!handlerArg) return null
    const inner = steps.slice(doIdx + 1).reverse()
    const parts = inner.map((s) => {
      const v = hctx.stringValue(s.args?.[0])
      return s.field + (v ? `(${v})` : '')
    })
    const schedule = parts.length ? parts.join('.') : 'gocron'
    return [{
      entryType: 'scheduler',
      schedule,
      handlerArg,
      methodHints: [],
      adapterId: this.id,
      confidence: 0.75,
    }]
  },
}

const genericScheduler = {
  id: 'scheduler-registrar',
  kind: 'entry',
  fallback: true,
  matches(recv, site) {
    const field = site.field || ''
    if (!SCHEDULER_FIELD_RE.test(field)) return false
    const typeName = recv?.typeName || ''
    const importTail = (recv?.importSource || '').split('/').pop() || ''
    const recvHint = SCHEDULER_HINT_RE.test(typeName) || SCHEDULER_HINT_RE.test(importTail)
    return recvHint
  },

  extract(site, recv, hctx) {
    const step = site.chain?.[0]
    if (!step) return null
    const args = step.args || []
    let schedule = ''
    let scheduleIdx = -1
    for (let i = 0; i < args.length; i += 1) {
      const v = hctx.stringValue(args[i])
      if (v && SCHEDULE_TEXT_RE.test(v.trim())) {
        schedule = v.trim()
        scheduleIdx = i
        break
      }
    }
    if (!schedule) return null
    let handlerArg = null
    for (let i = 0; i < args.length; i += 1) {
      if (i === scheduleIdx) continue
      const a = args[i]
      if (!a) continue
      if (a.kind === 'func_literal') { handlerArg = a; break }
      if (a.kind === 'selector' && !a.isPackage) { handlerArg = a; break }
      if (a.kind === 'identifier' && (!a.localType || a.localType.startsWith('func'))) { handlerArg = a; break }
    }
    if (!handlerArg) return null
    return [{
      entryType: 'scheduler',
      schedule,
      handlerArg,
      methodHints: [],
      adapterId: this.id,
      confidence: 0.55,
    }]
  },
}

export default [robfigCron, gocron, genericScheduler]
